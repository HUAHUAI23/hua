import { and,asc,eq,inArray,or,isNull } from 'drizzle-orm'
import { stageReadColumns } from './playbook-snapshot-store'
import { ScriptStageOperationGuardSchema,ScriptStageRunSchema,type ScriptRunEvent } from '@mina/contracts/modules/screenwriting'
import type { MinaDbClient } from '../../db/client'
import { accounts,scriptConfigurationRequests,scriptGenerationRounds,scriptStageRuns,scriptStepRuns,scriptStepRunOutputs,scriptDocumentProposals,scriptDocuments,scriptEpisodes } from '../../db/schema'
import { HttpError } from '../../lib/http/http-error'
import { appLogger } from '../../lib/logger/logger'
import { DrizzleScriptCheckpointCommitter } from './checkpoint-committer'
import { DrizzleScreenwritingRepository } from './screenwriting.drizzle-repository'
import { DrizzleScreenwritingRuntimeRepository } from './runtime.drizzle-repository'
import { lockScriptDocumentWrites } from './document-write-lock'
import { checkHash } from './validation/core'
import type { ScriptEventBus } from './screenwriting-event-bus'
import type { ScriptStageOperations,ScriptStageOperationScope } from './stage-operations'
import { DrizzleScreenwritingPlaybooksRepository } from './playbooks.drizzle-repository'
import { ScriptPlaybooksService } from './services/script-playbooks.service'
import { affectedStageDocumentIds } from './stage-invalidation'

const conflict = (code: string, message: string) => new HttpError(409, code, { fallbackMessage: message })

export class DrizzleScriptStageOperations implements ScriptStageOperations {
  constructor(private readonly db: MinaDbClient, private readonly events?: ScriptEventBus) {}

  private scope(db: MinaDbClient, input: { accountId: string; scriptId: string }, events?: ScriptEventBus): ScriptStageOperationScope {
    return { repository: new DrizzleScreenwritingRepository(db, true), runtime: new DrizzleScreenwritingRuntimeRepository(db, true, events),
      playbooks: new ScriptPlaybooksService(new DrizzleScreenwritingPlaybooksRepository(db)),
      committer: new DrizzleScriptCheckpointCommitter(db, events),
      reopenSources: async () => {
        const stages = await db.select(stageReadColumns).from(scriptStageRuns).where(and(eq(scriptStageRuns.accountId, input.accountId), eq(scriptStageRuns.scriptId, input.scriptId))).orderBy(asc(scriptStageRuns.id))
        const stageIds = stages.map((item) => item.id)
        const documents = await db.select().from(scriptDocuments).where(and(eq(scriptDocuments.accountId, input.accountId), eq(scriptDocuments.scriptId, input.scriptId), isNull(scriptDocuments.deletedAt))).orderBy(asc(scriptDocuments.id))
        const episodes = await db.select().from(scriptEpisodes).where(and(eq(scriptEpisodes.accountId, input.accountId), eq(scriptEpisodes.scriptId, input.scriptId), isNull(scriptEpisodes.deletedAt))).orderBy(asc(scriptEpisodes.id)).for('update')
        const steps = await db.select().from(scriptStepRuns).where(and(eq(scriptStepRuns.accountId, input.accountId), inArray(scriptStepRuns.stageRunId, stageIds))).orderBy(asc(scriptStepRuns.id)).for('update')
        const proposals = documents.length ? await db.select().from(scriptDocumentProposals).where(and(eq(scriptDocumentProposals.accountId, input.accountId),
          inArray(scriptDocumentProposals.documentId, documents.map((item) => item.id)), inArray(scriptDocumentProposals.status, ['pending', 'conflict']))).orderBy(asc(scriptDocumentProposals.id)).for('update') : []
        return { stages, documents, episodes, steps, proposals }
      },
    }
  }

