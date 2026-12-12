import { createHash } from 'node:crypto'
import { stageReadColumns, stageSnapshot } from './playbook-snapshot-store'
import { and,asc,desc,eq,gte,inArray,or,sql } from 'drizzle-orm'
import {
ScriptRollbackPreviewSchema,ScriptRollbackResponseSchema,
type ScriptCheckpointKind,type ScriptRollbackPreviewRequest,type ScriptRollbackRequest
} from '@mina/contracts/modules/screenwriting'
import type { MinaDbClient } from '../../db/client'
import {
accounts,scripts,scriptCheckpoints,scriptConfigurationRequests,scriptDocuments,scriptDocumentProposals,
scriptDocumentVersions,scriptEpisodes,scriptGenerationRounds,scriptRollbackPreviews,scriptStageRuns,scriptStepRunOutputs,scriptStepRuns
} from '../../db/schema'
import { HttpError } from '../../lib/http/http-error'
import { lockScriptDocumentWrites } from './document-write-lock'
import { DrizzleScriptCheckpointLedger } from './checkpoint-ledger.drizzle-repository'
import { DrizzleScreenwritingRuntimeRepository } from './runtime.drizzle-repository'
import { DrizzleScreenwritingRepository } from './screenwriting.drizzle-repository'
import { activeScriptCheckpoints,prepareScriptRollback } from './rollback-plan'
import { checkpointSnapshot } from './checkpoint-snapshots'
import { checkHash } from './validation/core'
import type { ScriptEventBus } from './screenwriting-event-bus'
import { appLogger } from '../../lib/logger/logger'

export type ScriptRecoveryScope = { accountId: string; userId: string; scriptId: string; stage: number; timestamp: string }
const fail = (code: string, message: string, status: 404 | 409 = 409) => new HttpError(status, code, { fallbackMessage: message })
const uuid = (prefix: string) => `${prefix}_${crypto.randomUUID()}`

export class DrizzleScriptCheckpointRecovery {
  constructor(private readonly db: MinaDbClient, private readonly events?: ScriptEventBus) {}

