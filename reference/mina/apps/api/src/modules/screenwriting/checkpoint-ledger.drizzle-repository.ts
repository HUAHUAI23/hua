import { and,asc,desc,eq,getTableColumns,inArray,isNull,max,sql } from 'drizzle-orm'
import { ScriptCheckpointRecordSchema,scriptCheckpointSummary,scriptCheckpointSearchText,type ScriptCheckpointPageQuery,type ScriptCheckpointDocument,type ScriptCheckpointRecord } from '@mina/contracts/modules/screenwriting'
import type { MinaDbClient } from '../../db/client'
import { scriptCheckpoints,scriptDocuments,scriptStageRuns,scriptStepRuns } from '../../db/schema'
import { checkHash } from './validation/core'
import { lockScriptDocumentWrites } from './document-write-lock'
import { HttpError } from '../../lib/http/http-error'
import { compactCheckpointSnapshots } from './checkpoint-snapshots'

const { content: _content, ...documentMetadataColumns } = getTableColumns(scriptDocuments)

export const expiredCheckpoint = () => new HttpError(410, 'SCRIPT_CHECKPOINT_EXPIRED', {
  fallbackMessage: 'This history snapshot has expired. Choose another starting point. Your current manuscript is unchanged.',
  messageKey: 'api_error_script_checkpoint_expired',
})

type StageRow = typeof scriptStageRuns.$inferSelect
/** The checkpoint fields context selection needs; the snapshot is read by id after selection. */
export type ScriptCheckpointChainItem = Pick<ScriptCheckpointRecord, 'id' | 'parentId' | 'kind' | 'stepRunId' | 'cursorFrom' | 'cursorTo' | 'resumeState' | 'label'>

/** Methods that capture or append must run inside the caller's stage-locked
 * transaction. Document versions and artifact content are immutable; only their
 * references are copied, so a checkpoint never duplicates full screenplay text. */
export class DrizzleScriptCheckpointLedger {
  constructor(private readonly db: MinaDbClient) {}

  async list(accountId: string, scriptId: string, stage: number) {
    const [run] = await this.db.select({ id: scriptStageRuns.id, checkpointHeadId: scriptStageRuns.checkpointHeadId }).from(scriptStageRuns).where(and(eq(scriptStageRuns.accountId, accountId), eq(scriptStageRuns.scriptId, scriptId), eq(scriptStageRuns.stage, stage)))
    if (!run) throw new Error('SCRIPT_STAGE_RUN_LOST')
    const rows = await this.db.select({ record: scriptCheckpoints.record }).from(scriptCheckpoints).where(and(eq(scriptCheckpoints.accountId, accountId), eq(scriptCheckpoints.stageRunId, run.id), isNull(scriptCheckpoints.detailsExpiredAt))).orderBy(desc(scriptCheckpoints.sequence))
    return { headId: run.checkpointHeadId, items: rows.map((row) => ScriptCheckpointRecordSchema.parse(row.record)) }
  }

  /** Selection topology without snapshots: the fields context selection reads,
   * from the summary plus parent link. Expired checkpoints are omitted, as in `list`. */
  async chain(accountId: string, scriptId: string, stage: number): Promise<{ headId: string | null; items: ScriptCheckpointChainItem[] }> {
    const [run] = await this.db.select({ id: scriptStageRuns.id, checkpointHeadId: scriptStageRuns.checkpointHeadId }).from(scriptStageRuns)
      .where(and(eq(scriptStageRuns.accountId, accountId), eq(scriptStageRuns.scriptId, scriptId), eq(scriptStageRuns.stage, stage)))
    if (!run) throw new Error('SCRIPT_STAGE_RUN_LOST')
    const rows = await this.db.select({ parentId: scriptCheckpoints.parentId, summary: scriptCheckpoints.summary }).from(scriptCheckpoints)
      .where(and(eq(scriptCheckpoints.accountId, accountId), eq(scriptCheckpoints.stageRunId, run.id), isNull(scriptCheckpoints.detailsExpiredAt)))
      .orderBy(desc(scriptCheckpoints.sequence))
    return { headId: run.checkpointHeadId, items: rows.map(({ parentId, summary }) => ({ id: summary.id, parentId, kind: summary.kind,
      stepRunId: summary.stepRunId, cursorFrom: summary.cursorFrom, cursorTo: summary.cursorTo, resumeState: summary.resumeState,
      ...(summary.label ? { label: summary.label } : {}) })) }
  }