  async inspect<T>(input: { accountId: string; scriptId: string; stage: number }, work: (scope: ScriptStageOperationScope) => Promise<T>): Promise<T> {
    return this.db.transaction(async (tx) => {
      await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, input.accountId)).for('update')
      const stages = await tx.select({ id: scriptStageRuns.id, stage: scriptStageRuns.stage }).from(scriptStageRuns)
        .where(and(eq(scriptStageRuns.accountId, input.accountId), eq(scriptStageRuns.scriptId, input.scriptId))).orderBy(asc(scriptStageRuns.id)).for('update')
      if (!stages.some((item) => item.stage === input.stage)) throw new HttpError(404, 'SCRIPT_STAGE_RUN_NOT_FOUND', { fallbackMessage: 'Stage not found.' })
      const db = tx as unknown as MinaDbClient
      await lockScriptDocumentWrites(db, input.accountId, input.scriptId)
      return work(this.scope(db, input))
    })
  }

  async execute(input: Parameters<ScriptStageOperations['execute']>[0], work: Parameters<ScriptStageOperations['execute']>[1]) {
    ScriptStageOperationGuardSchema.parse(input)
    const payloadHash = checkHash({ kind: 'stage_control', ...input })
    const pendingEvents: ScriptRunEvent[] = []
    const eventBuffer: ScriptEventBus = { publish: (event) => pendingEvents.push(event), subscribe: () => () => {} }
    const result = await this.db.transaction(async (tx) => {
      const db = tx as unknown as MinaDbClient
      const [account] = await tx.select({ id: accounts.id }).from(accounts).where(eq(accounts.id, input.accountId)).for('update')
      if (!account) throw new HttpError(404, 'SCRIPT_NOT_FOUND', { fallbackMessage: 'Script not found.' })
      const [replay] = await tx.select().from(scriptConfigurationRequests).where(and(eq(scriptConfigurationRequests.accountId, input.accountId), eq(scriptConfigurationRequests.requestId, input.requestId)))
      if (replay) {
        if (replay.payloadHash !== payloadHash) throw conflict('SCRIPT_REQUEST_CONFLICT', 'This request ID was used for another operation.')
        return ScriptStageRunSchema.parse(replay.response)
      }
      // The same order as full rollback. Lock downstream runs before the script
      // so completion/reopen cannot race each other's post-transition writes.
      const stages = await tx.select(stageReadColumns).from(scriptStageRuns).where(and(eq(scriptStageRuns.accountId, input.accountId), eq(scriptStageRuns.scriptId, input.scriptId))).orderBy(asc(scriptStageRuns.id)).for('update')
      const stage = stages.find((item) => item.stage === input.stage)
      if (!stage) throw new HttpError(404, 'SCRIPT_STAGE_RUN_NOT_FOUND', { fallbackMessage: 'Stage not found.' })
      await lockScriptDocumentWrites(db, input.accountId, input.scriptId)
      const currentStages = await tx.select({ id: scriptStageRuns.id }).from(scriptStageRuns).where(and(eq(scriptStageRuns.accountId, input.accountId), eq(scriptStageRuns.scriptId, input.scriptId)))
      if (currentStages.length !== stages.length || stage.stateRevision !== input.expectedStateRevision || stage.pendingStepRunId !== input.expectedPendingStepRunId)
        throw conflict('SCRIPT_STAGE_STATE_CONFLICT', 'The stage or pending draft changed. Refresh before continuing.')
      const [running] = await tx.select({ id: scriptStepRuns.id }).from(scriptStepRuns).where(and(inArray(scriptStepRuns.stageRunId, stages.map((item) => item.id)), eq(scriptStepRuns.status, 'running'))).limit(1)
      if (running) throw conflict('SCRIPT_STEP_ALREADY_RUNNING', 'A step is still generating. Wait before changing the stage.')
      const scope = this.scope(db, input, eventBuffer), { runtime, repository } = scope
      const beforeDocuments = await repository.listDocumentSummaries({ accountId: input.accountId, scriptId: input.scriptId })
      const result = ScriptStageRunSchema.parse(await work(scope))
      if (input.operation === 'rollback' || input.operation === 'reopen') {
        // Only this stage's own work from the reopened cursor goes back to draft. Later stages keep
        // their state and adopted manuscripts: what rests on a changed manuscript shows as stale
        // through its basis, and the author syncs it there (docs/design/script-episode-follow).
        const script = await repository.findScript(input.accountId, input.scriptId)
        const playbook = stage.playbookSnapshot ?? (script ? await scope.playbooks.resolve(input.accountId, script) : undefined)
        const episodes = await repository.listEpisodes(input.accountId, input.scriptId)
        const documentRows = beforeDocuments.map(item => ({ ...item, episodeId: item.episodeId ?? null }))
        const ids = affectedStageDocumentIds({ definitions: playbook?.stages.filter(item => item.stage === stage.stage) ?? [],
          documents: documentRows, episodes, cursorFrom: result.cursorFrom ?? 0 })
        if (ids.length) await tx.update(scriptDocuments).set({ finalizedVersion: null, updatedAt: new Date() })
          .where(and(eq(scriptDocuments.accountId, input.accountId), inArray(scriptDocuments.id, ids)))
      }
      const afterDocuments = await repository.listDocumentSummaries({ accountId: input.accountId, scriptId: input.scriptId })
      const changedDocuments = new Set(beforeDocuments.filter((before) => afterDocuments.find((after) => after.id === before.id)?.version !== before.version).map((item) => item.id))
      const supersededSteps = await tx.select({ id: scriptStepRuns.id }).from(scriptStepRuns).where(and(inArray(scriptStepRuns.stageRunId, stages.map((item) => item.id)), eq(scriptStepRuns.status, 'superseded')))
      const retiredStepIds = supersededSteps.map((item) => item.id)
      if (retiredStepIds.length) await tx.update(scriptStepRunOutputs).set({ status: 'rejected', updatedAt: new Date() }).where(and(inArray(scriptStepRunOutputs.stepRunId, retiredStepIds), eq(scriptStepRunOutputs.status, 'pending')))
      const discardedDocuments = input.operation === 'rollback' || input.operation === 'reopen' ? [...changedDocuments] : []
      if (retiredStepIds.length || discardedDocuments.length) await tx.update(scriptDocumentProposals).set({ status: 'rejected', updatedAt: new Date() }).where(and(
        eq(scriptDocumentProposals.accountId, input.accountId), inArray(scriptDocumentProposals.status, ['pending', 'conflict']),
        or(retiredStepIds.length ? inArray(scriptDocumentProposals.sourceStepRunId, retiredStepIds) : undefined,
          discardedDocuments.length ? inArray(scriptDocumentProposals.documentId, discardedDocuments) : undefined)))      // Detaching a round never erases its consumption. Close the old round in
      // the operation that detached it, including invalidated downstream runs.
      for (const before of stages.filter((item) => item.generationRoundId)) {
        const after = await runtime.findStageRun(input.accountId, input.scriptId, before.stage)
        if (after?.generationRoundId === before.generationRoundId) continue
        const [round] = await tx.select().from(scriptGenerationRounds).where(and(eq(scriptGenerationRounds.id, before.generationRoundId!), eq(scriptGenerationRounds.accountId, input.accountId)))
        if (round) await tx.update(scriptGenerationRounds).set({ record: { ...round.record, status: 'completed', updatedAt: new Date().toISOString() } }).where(eq(scriptGenerationRounds.id, round.id))
      }
      await runtime.appendEvent({ accountId: input.accountId, scriptId: input.scriptId, id: `script_event_${crypto.randomUUID()}`,
        type: 'stage.operation_completed', timestamp: new Date().toISOString(), payload: { operation: input.operation, requestId: input.requestId,
          stage: input.stage, userId: input.userId, stateRevision: result.stateRevision, step: result.step, cursorFrom: result.cursorFrom, cursorTo: result.cursorTo } })
      await tx.insert(scriptConfigurationRequests).values({ accountId: input.accountId, requestId: input.requestId, payloadHash, response: result })
      return result
    })
    for (const event of pendingEvents) try { this.events?.publish(event) } catch { appLogger.warn({ eventId: event.id }, 'Stage operation notification failed after commit') }
    return result
  }
}
