import type { ScriptCheckpointRecord,ScriptDocument,ScriptRunEvent,ScriptStageRun } from '@mina/contracts/modules/screenwriting'
import { stageReadColumns } from './playbook-snapshot-store'
import { and,asc,eq,inArray } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import { DrizzleScreenwritingRuntimeRepository } from './runtime.drizzle-repository'
import type { UpdateScriptStageRunInput } from './runtime.repository'
import { DrizzleScreenwritingRepository } from './screenwriting.drizzle-repository'
import { ScriptDocumentsService } from './services/script-documents.service'
import { scriptStageRuns,scriptDocuments,scriptDocumentProposals,scriptEpisodes,scriptStepRuns } from '../../db/schema'
import { HttpError } from '../../lib/http/http-error'
import { inCheckpointScope } from './checkpoint-snapshots'
import { checkHash } from './validation/core'
import type { ValidationDocument } from './validation/core'
import { DrizzleScriptCheckpointLedger } from './checkpoint-ledger.drizzle-repository'
import type { ScriptEventBus } from './screenwriting-event-bus'
import { appLogger } from '../../lib/logger/logger'
import { DrizzleScriptCheckpointRecovery } from './checkpoint-recovery.drizzle-repository'

export interface CommitScriptCheckpointInput {
  accountId: string
  finalizeDocumentIds: string[]
  proposalIds: string[]
  stageUpdate: UpdateScriptStageRunInput
  stepRunId: string
  timestamp: string
  ownedDocumentIds: string[]
  prepared?: Awaited<ReturnType<ScriptDocumentsService['prepareStepProposals']>>
  validationGuard?: { stageRunId: string; configId: string; roundId: string; documents: ValidationDocument[] }
}

export interface ScriptCheckpointCommitter {
  page: DrizzleScriptCheckpointLedger['page']
  detail: DrizzleScriptCheckpointLedger['detail']
  chain: DrizzleScriptCheckpointLedger['chain']
  previewRollback: DrizzleScriptCheckpointRecovery['preview']
  rollback: DrizzleScriptCheckpointRecovery['restore']
  ensureBaseline(input: { accountId: string; scriptId: string; stage: number; expectedStateRevision: number; ownedDocumentIds: string[]; timestamp: string }): Promise<ScriptCheckpointRecord>
  commit(input: CommitScriptCheckpointInput): Promise<{
    documents: ScriptDocument[]
    stageRun: ScriptStageRun
  }>
}

/**
 * Commits every document produced by a checkpoint together with output status,
 * finalization flags, and the state-machine cursor in one database transaction.
 */
export class DrizzleScriptCheckpointCommitter implements ScriptCheckpointCommitter {
  constructor(private readonly db: MinaDbClient, private readonly events?: ScriptEventBus) {}

  previewRollback(input: Parameters<DrizzleScriptCheckpointRecovery['preview']>[0]) { return new DrizzleScriptCheckpointRecovery(this.db, this.events).preview(input) }
  rollback(input: Parameters<DrizzleScriptCheckpointRecovery['restore']>[0]) { return new DrizzleScriptCheckpointRecovery(this.db, this.events).restore(input) }

  private announce(event: ScriptRunEvent | null) {
    if (!event) return
    try { this.events?.publish(event) } catch {
      // The durable event and checkpoint are already committed. A disconnected
      // subscriber can replay the event; it must not make this write look failed.
      appLogger.warn({ eventId: event.id, scriptId: event.scriptId }, 'Checkpoint notification failed after commit')
    }
  }

  chain(...input: Parameters<DrizzleScriptCheckpointLedger['chain']>) { return new DrizzleScriptCheckpointLedger(this.db).chain(...input) }
  /** Complete snapshots of a stage, for verification only; runtime paths read summaries and details. */
  list(accountId: string, scriptId: string, stage: number) { return new DrizzleScriptCheckpointLedger(this.db).list(accountId, scriptId, stage) }
  page(...input: Parameters<DrizzleScriptCheckpointLedger['page']>) { return new DrizzleScriptCheckpointLedger(this.db).page(...input) }
  detail(...input: Parameters<DrizzleScriptCheckpointLedger['detail']>) { return new DrizzleScriptCheckpointLedger(this.db).detail(...input) }

  async ensureBaseline(input: Parameters<ScriptCheckpointCommitter['ensureBaseline']>[0]) {
    const result = await this.db.transaction(async (tx) => {
      const db = tx as unknown as MinaDbClient
      const [stage] = await tx.select(stageReadColumns).from(scriptStageRuns).where(and(eq(scriptStageRuns.accountId, input.accountId), eq(scriptStageRuns.scriptId, input.scriptId), eq(scriptStageRuns.stage, input.stage))).for('update')
      if (!stage || stage.stateRevision !== input.expectedStateRevision) throw new Error('SCRIPT_STAGE_STATE_CONFLICT')
      const ledger = new DrizzleScriptCheckpointLedger(db)
      const checkpoint = await ledger.ensureBaseline(stage, input.ownedDocumentIds, input.timestamp)
      const event = checkpoint.id !== stage.checkpointHeadId ? await new DrizzleScreenwritingRuntimeRepository(db, true).appendEvent({
        accountId: input.accountId, scriptId: input.scriptId, id: `script_event_${crypto.randomUUID()}`, type: 'checkpoint.baseline',
        payload: { stage: input.stage, checkpointId: checkpoint.id, resumeState: checkpoint.resumeState }, timestamp: input.timestamp,
      }) : null
      return { checkpoint, event }
    })
    this.announce(result.event)
    return result.checkpoint
  }