  async page(accountId: string, scriptId: string, query: ScriptCheckpointPageQuery, stage?: number) {
    let cursor: [Date, string] | undefined
    if (query.cursor) {
      try {
        const parsed: unknown = JSON.parse(Buffer.from(query.cursor, 'base64url').toString('utf8'))
        if (!Array.isArray(parsed) || parsed.length !== 2 || typeof parsed[0] !== 'string' || typeof parsed[1] !== 'string'
          || !parsed[1] || !Number.isFinite(Date.parse(parsed[0]))) throw new Error('Invalid cursor')
        cursor = [new Date(parsed[0]), parsed[1]]
      } catch { throw new Error('SCRIPT_CHECKPOINT_CURSOR_INVALID') }
    }
    const rows = await this.db.select({ summary: scriptCheckpoints.summary, createdAt: scriptCheckpoints.createdAt, id: scriptCheckpoints.id })
      .from(scriptCheckpoints).where(and(eq(scriptCheckpoints.accountId, accountId), eq(scriptCheckpoints.scriptId, scriptId),
        isNull(scriptCheckpoints.detailsExpiredAt),
        stage === undefined ? undefined : eq(scriptCheckpoints.stage, stage),
        query.stepRunId ? eq(scriptCheckpoints.stepRunId, query.stepRunId) : undefined,
        query.documentId ? sql`${scriptCheckpoints.summary}->'results' @> ${JSON.stringify([{ id: query.documentId }])}::text::jsonb` : undefined,
        query.search ? sql`position(${query.search.toLocaleLowerCase()} in ${scriptCheckpoints.searchText}) > 0` : undefined,
        cursor ? sql`(${scriptCheckpoints.createdAt}, ${scriptCheckpoints.id}) < (${cursor[0].toISOString()}::timestamptz, ${cursor[1]})` : undefined))
      .orderBy(desc(scriptCheckpoints.createdAt), desc(scriptCheckpoints.id)).limit(query.limit + 1)
    const items = rows.slice(0, query.limit), last = items.at(-1)
    const [run] = stage === undefined ? [] : await this.db.select({ headId: scriptStageRuns.checkpointHeadId }).from(scriptStageRuns)
      .where(and(eq(scriptStageRuns.accountId, accountId), eq(scriptStageRuns.scriptId, scriptId), eq(scriptStageRuns.stage, stage))).limit(1)
    return { headId: run?.headId ?? null, items: items.map(row => row.summary),
      ...(rows.length > query.limit && last ? { nextCursor: Buffer.from(JSON.stringify([last.createdAt.toISOString(), last.id])).toString('base64url') } : {}) }
  }

  async detail(accountId: string, scriptId: string, id: string) {
    const [row] = await this.db.select({ record: scriptCheckpoints.record, expiredAt: scriptCheckpoints.detailsExpiredAt }).from(scriptCheckpoints)
      .where(and(eq(scriptCheckpoints.accountId, accountId), eq(scriptCheckpoints.scriptId, scriptId), eq(scriptCheckpoints.id, id))).limit(1)
    if (row?.expiredAt) throw expiredCheckpoint()
    return row ? ScriptCheckpointRecordSchema.parse(row.record) : undefined
  }

  /** Locks every document (stage -> script -> documents order) but reads bodies
   * only for `ownedIds`; the other entries are compacted to versions on append. */
  async captureDocuments(accountId: string, scriptId: string, ownedIds: readonly string[]): Promise<ScriptCheckpointDocument[]> {
    // Stage -> script -> all documents is also used by the checkpoint committer.
    // Direct document writes take the script lock before document locks.
    await lockScriptDocumentWrites(this.db, accountId, scriptId)
    const rows = await this.db.select(documentMetadataColumns).from(scriptDocuments).where(and(eq(scriptDocuments.accountId, accountId), eq(scriptDocuments.scriptId, scriptId), isNull(scriptDocuments.deletedAt))).orderBy(asc(scriptDocuments.id)).for('update')
    const owned = rows.filter(row => ownedIds.includes(row.id)).map(row => row.id)
    const bodies = new Map(owned.length ? (await this.db.select({ id: scriptDocuments.id, content: scriptDocuments.content }).from(scriptDocuments)
      .where(and(eq(scriptDocuments.accountId, accountId), inArray(scriptDocuments.id, owned)))).map(row => [row.id, checkHash(row.content)]) : [])
    return rows.map((row) => ({ ...(row.ownerStage && row.ownerStepId ? { ownerStage: row.ownerStage, ownerStepId: row.ownerStepId } : {}), id: row.id, docType: row.docType, episodeId: row.episodeId, title: row.title,
      version: row.version, contentHash: bodies.get(row.id) ?? '', finalizedVersion: row.finalizedVersion,
      contentFormat: row.contentFormat, bodySectionId: row.bodySectionId }))
  }