  private async request(db: MinaDbClient, input: ScriptRecoveryScope, requestId: string, hash: string) {
    const [account] = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, input.accountId)).for('update')
    if (!account) throw fail('SCRIPT_NOT_FOUND', 'Script not found.', 404)
    const [replay] = await db.select().from(scriptConfigurationRequests).where(and(eq(scriptConfigurationRequests.accountId, input.accountId), eq(scriptConfigurationRequests.requestId, requestId)))
    if (replay && replay.payloadHash !== hash) throw fail('SCRIPT_REQUEST_CONFLICT', 'This request ID was used for another operation.')
    return replay?.response
  }

  private async sources(db: MinaDbClient, input: ScriptRecoveryScope, checkpointId: string, historical = false) {
    const stages = await db.select({ ...stageReadColumns,
      playbookSnapshot: sql<typeof scriptStageRuns.$inferSelect['playbookSnapshot']>`case when ${scriptStageRuns.stage} = ${input.stage} then ${stageSnapshot} else null end`,
    }).from(scriptStageRuns).where(and(eq(scriptStageRuns.accountId, input.accountId), eq(scriptStageRuns.scriptId, input.scriptId))).orderBy(asc(scriptStageRuns.id)).for('update')
    const stage = stages.find((item) => item.stage === input.stage)
    if (!stage) throw fail('SCRIPT_STAGE_RUN_NOT_FOUND', 'Stage not found.', 404)
    await lockScriptDocumentWrites(db, input.accountId, input.scriptId)
    // The script row also prevents new stage/document FK insertions. Re-read
    // after acquiring it to detect a stage inserted while we acquired locks.
    const currentStages = await db.select({ id: scriptStageRuns.id }).from(scriptStageRuns).where(and(eq(scriptStageRuns.accountId, input.accountId), eq(scriptStageRuns.scriptId, input.scriptId)))
    if (currentStages.length !== stages.length) throw fail('SCRIPT_ROLLBACK_STALE', 'The stage list changed. Refresh the preview.')
    const stageIds = stages.map((item) => item.id)
    const checkpointGraph = await db.select({ id: scriptCheckpoints.id, parentId: scriptCheckpoints.parentId,
      sequence: scriptCheckpoints.sequence, kind: sql<ScriptCheckpointKind>`${scriptCheckpoints.summary}->>'kind'`,
      ownedDocumentIds: sql<string[]>`coalesce(${scriptCheckpoints.ownedDocumentIds}, ${scriptCheckpoints.record}->'ownedDocumentIds', '[]'::jsonb)`,
    }).from(scriptCheckpoints).where(and(eq(scriptCheckpoints.accountId, input.accountId), eq(scriptCheckpoints.stageRunId, stage.id))).orderBy(desc(scriptCheckpoints.sequence))
    if (!checkpointGraph.some(item => item.id === checkpointId)) throw fail('SCRIPT_CHECKPOINT_NOT_FOUND', 'Checkpoint not found.', 404)
    const recorded = await new DrizzleScriptCheckpointLedger(db).detail(input.accountId, input.scriptId, checkpointId)
    if (!recorded) throw fail('SCRIPT_CHECKPOINT_NOT_FOUND', 'Checkpoint not found.', 404)
    const documents = await db.select().from(scriptDocuments).where(and(eq(scriptDocuments.accountId, input.accountId), eq(scriptDocuments.scriptId, input.scriptId))).orderBy(asc(scriptDocuments.id)).for('update')
    const episodes = await db.select().from(scriptEpisodes).where(and(eq(scriptEpisodes.accountId, input.accountId), eq(scriptEpisodes.scriptId, input.scriptId))).orderBy(asc(scriptEpisodes.id)).for('update')
    const steps = await db.select({ id: scriptStepRuns.id, stageRunId: scriptStepRuns.stageRunId, stage: scriptStepRuns.stage,
      step: scriptStepRuns.step, cursorFrom: scriptStepRuns.cursorFrom, cursorTo: scriptStepRuns.cursorTo, status: scriptStepRuns.status,
    }).from(scriptStepRuns).where(and(eq(scriptStepRuns.accountId, input.accountId), inArray(scriptStepRuns.stageRunId, stageIds))).orderBy(asc(scriptStepRuns.id)).for('update')
    const proposals = documents.length ? await db.select().from(scriptDocumentProposals).where(and(eq(scriptDocumentProposals.accountId, input.accountId),
      inArray(scriptDocumentProposals.documentId, documents.map((item) => item.id)), inArray(scriptDocumentProposals.status, ['pending', 'conflict']))).orderBy(asc(scriptDocumentProposals.id)).for('update') : []
    const owned = [...new Set((historical ? checkpointGraph : activeScriptCheckpoints(stage.checkpointHeadId, checkpointGraph)).flatMap((item) => item.ownedDocumentIds))]
    // Later checkpoints may own documents this one only mapped; expand them.
    const checkpoint = { ...recorded, beforeDocuments: checkpointSnapshot(recorded, 'before', documents, owned),
      afterDocuments: checkpointSnapshot(recorded, 'after', documents, owned) }
    const checkpoints = [checkpoint]
    const snapshotVersions = [...checkpoint.beforeDocuments, ...checkpoint.afterDocuments].filter(item => owned.includes(item.id))
    const neededBodies = snapshotVersions.length ? or(...snapshotVersions.map(item => and(
      eq(scriptDocumentVersions.documentId, item.id), eq(scriptDocumentVersions.version, item.version))))! : sql`false`
    // The two possible starting points need bodies; later writes need only
    // provenance for manual-edit acknowledgement and external-write conflicts.
    const versions = owned.length ? await db.select({ id: scriptDocumentVersions.id, documentId: scriptDocumentVersions.documentId,
      version: scriptDocumentVersions.version, actorType: scriptDocumentVersions.actorType,
      changeKind: scriptDocumentVersions.changeKind, sourceStepRunId: scriptDocumentVersions.sourceStepRunId, basisRefs: scriptDocumentVersions.basisRefs,
      content: sql<string | null>`case when ${neededBodies} then ${scriptDocumentVersions.content} else null end`,
    }).from(scriptDocumentVersions).where(and(eq(scriptDocumentVersions.accountId, input.accountId), or(...owned.map((id) => and(
      eq(scriptDocumentVersions.documentId, id), gte(scriptDocumentVersions.version, Math.min(checkpoint.beforeDocuments.find((item) => item.id === id)?.version ?? 1, checkpoint.afterDocuments.find((item) => item.id === id)?.version ?? 1))))))).orderBy(asc(scriptDocumentVersions.documentId), asc(scriptDocumentVersions.version)) : []
    for (const snapshot of [...checkpoint.beforeDocuments, ...checkpoint.afterDocuments].filter(item => !item.contentHash)) {
      const saved = versions.find(item => item.documentId === snapshot.id && item.version === snapshot.version)
      if (saved?.content != null) Object.assign(snapshot, { contentHash: checkHash(saved.content), basisRefs: saved.basisRefs })
    }
    return { stage, stages, documents, episodes, proposals, steps, checkpoints, checkpointGraph, versions }
  }

  async preview(input: ScriptRecoveryScope & { request: ScriptRollbackPreviewRequest }) {
    const { timestamp, ...payload } = input, payloadHash = checkHash({ operation: 'rollback_preview', ...payload })
    return this.db.transaction(async (tx) => {
      const db = tx as unknown as MinaDbClient
      const replay = await this.request(db, input, input.request.requestId, payloadHash)
      if (replay) return ScriptRollbackPreviewSchema.parse(replay)
      const source = await this.sources(db, input, input.request.checkpointId, input.request.scope === 'history')
      if (source.stage.stateRevision !== input.request.expectedStateRevision) throw fail('SCRIPT_STAGE_STATE_CONFLICT', 'The stage changed. Refresh before previewing.')
      const options = { scope: input.request.scope ?? 'current', mode: input.request.mode ?? 'continue' }
      const plan = prepareScriptRollback(source, input.request.checkpointId, options)
      const preview = ScriptRollbackPreviewSchema.parse({ previewToken: uuid('rollback_preview'), checkpointId: plan.checkpoint.id,
        expectedStateRevision: source.stage.stateRevision, expiresAt: new Date(new Date(timestamp).getTime() + 10 * 60_000).toISOString(),
        ...options, resumeState: plan.resumeState, canRestore: plan.conflicts.length === 0, conflicts: plan.conflicts,
        documents: plan.documents, drafts: plan.drafts, downstreamStages: plan.downstreamStages })
      await db.insert(scriptRollbackPreviews).values({ id: preview.previewToken, accountId: input.accountId, stageRunId: source.stage.id, userId: input.userId,
        fingerprint: plan.fingerprint, preview, expiresAt: new Date(preview.expiresAt) })
      await db.insert(scriptConfigurationRequests).values({ accountId: input.accountId, requestId: input.request.requestId, payloadHash, response: preview })
      return preview
    })
  }

  async restore(input: ScriptRecoveryScope & { request: ScriptRollbackRequest }) {
    const { timestamp, ...payload } = input, payloadHash = checkHash({ operation: 'checkpoint_rollback', ...payload })
    const result = await this.db.transaction(async (tx) => {
      const db = tx as unknown as MinaDbClient
      const replay = await this.request(db, input, input.request.requestId, payloadHash)
      if (replay) return { response: ScriptRollbackResponseSchema.parse(replay), event: null }
      const [saved] = await db.select().from(scriptRollbackPreviews).where(and(eq(scriptRollbackPreviews.id, input.request.previewToken),
        eq(scriptRollbackPreviews.accountId, input.accountId), eq(scriptRollbackPreviews.userId, input.userId)))
      if (!saved || saved.expiresAt.getTime() <= new Date(timestamp).getTime()) throw fail('SCRIPT_ROLLBACK_PREVIEW_EXPIRED', 'The preview has expired. Refresh it before restoring.')
      const source = await this.sources(db, input, saved.preview.checkpointId, saved.preview.scope === 'history')
      if (source.stage.id !== saved.stageRunId || source.stage.stateRevision !== input.request.expectedStateRevision || saved.preview.expectedStateRevision !== input.request.expectedStateRevision)
        throw fail('SCRIPT_ROLLBACK_STALE', 'The stage changed after preview. Refresh the preview.')
      const plan = prepareScriptRollback(source, saved.preview.checkpointId, { scope: saved.preview.scope ?? 'current', mode: saved.preview.mode ?? 'continue' })
      if (plan.fingerprint !== saved.fingerprint) throw fail('SCRIPT_ROLLBACK_STALE', 'A document, plan or draft changed after preview. Refresh the preview.')
      if (plan.conflicts.length) throw fail('SCRIPT_ROLLBACK_DEPENDENCY_CONFLICT', 'Resolve the conflicts shown in the preview before restoring.')
      if (!input.request.acknowledgeManualChanges && [...plan.documents, ...plan.drafts].some((item) => item.manualChanges))
        throw fail('SCRIPT_ROLLBACK_MANUAL_ACK_REQUIRED', 'Review and acknowledge the manual edits shown in the preview.')
      const ledger = new DrizzleScriptCheckpointLedger(db), runtime = new DrizzleScreenwritingRuntimeRepository(db, true)
      const beforeDocuments = await ledger.captureDocuments(input.accountId, input.scriptId, plan.ownedDocumentIds), at = new Date(timestamp)
      const restoredDocuments = new Map<string, { revision: number; contentHash: string }>()
      for (const change of plan.documents) {
        if (change.after === null) {
          await db.update(scriptDocuments).set({ deletedAt: at, finalizedVersion: null, updatedAt: at }).where(eq(scriptDocuments.id, change.id))
          continue
        }
        const target = plan.targetSnapshots.find((item) => item.id === change.id)!
        const version = change.fromVersion + 1, contentHash = createHash('sha256').update(change.after).digest('hex')
        await db.update(scriptDocuments).set({ content: change.after, contentHash, title: target.title, version, baseVersion: change.fromVersion,
          ...(target.contentFormat ? { contentFormat: target.contentFormat, bodySectionId: target.bodySectionId } : {}), basisRefs: target.basisRefs ?? null,
          actorType: 'human', changeKind: 'restore', sourceStepRunId: null, lastEditedByUserId: input.userId,
          finalizedVersion: change.restoreFinalized ? version : null, deletedAt: null, updatedAt: at }).where(eq(scriptDocuments.id, change.id))
        await db.insert(scriptDocumentVersions).values({ id: uuid('script_document_version'), accountId: input.accountId, documentId: change.id,
          basisRefs: target.basisRefs ?? null,
          version, content: change.after, contentHash, parentVersion: change.fromVersion, actorType: 'human', changeKind: 'restore', authoredByUserId: input.userId,
          authoredAt: at, createdAt: at, updatedAt: at })
        restoredDocuments.set(change.id, { revision: version, contentHash: checkHash(change.after) })
      }
      if (plan.drafts.length) await db.update(scriptDocumentProposals).set({ status: 'rejected', updatedAt: at }).where(inArray(scriptDocumentProposals.id, plan.drafts.map((item) => item.id)))
      if (plan.discardedStepIds.length) {
        await db.update(scriptStepRuns).set({ status: 'superseded', updatedAt: at }).where(inArray(scriptStepRuns.id, plan.discardedStepIds))
        await db.update(scriptStepRunOutputs).set({ status: 'rejected', updatedAt: at }).where(and(inArray(scriptStepRunOutputs.stepRunId, plan.discardedStepIds), eq(scriptStepRunOutputs.status, 'pending')))
      }
      // Only the restored stage moves. Later stages keep their state and adopted manuscripts; the
      // ones written from a restored manuscript show as stale through their basis (docs/design/script-episode-follow).
      if (source.stage.generationRoundId) {
        const rounds = await db.select().from(scriptGenerationRounds).where(and(eq(scriptGenerationRounds.accountId, input.accountId), eq(scriptGenerationRounds.id, source.stage.generationRoundId)))
        for (const round of rounds) await db.update(scriptGenerationRounds).set({ record: { ...round.record, status: 'completed', updatedAt: timestamp } }).where(eq(scriptGenerationRounds.id, round.id))
      }
      await db.update(scriptStageRuns).set({
        status: plan.resumeState.status, pendingStepRunId: null, generationRoundId: null, completedAt: plan.resumeState.status === 'stage_done' ? at : null,
        pauseReason: null, stateRevision: sql`${scriptStageRuns.stateRevision} + 1`, updatedAt: at,
        step: plan.resumeState.step, cursorFrom: plan.resumeState.cursorFrom || null, cursorTo: plan.resumeState.cursorTo || null, attempt: 0, reopenedFromVersion: null,
      }).where(eq(scriptStageRuns.id, source.stage.id))
      await db.update(scripts).set({ status: 'drafting', updatedAt: at }).where(eq(scripts.id, input.scriptId))
      const checkpoint = await ledger.append({ stage: { ...source.stage, step: plan.resumeState.step, cursorFrom: plan.resumeState.cursorFrom || null, cursorTo: plan.resumeState.cursorTo || null }, kind: 'restore', stepRunId: null, parentId: plan.checkpoint.id,
        restoredFromId: plan.checkpoint.id, ownedDocumentIds: plan.ownedDocumentIds, beforeDocuments,
        afterDocuments: await ledger.captureDocuments(input.accountId, input.scriptId, plan.ownedDocumentIds), resumeState: plan.resumeState, timestamp })
      const repository = new DrizzleScreenwritingRepository(db, true)
      const response = ScriptRollbackResponseSchema.parse({ checkpoint, stageRun: await runtime.findStageRun(input.accountId, input.scriptId, input.stage),
        documents: await repository.listDocuments({ accountId: input.accountId, scriptId: input.scriptId, documentIds: [...restoredDocuments.keys()] }) })
      const event = await runtime.appendEvent({ accountId: input.accountId, scriptId: input.scriptId, id: uuid('script_event'), type: 'checkpoint.rolled_back', timestamp,
        payload: { stage: input.stage, checkpointId: checkpoint.id, restoredFromId: plan.checkpoint.id, stateRevision: response.stageRun.stateRevision,
          resumeState: checkpoint.resumeState, beforeVersions: Object.fromEntries(plan.documents.map((item) => [item.id, item.fromVersion])),
          afterVersions: Object.fromEntries(response.documents.map((item) => [item.id, item.version])), downstreamStages: plan.downstreamStages } })
      await db.insert(scriptConfigurationRequests).values({ accountId: input.accountId, requestId: input.request.requestId, payloadHash, response })
      return { response, event }
    })
    if (result.event) try { this.events?.publish(result.event) } catch { appLogger.warn({ eventId: result.event.id }, 'Rollback notification failed after commit') }
    return result.response
  }
}