  /** Adopts a manuscript's current text in place (docs/design/script-revision-sync).
   * A completed owner stage records an `amend` on its timeline, labelled with the
   * step that writes the document; the stage itself does not move. */
  async amend(input: { accountId: string; scriptId: string; documentId: string; expectedVersion: number; timestamp: string }) {
    const result = await this.db.transaction(async (tx) => {
      const db = tx as unknown as MinaDbClient
      const repository = new DrizzleScreenwritingRepository(db, true), ledger = new DrizzleScriptCheckpointLedger(db)
      const stages = await tx.select(stageReadColumns).from(scriptStageRuns).where(and(eq(scriptStageRuns.accountId, input.accountId),
        eq(scriptStageRuns.scriptId, input.scriptId))).orderBy(asc(scriptStageRuns.id)).for('update')
      const [running] = stages.length ? await tx.select({ id: scriptStepRuns.id }).from(scriptStepRuns)
        .where(and(inArray(scriptStepRuns.stageRunId, stages.map(stage => stage.id)), eq(scriptStepRuns.status, 'running'))).limit(1) : []
      if (running) throw new HttpError(409, 'SCRIPT_REVISION_BUSY', { fallbackMessage: 'Writing is in progress. Adopt once it finishes.', messageKey: 'api_error_script_revision_busy' })
      const document = await repository.findDocument(input.accountId, input.documentId)
      if (!document || document.scriptId !== input.scriptId) throw new HttpError(404, 'SCRIPT_DOCUMENT_NOT_FOUND', { fallbackMessage: 'Script document not found.' })
      if (document.version !== input.expectedVersion) throw new HttpError(409, 'SCRIPT_DOCUMENT_VERSION_CONFLICT', { fallbackMessage: 'The document changed. Reload it before adopting.', params: { currentVersion: document.version } })
      const owner = stages.find(stage => stage.playbookSnapshot && inCheckpointScope(stage.playbookSnapshot.stages.find(item => item.stage === stage.stage), stage.stage)(document))
      const recorded = owner?.status === 'stage_done' && owner.checkpointHeadId && document.finalizedVersion !== document.version
      const before = recorded ? await ledger.captureDocuments(input.accountId, input.scriptId, [document.id]) : []
      const adopted = await repository.finalizeDocument({ accountId: input.accountId, documentId: document.id, timestamp: input.timestamp })
      if (!adopted) throw new HttpError(404, 'SCRIPT_DOCUMENT_NOT_FOUND', { fallbackMessage: 'Script document not found.' })
      if (!recorded || !owner) return { document: adopted, event: null }
      const definition = owner.playbookSnapshot!.stages.find(item => item.stage === owner.stage)
      const step = definition?.steps.findLast(item => item.writes.some(write => write.docType === document.docType
        && (document.docType !== 'step_result' || write.ownerStepId === document.ownerStepId)))
      const [episode] = document.episodeId && definition?.episodic ? await tx.select({ number: scriptEpisodes.number }).from(scriptEpisodes)
        .where(and(eq(scriptEpisodes.id, document.episodeId), eq(scriptEpisodes.accountId, input.accountId))) : []
      const checkpoint = await ledger.append({ stage: { ...owner, ...(step ? { step: step.no } : {}), ...(episode ? { cursorFrom: episode.number, cursorTo: episode.number } : {}) },
        kind: 'amend', stepRunId: null, ownedDocumentIds: [document.id], beforeDocuments: before, labelTitle: document.title,
        afterDocuments: await ledger.captureDocuments(input.accountId, input.scriptId, [document.id]),
        resumeState: { step: owner.step, cursorFrom: owner.cursorFrom ?? 0, cursorTo: owner.cursorTo ?? 0, status: 'stage_done' }, timestamp: input.timestamp })
      const event = await new DrizzleScreenwritingRuntimeRepository(db, true).appendEvent({ accountId: input.accountId, scriptId: input.scriptId,
        id: `script_event_${crypto.randomUUID()}`, type: 'document.adopted', timestamp: input.timestamp,
        payload: { stage: owner.stage, documentId: document.id, version: adopted.version, checkpointId: checkpoint.id } })
      return { document: adopted, event }
    })
    this.announce(result.event)
    return result.document
  }