  async ensureBaseline(stage: StageRow, ownedDocumentIds: string[], timestamp: string) {
    const [head] = stage.checkpointHeadId ? await this.db.select().from(scriptCheckpoints).where(and(eq(scriptCheckpoints.id, stage.checkpointHeadId), eq(scriptCheckpoints.stageRunId, stage.id), eq(scriptCheckpoints.accountId, stage.accountId))) : []
    const cursorFrom = stage.cursorFrom ?? 0, cursorTo = stage.cursorTo ?? 0
    if (head && (!head.record || head.detailsExpiredAt)) throw expiredCheckpoint()
    if (head?.record && head.record.cursorFrom === cursorFrom && head.record.cursorTo === cursorTo
      && head.record.resumeState.cursorFrom === cursorFrom && head.record.resumeState.cursorTo === cursorTo
      && head.record.resumeState.step === stage.step && head.record.resumeState.status === 'running') return head.record
    // A new cursor or explicitly reopened stage starts a new baseline. Do not
    // invent a first-step snapshot for a partially executed development run.
    if (!['running', 'awaiting_checkpoint'].includes(stage.status)) throw new Error('SCRIPT_STAGE_STATE_CONFLICT')
    const [running] = await this.db.select({ id: scriptStepRuns.id }).from(scriptStepRuns).where(and(eq(scriptStepRuns.stageRunId, stage.id), eq(scriptStepRuns.status, 'running')))
    if (running) throw new Error('SCRIPT_STEP_ALREADY_RUNNING')
    const documents = await this.captureDocuments(stage.accountId, stage.scriptId, ownedDocumentIds)
    if (ownedDocumentIds.some((id) => !documents.some((document) => document.id === id))) throw new Error('SCRIPT_CHECKPOINT_DOCUMENT_MISSING')
    return this.append({ stage, kind: 'baseline', stepRunId: null, ownedDocumentIds,
      beforeDocuments: documents, afterDocuments: documents, timestamp,
      resumeState: { step: stage.step, cursorFrom, cursorTo, status: 'running' } })
  }

  async append(input: {
    stage: StageRow; kind: ScriptCheckpointRecord['kind']; stepRunId: string | null;
    ownedDocumentIds: string[]; beforeDocuments: ScriptCheckpointDocument[]; afterDocuments: ScriptCheckpointDocument[];
    resumeState: ScriptCheckpointRecord['resumeState']; timestamp: string; parentId?: string | null; restoredFromId?: string | null
    /** An amend is named after the manuscript it adopted, not after the step that wrote it. */
    labelTitle?: string
  }) {
    const { stage } = input
    const definition = stage.playbookSnapshot?.stages.find(item => item.stage === stage.stage)
    const step = definition?.steps.find(item => item.no === stage.step)
    const [latest] = await this.db.select({ sequence: max(scriptCheckpoints.sequence) }).from(scriptCheckpoints).where(eq(scriptCheckpoints.stageRunId, stage.id))
    const snapshots = compactCheckpointSnapshots({ ownedDocumentIds: input.ownedDocumentIds, beforeDocuments: input.beforeDocuments,
      afterDocuments: input.afterDocuments, definition, stage: stage.stage })
    const record = ScriptCheckpointRecordSchema.parse({
      id: `script_checkpoint_${crypto.randomUUID()}`, accountId: stage.accountId, scriptId: stage.scriptId, stageRunId: stage.id, stage: stage.stage,
      sequence: (latest?.sequence ?? 0) + 1, kind: input.kind, parentId: input.parentId === undefined ? stage.checkpointHeadId : input.parentId,
      stepRunId: input.stepRunId, restoredFromId: input.restoredFromId ?? null, cursorFrom: stage.cursorFrom ?? 0, cursorTo: stage.cursorTo ?? 0,
      ownedDocumentIds: [...new Set(input.ownedDocumentIds)].sort(), ...snapshots,
      ...(input.kind === 'commit' && step ? { outputDocumentIds: snapshots.afterDocuments.filter(document => input.ownedDocumentIds.includes(document.id)
        && step.writes.some(write => write.docType === document.docType && (document.docType !== 'step_result' || document.ownerStepId === write.ownerStepId && document.ownerStage === stage.stage))).map(document => document.id) } : {}),
      ...(definition && step ? { label: { stageTitle: definition.title ?? '', stepTitle: input.labelTitle ?? step.title, step: step.no, stepId: step.id ?? `step_${stage.stage}_${step.no}`,
        finalized: input.kind === 'commit' && step.no === definition.steps.at(-1)?.no } } : {}),
      resumeState: input.resumeState, inputBaseline: { playbookVersionTag: stage.playbookVersionTag, validationConfigId: stage.validationConfigId }, createdAt: input.timestamp,
    })
    const summary = scriptCheckpointSummary(record)
    await this.db.insert(scriptCheckpoints).values({ id: record.id, accountId: record.accountId, stageRunId: record.stageRunId,
      scriptId: record.scriptId, stage: record.stage, createdAt: new Date(record.createdAt), summary, searchText: scriptCheckpointSearchText(summary),
      sequence: record.sequence, stepRunId: record.stepRunId, parentId: record.parentId,
      ownedDocumentIds: record.ownedDocumentIds, restoredFromId: record.restoredFromId, record })
    await this.db.update(scriptStageRuns).set({ checkpointHeadId: record.id }).where(and(eq(scriptStageRuns.id, stage.id), eq(scriptStageRuns.accountId, stage.accountId)))
    return record
  }
}