  async commit(input: CommitScriptCheckpointInput) {
    const result = await this.db.transaction(async (tx) => {
      const scopedDb = tx as unknown as MinaDbClient
      const repository = new DrizzleScreenwritingRepository(scopedDb, true)
      const runtime = new DrizzleScreenwritingRuntimeRepository(scopedDb, true)
      const ledger = new DrizzleScriptCheckpointLedger(scopedDb)
      const documentsService = new ScriptDocumentsService(repository)
      const [stage] = await tx.select(stageReadColumns).from(scriptStageRuns).where(and(eq(scriptStageRuns.accountId, input.accountId),
        eq(scriptStageRuns.scriptId, input.stageUpdate.scriptId), eq(scriptStageRuns.stage, input.stageUpdate.stage))).for('update')
      if (!stage || stage.pendingStepRunId !== input.stepRunId || (input.stageUpdate.expectedStateRevision !== undefined && stage.stateRevision !== input.stageUpdate.expectedStateRevision)) throw new Error('SCRIPT_STAGE_STATE_CONFLICT')
      const [running] = await tx.select({ id: scriptStepRuns.id }).from(scriptStepRuns).where(and(eq(scriptStepRuns.stageRunId, stage.id), eq(scriptStepRuns.status, 'running')))
      if (running) throw new Error('SCRIPT_STEP_ALREADY_RUNNING')
      const beforeDocuments = await ledger.captureDocuments(input.accountId, stage.scriptId, input.ownedDocumentIds)
      const head = await ledger.ensureBaseline(stage, input.ownedDocumentIds, input.timestamp)
      stage.checkpointHeadId = head.id
      if (input.validationGuard) {
        const guard = input.validationGuard
        if (stage.id !== guard.stageRunId || stage.validationConfigId !== guard.configId || stage.generationRoundId !== guard.roundId) throw new Error('SCRIPT_VALIDATION_STALE')
        // Stable lock order covers all document dependencies as well as writes.
        const rows = guard.documents.length ? await tx.select().from(scriptDocuments).where(and(eq(scriptDocuments.accountId, input.accountId),
          inArray(scriptDocuments.id, guard.documents.map((document) => document.id)))).orderBy(asc(scriptDocuments.id)).for('update') : []
        if (rows.length !== guard.documents.length || rows.some((row) => {
          const expected = guard.documents.find((document) => document.id === row.id)!
          return row.version !== expected.revision || row.content !== expected.content
        })) throw new Error('SCRIPT_VALIDATION_STALE')
      }
      if (input.proposalIds.length) await tx.select({ id: scriptDocumentProposals.id }).from(scriptDocumentProposals)
        .where(and(eq(scriptDocumentProposals.accountId, input.accountId), inArray(scriptDocumentProposals.id, input.proposalIds)))
        .orderBy(asc(scriptDocumentProposals.id)).for('update')
      const current = await documentsService.prepareStepProposals(input.accountId, input.proposalIds)
      if (input.prepared && checkHash(current) !== checkHash(input.prepared)) {
        // Version IDs are freshly allocated; compare only the reviewed candidate
        // and proposal fingerprint, never allocation metadata.
        const comparable = (value: typeof current) => ({ existing: value.existing, pending: value.pending.map(({ versionId, ...item }) => item) })
        if (checkHash(comparable(current)) !== checkHash(comparable(input.prepared))) throw new Error('SCRIPT_VALIDATION_STALE')
      }
      const documents = await documentsService.applyPreparedStepProposals(input.accountId, input.prepared ?? current)
      await runtime.updateStepOutputs({
        accountId: input.accountId,
        appliedVersions: Object.fromEntries(documents.map((document) => [document.id, document.version])),
        status: 'applied',
        stepRunId: input.stepRunId,
        timestamp: input.timestamp,
      })
      for (const documentId of input.finalizeDocumentIds) {
        await documentsService.finalize(input.accountId, documentId)
      }
      const stageRun = await runtime.updateStageRun({ ...input.stageUpdate, includePlaybookSnapshot: false })
      if (!stageRun) throw new Error('SCRIPT_STAGE_RUN_LOST')
      if (stageRun.status !== 'running' && stageRun.status !== 'stage_done') throw new Error('SCRIPT_STAGE_STATE_CONFLICT')
      const checkpoint = await ledger.append({ stage, kind: 'commit', stepRunId: input.stepRunId, ownedDocumentIds: input.ownedDocumentIds,
        beforeDocuments, afterDocuments: await ledger.captureDocuments(input.accountId, stage.scriptId, input.ownedDocumentIds),
        resumeState: { step: stageRun.step, cursorFrom: stageRun.cursorFrom ?? 0, cursorTo: stageRun.cursorTo ?? 0, status: stageRun.status }, timestamp: input.timestamp })
      const event = await runtime.appendEvent({ accountId: input.accountId, scriptId: stage.scriptId, id: `script_event_${crypto.randomUUID()}`, type: 'checkpoint.committed',
        payload: { stage: stage.stage, stepRunId: input.stepRunId, checkpointId: checkpoint.id, stateRevision: stageRun.stateRevision, resumeState: checkpoint.resumeState }, timestamp: input.timestamp })
      return { documents, stageRun: { ...stageRun, checkpointHeadId: checkpoint.id }, event }
    })
    this.announce(result.event)
    return { documents: result.documents, stageRun: result.stageRun }
  }
}
