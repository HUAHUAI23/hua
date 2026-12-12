import { and,asc,desc,eq,gt,gte,inArray,isNull,lt,max,or,sql } from 'drizzle-orm'
import { ScriptGenerationRoundRecordSchema } from '@mina/contracts/modules/screenwriting'
import type {
ScriptPlaybookSnapshot,
ScriptRunEvent,
ScriptSession,
ScriptSessionMessage,
ScriptStepRun,
ScriptStepRunOutput,
} from '@mina/contracts/modules/screenwriting'

import type { MinaDbClient } from '../../db/client'
import { lockAccountForScriptWrite } from './document-write-lock'
import { storedScriptMessageBody } from './script-attachment-storage'
import { DrizzleGenerationTargetStore } from './generation-target-store.drizzle-repository'
import {
scriptRunEvents,
scriptEventStreams,
scriptSessionMessages,
scriptSessions,
scriptStageRuns,
scriptStepRunOutputs,
scriptStepRuns,
scriptGenerationRounds,
scripts,
} from '../../db/schema'
import type {
CreateScriptStageRunInput,
ClaimScriptStepRunResult,
CreateScriptStepRunInput,
ScreenwritingRuntimeRepository,
ScriptStageRunRecord,
UpdateScriptStageRunInput,
} from './runtime.repository'
import type { ScriptEventBus } from './screenwriting-event-bus'
import { DrizzleScreenwritingValidationRuntimeRepository } from './validation-runtime.drizzle-repository'
import { checkHash } from './validation/core'
import { putPlaybookSnapshot, stageReadColumns, stageStatusColumns } from './playbook-snapshot-store'
import { CastSyncJobStore } from './cast-sync-job-store'
import { SCRIPT_STEP_LEASE_MS } from './engine/execution-lease'

const toDate = (value: string) => new Date(value)
const toIso = (value: Date) => value.toISOString()
const encodeStepCursor = (createdAt: Date, id: string): string =>
  Buffer.from(JSON.stringify([createdAt.toISOString(), id])).toString('base64url')
const decodeStepCursor = (cursor: string): [Date, string] | undefined => {
  try {
    const value = JSON.parse(Buffer.from(cursor, 'base64url').toString('utf8')) as unknown
    return Array.isArray(value) && typeof value[0] === 'string' && typeof value[1] === 'string'
      ? [new Date(value[0]), value[1]]
      : undefined
  } catch {
    return undefined
  }
}
const sessionFromRow = (row: typeof scriptSessions.$inferSelect): ScriptSession => ({
  accountId: row.accountId,
  createdAt: toIso(row.createdAt),
  id: row.id,
  scriptId: row.scriptId,
  stage: row.stage,
  updatedAt: toIso(row.updatedAt),
})
const stageRunFromRow = (row: Omit<typeof scriptStageRuns.$inferSelect, 'playbookSnapshot' | 'playbookSnapshotId' | 'sharedPlaybookSnapshotId'>
  & Partial<Pick<typeof scriptStageRuns.$inferSelect, 'playbookSnapshot' | 'playbookSnapshotId'>>): ScriptStageRunRecord => ({
  executionVersion: 2, stateRevision: row.stateRevision,
  ...(row.validationConfigId ? { validationConfigId: row.validationConfigId } : {}),
  ...(row.generationRoundId ? { generationRoundId: row.generationRoundId } : {}),
  ...(row.pauseReason ? { pauseReason: row.pauseReason } : {}),
  accountId: row.accountId,
  attempt: row.attempt,
  ...(row.completedAt ? { completedAt: toIso(row.completedAt) } : {}),
  ...(row.cursorFrom ? { cursorFrom: row.cursorFrom } : {}),
  ...(row.cursorTo ? { cursorTo: row.cursorTo } : {}),
  id: row.id,
  ...(row.pendingStepRunId ? { pendingStepRunId: row.pendingStepRunId } : {}),
  ...(row.playbookId ? { playbookId: row.playbookId } : {}),
  ...(row.playbookSnapshot ? { playbookSnapshot: row.playbookSnapshot } : {}),
  ...(row.playbookVersionTag ? { playbookVersionTag: row.playbookVersionTag } : {}),
  ...(row.reopenedFromVersion ? { reopenedFromVersion: row.reopenedFromVersion } : {}),
  ...(row.checkpointHeadId ? { checkpointHeadId: row.checkpointHeadId } : {}),
  ...(row.autoContinue ? { autoContinue: true } : {}),
  ...(row.autoWrite ? { autoWrite: row.autoWrite } : {}),
  scriptId: row.scriptId,
  ...(row.sessionId ? { sessionId: row.sessionId } : {}),
  stage: row.stage,
  ...(row.startedAt ? { startedAt: toIso(row.startedAt) } : {}),
  status: row.status,
  step: row.step,
  ...(row.upstreamVersionTag ? { upstreamVersionTag: row.upstreamVersionTag } : {}),
  updatedAt: toIso(row.updatedAt),
})
const stepRunFromRow = (row: typeof scriptStepRuns.$inferSelect): ScriptStepRun => ({
  promptSource: row.promptSource,
  ...(row.generationRoundId ? { generationRoundId: row.generationRoundId } : {}),
  accountId: row.accountId,
  attempt: row.attempt,
  ...(row.cachedTokens !== null ? { cachedTokens: row.cachedTokens } : {}),
  ...(row.completionTokens !== null ? { completionTokens: row.completionTokens } : {}),
  cursorFrom: row.cursorFrom,
  cursorTo: row.cursorTo,
  credentialSource: row.credentialSource,
  ...(row.errorCode ? { errorCode: row.errorCode } : {}),
  ...(row.errorMessage ? { errorMessage: row.errorMessage } : {}),
  ...(row.finishedAt ? { finishedAt: toIso(row.finishedAt) } : {}),
  id: row.id,
  ...(row.latencyMs !== null ? { latencyMs: row.latencyMs } : {}),
  ...(row.modelId ? { modelId: row.modelId } : {}),
  ...(row.modelTier ? { modelTier: row.modelTier } : {}),
  moduleFingerprints: row.moduleFingerprints,
  moduleKeys: row.moduleKeys,
  ...(Object.keys(row.moduleNames ?? {}).length ? { moduleNames: row.moduleNames } : {}),
  ...(row.routing ? { routing: row.routing } : {}),
  ...(row.promptTokens !== null ? { promptTokens: row.promptTokens } : {}),
  stage: row.stage,
  ...(row.stageInstructionHash ? { stageInstructionHash: row.stageInstructionHash } : {}),
  stageRunId: row.stageRunId,
  startedAt: toIso(row.startedAt),
  status: row.status,
  step: row.step,
  violations: row.violations,
})
const outputFromRow = (row: typeof scriptStepRunOutputs.$inferSelect): ScriptStepRunOutput => ({
  ...(row.appliedVersion ? { appliedVersion: row.appliedVersion } : {}),
  documentId: row.documentId,
  ...(row.episodeId ? { episodeId: row.episodeId } : {}),
  id: row.id,
  mode: row.mode,
  ...(row.proposalId ? { proposalId: row.proposalId } : {}),
  sectionId: row.sectionId,
  status: row.status,
  stepRunId: row.stepRunId,
})
const messageFromRow = (row: typeof scriptSessionMessages.$inferSelect): ScriptSessionMessage => ({
  accountId: row.accountId,
  ...(row.authoredByUserId ? { authoredByUserId: row.authoredByUserId } : {}),
  body: row.body,
  createdAt: toIso(row.createdAt),
  id: row.id,
  kind: row.kind,
  role: row.role,
  sequence: row.sequence,
  sessionId: row.sessionId,
  ...(row.stepRunId ? { stepRunId: row.stepRunId } : {}),
})
const eventFromRow = (row: typeof scriptRunEvents.$inferSelect): ScriptRunEvent => ({
  createdAt: toIso(row.createdAt),
  id: row.id,
  payload: row.payload,
  scriptId: row.scriptId,
  sequence: row.sequence,
  type: row.type,
})

export class DrizzleScreenwritingRuntimeRepository implements ScreenwritingRuntimeRepository {
  get validation() { return new DrizzleScreenwritingValidationRuntimeRepository(this.db, this.transactionScoped) }
  constructor(
    private readonly db: MinaDbClient,
    private readonly transactionScoped = false,
    private readonly eventBus?: ScriptEventBus,
  ) {}

  async ensureSession(input: Parameters<ScreenwritingRuntimeRepository['ensureSession']>[0]) {
    const timestamp = toDate(input.timestamp)
    const [inserted] = await this.db.insert(scriptSessions).values({
      accountId: input.accountId,
      createdAt: timestamp,
      id: input.id,
      scriptId: input.scriptId,
      stage: input.stage,
      updatedAt: timestamp,
    }).onConflictDoNothing().returning()
    if (inserted) return sessionFromRow(inserted)
    const [existing] = await this.db.select().from(scriptSessions).where(and(
      eq(scriptSessions.accountId, input.accountId),
      eq(scriptSessions.scriptId, input.scriptId),
      eq(scriptSessions.stage, input.stage),
    )).limit(1)
    if (!existing) throw new Error('Script session could not be ensured.')
    return sessionFromRow(existing)
  }

  async createStageRun(input: CreateScriptStageRunInput): Promise<ScriptStageRunRecord> {
    if (!this.transactionScoped) return this.db.transaction(tx => new DrizzleScreenwritingRuntimeRepository(tx as unknown as MinaDbClient, true).createStageRun(input))
    const timestamp = toDate(input.timestamp)
    const [script] = await this.db.select({ playbookId: scripts.playbookId }).from(scripts).where(and(
      eq(scripts.accountId, input.accountId), eq(scripts.id, input.scriptId), isNull(scripts.deletedAt),
    )).for('update')
    if (!script) throw new Error('SCRIPT_NOT_FOUND')
    if (script.playbookId && input.playbookId !== script.playbookId) {
      throw new Error('SCRIPT_METHOD_CHANGED_DURING_START')
    }
    if (input.playbookId && !script.playbookId) await this.db.update(scripts).set({ playbookId: input.playbookId, updatedAt: timestamp })
      .where(and(eq(scripts.accountId, input.accountId), eq(scripts.id, input.scriptId)))
    const pinned = input.playbookSnapshot ? await putPlaybookSnapshot(this.db, input.accountId, input.playbookSnapshot, timestamp) : null
    const [row] = await this.db.insert(scriptStageRuns).values({
      accountId: input.accountId,
      attempt: 0,
      createdAt: timestamp,
      cursorFrom: input.cursorFrom ?? null,
      cursorTo: input.cursorTo ?? null,
      id: input.id,
      playbookId: input.playbookId ?? null,
      playbookSnapshotId: pinned?.playbookSnapshotId ?? null,
      sharedPlaybookSnapshotId: pinned?.sharedPlaybookSnapshotId ?? null,
      playbookVersionTag: input.playbookVersionTag ?? null,
      scriptId: input.scriptId,
      sessionId: input.sessionId,
      stage: input.stage,
      startedAt: timestamp,
      status: input.status,
      step: 1,
      upstreamVersionTag: input.upstreamVersionTag ?? null,
      updatedAt: timestamp,
    }).returning()
    if (!row) throw new Error('Script stage run was not persisted.')
    return stageRunFromRow({ ...row, playbookSnapshot: input.playbookSnapshot ?? null })
  }

  async findStageRun(accountId: string, scriptId: string, stage: number) {
    const [row] = await this.db.select(stageReadColumns).from(scriptStageRuns).where(and(
      eq(scriptStageRuns.accountId, accountId), eq(scriptStageRuns.scriptId, scriptId), eq(scriptStageRuns.stage, stage),
    )).limit(1)
    return row ? stageRunFromRow(row) : undefined
  }

  async findStageRunStatus(accountId: string, scriptId: string, stage: number) {
    const [row] = await this.db.select(stageStatusColumns).from(scriptStageRuns).where(and(
      eq(scriptStageRuns.accountId, accountId), eq(scriptStageRuns.scriptId, scriptId), eq(scriptStageRuns.stage, stage),
    )).limit(1)
    return row ? stageRunFromRow(row) : undefined
  }

  async listStageRuns(accountId: string, scriptId: string) {
    const rows = await this.db.select(stageReadColumns).from(scriptStageRuns).where(and(
      eq(scriptStageRuns.accountId, accountId), eq(scriptStageRuns.scriptId, scriptId),
    )).orderBy(asc(scriptStageRuns.stage))
    return rows.map(stageRunFromRow)
  }

  async updateStageRun(input: UpdateScriptStageRunInput) {
    const [row] = await this.db.update(scriptStageRuns).set({
      stateRevision: sql`${scriptStageRuns.stateRevision} + 1`,
      ...(input.generationRoundId !== undefined ? { generationRoundId: input.generationRoundId } : {}),
      ...(input.pauseReason !== undefined ? { pauseReason: input.pauseReason } : {}),
      ...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
      ...(input.completedAt !== undefined ? { completedAt: input.completedAt ? toDate(input.completedAt) : null } : {}),
      ...(input.cursorFrom !== undefined ? { cursorFrom: input.cursorFrom } : {}),
      ...(input.cursorTo !== undefined ? { cursorTo: input.cursorTo } : {}),
      ...(input.pendingStepRunId !== undefined ? { pendingStepRunId: input.pendingStepRunId } : {}),
      ...(input.reopenedFromVersion !== undefined ? { reopenedFromVersion: input.reopenedFromVersion } : {}),
      ...(input.checkpointHeadId !== undefined ? { checkpointHeadId: input.checkpointHeadId } : {}),
      ...(input.status !== undefined ? { status: input.status } : {}),
      ...(input.step !== undefined ? { step: input.step } : {}),
      updatedAt: toDate(input.timestamp),
    }).where(and(
      eq(scriptStageRuns.accountId, input.accountId),
      eq(scriptStageRuns.scriptId, input.scriptId),
      eq(scriptStageRuns.stage, input.stage),
      ...(input.expectedStateRevision === undefined ? [] : [eq(scriptStageRuns.stateRevision, input.expectedStateRevision)]),
      ...(input.expectedPendingStepRunId === undefined ? [] : [eq(scriptStageRuns.pendingStepRunId, input.expectedPendingStepRunId)]),
      ...(input.expectedGenerationRoundId === undefined ? [] : [eq(scriptStageRuns.generationRoundId, input.expectedGenerationRoundId)]),
      ...(input.expectedExecutingStepRunId === undefined ? [] : [sql`exists (select 1 from ${scriptStepRuns} where ${scriptStepRuns.id} = ${input.expectedExecutingStepRunId} and ${scriptStepRuns.stageRunId} = ${scriptStageRuns.id} and ${scriptStepRuns.status} = 'running')`]),
    )).returning(input.includePlaybookSnapshot === false ? stageStatusColumns : stageReadColumns)
    if (!row && (input.expectedStateRevision !== undefined || input.expectedPendingStepRunId !== undefined || input.expectedGenerationRoundId !== undefined || input.expectedExecutingStepRunId !== undefined)) throw new Error('SCRIPT_STAGE_STATE_CONFLICT')
    return row ? stageRunFromRow(row) : undefined
  }

  async createOrFindStepRun(input: CreateScriptStepRunInput): Promise<ClaimScriptStepRunResult> {
    if (!this.transactionScoped) return this.db.transaction((tx) => new DrizzleScreenwritingRuntimeRepository(tx as unknown as MinaDbClient, true).createOrFindStepRun(input))
    const [stage] = await this.db.select(stageStatusColumns).from(scriptStageRuns).where(and(eq(scriptStageRuns.id, input.stageRunId), eq(scriptStageRuns.accountId, input.accountId))).for('update')
    if (!stage) throw new Error('SCRIPT_STAGE_RUN_LOST')
    const [running] = await this.db.select().from(scriptStepRuns).where(and(eq(scriptStepRuns.stageRunId, stage.id), eq(scriptStepRuns.status, 'running')))
    if (running) return { created: false, stepRun: stepRunFromRow(running) }
    const attempt = input.generationRoundId ? await this.validation.claimAttempt({ accountId: input.accountId, stageRunId: stage.id,
      roundId: input.generationRoundId, stepRunId: input.id, timestamp: input.timestamp }) : input.attempt
    const timestamp = toDate(input.timestamp)
    const [inserted] = await this.db.insert(scriptStepRuns).values({
      accountId: input.accountId,
      attempt,
      generationRoundId: input.generationRoundId ?? null,
      createdAt: timestamp,
      cursorFrom: input.cursorFrom,
      cursorTo: input.cursorTo,
      credentialSource: input.credentialSource ?? 'system',
      credentialVersionId: input.credentialVersionId ?? null,
      id: input.id,
      modelTier: input.modelTier,
      promptSource: input.promptSource ?? 'system',
      moduleFingerprints: input.moduleFingerprints,
      moduleKeys: input.moduleKeys,
      stage: input.stage,
      stageInstructionHash: input.stageInstructionHash,
      stageRunId: input.stageRunId,
      startedAt: timestamp,
      status: 'running',
      step: input.step,
      updatedAt: timestamp,
      violations: [],
    }).onConflictDoNothing().returning()
    if (inserted) return { created: true, stepRun: stepRunFromRow(inserted) }
    const [existing] = await this.db.select().from(scriptStepRuns).where(and(
      eq(scriptStepRuns.stageRunId, input.stageRunId),
      eq(scriptStepRuns.stage, input.stage),
      eq(scriptStepRuns.step, input.step),
      eq(scriptStepRuns.cursorFrom, input.cursorFrom),
      eq(scriptStepRuns.cursorTo, input.cursorTo),
      eq(scriptStepRuns.attempt, input.attempt),
      eq(scriptStepRuns.status, 'running'),
    )).limit(1)
    if (!existing) throw new Error('Script step run could not be ensured.')
    return { created: false, stepRun: stepRunFromRow(existing) }
  }

  async prepareStepRun(input: Parameters<ScreenwritingRuntimeRepository['prepareStepRun']>[0]): Promise<void> {
    if (!this.transactionScoped) return this.db.transaction((tx) => new DrizzleScreenwritingRuntimeRepository(tx as unknown as MinaDbClient, true).prepareStepRun(input))
    const [stage] = await this.db.select(stageStatusColumns).from(scriptStageRuns).where(and(eq(scriptStageRuns.id, input.stageRunId), eq(scriptStageRuns.accountId, input.accountId))).for('update')
    const [round] = await this.db.select().from(scriptGenerationRounds).where(and(eq(scriptGenerationRounds.id, input.roundId), eq(scriptGenerationRounds.accountId, input.accountId)))
    const [owner] = await this.db.select().from(scriptStepRuns).where(and(eq(scriptStepRuns.id, input.stepRunId), eq(scriptStepRuns.accountId, input.accountId))).for('update')
    if (!stage || stage.generationRoundId !== input.roundId || !round || round.record.lastStepRunId !== input.stepRunId
      || stage.validationConfigId !== round.configId || round.record.status !== 'active' || !['running'].includes(stage.status)
      || owner?.status !== 'running' || owner.stageRunId !== stage.id) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
    if (round.record.routing && checkHash(round.record.routing) !== checkHash(input.routing)) throw new Error('SCRIPT_ROUTING_ALREADY_FROZEN')
    if (!round.record.routing && input.routing.stepRunId !== input.stepRunId) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
    const record = ScriptGenerationRoundRecordSchema.parse({ ...round.record, routing: input.routing, updatedAt: input.timestamp })
    await this.db.update(scriptGenerationRounds).set({ record }).where(eq(scriptGenerationRounds.id, round.id))
    await this.db.update(scriptStepRuns).set({ moduleKeys: input.moduleKeys, moduleFingerprints: input.moduleFingerprints,
      modelTier: input.modelTier, moduleNames: input.moduleNames ?? {}, routing: input.stepRouting ?? null,
      updatedAt: toDate(input.timestamp) }).where(eq(scriptStepRuns.id, owner.id))
  }

  async findStepRouting(input: { accountId: string; stageRunId: string; step: number; fingerprint: string }) {
    // Bounded by the stage run's history index; only runs whose router answered are reused.
    const [row] = await this.db.select({ routing: scriptStepRuns.routing }).from(scriptStepRuns).where(and(
      eq(scriptStepRuns.accountId, input.accountId), eq(scriptStepRuns.stageRunId, input.stageRunId), eq(scriptStepRuns.step, input.step),
      sql`${scriptStepRuns.routing}->>'fingerprint' = ${input.fingerprint}`,
      sql`${scriptStepRuns.routing}->>'status' in ('completed', 'reused')`,
    )).orderBy(desc(scriptStepRuns.createdAt)).limit(1)
    return row?.routing ? { status: row.routing.status, decisions: row.routing.decisions } : undefined
  }

  async listStepNotes(input: { accountId: string; sessionId: string; step: number; limit: number }) {
    const rows = await this.db.select().from(scriptSessionMessages).where(and(
      eq(scriptSessionMessages.accountId, input.accountId), eq(scriptSessionMessages.sessionId, input.sessionId),
      eq(scriptSessionMessages.kind, 'user_note'),
      sql`(${scriptSessionMessages.body}->'inputScope'->>'step')::int = ${input.step}`,
    )).orderBy(desc(scriptSessionMessages.sequence)).limit(input.limit)
    return rows.map(messageFromRow)
  }

  async repinPlaybook(input: { accountId: string; scriptId: string; stage: number; expectedStateRevision: number; playbookSnapshot: ScriptPlaybookSnapshot; playbookVersionTag: string; timestamp: string }) {
    return this.db.transaction(async (tx) => {
      const timestamp = toDate(input.timestamp)
      const pinned = await putPlaybookSnapshot(tx as unknown as MinaDbClient, input.accountId, input.playbookSnapshot, timestamp)
      const [updated] = await tx.update(scriptStageRuns).set({ playbookSnapshot: null, playbookSnapshotId: pinned.playbookSnapshotId,
        sharedPlaybookSnapshotId: pinned.sharedPlaybookSnapshotId, playbookVersionTag: input.playbookVersionTag,
        stateRevision: sql`${scriptStageRuns.stateRevision} + 1`, updatedAt: timestamp }).where(and(
        eq(scriptStageRuns.accountId, input.accountId), eq(scriptStageRuns.scriptId, input.scriptId), eq(scriptStageRuns.stage, input.stage),
        eq(scriptStageRuns.stateRevision, input.expectedStateRevision),
      )).returning({ stateRevision: scriptStageRuns.stateRevision })
      if (!updated) throw new Error('SCRIPT_STAGE_STATE_CONFLICT')
      return updated.stateRevision
    })
  }

  async clearStaleAutoContinue(input: { staleBefore: string; timestamp: string }) {
    const rows = await this.db.update(scriptStageRuns).set({ autoContinue: false, updatedAt: toDate(input.timestamp) }).where(and(
      eq(scriptStageRuns.autoContinue, true), lt(scriptStageRuns.updatedAt, toDate(input.staleBefore)),
      sql`not exists (select 1 from ${scriptStepRuns} where ${scriptStepRuns.stageRunId} = ${scriptStageRuns.id} and ${scriptStepRuns.status} = 'running')`,
    )).returning({ id: scriptStageRuns.id })
    return rows.length
  }

  async writeAutoWrite(input: Parameters<ScreenwritingRuntimeRepository['writeAutoWrite']>[0]) {
    const rows = await this.db.update(scriptStageRuns).set({ autoWrite: input.value, updatedAt: toDate(input.timestamp) }).where(and(
      eq(scriptStageRuns.accountId, input.accountId), eq(scriptStageRuns.scriptId, input.scriptId), eq(scriptStageRuns.stage, input.stage),
      ...(input.owner ? [sql`${scriptStageRuns.autoWrite}->>'owner' = ${input.owner}`] : []),
    )).returning({ id: scriptStageRuns.id })
    return rows.length > 0
  }

  async claimAutoWrite(input: Parameters<ScreenwritingRuntimeRepository['claimAutoWrite']>[0]) {
    const [row] = await this.db.update(scriptStageRuns).set({
      autoWrite: sql`${scriptStageRuns.autoWrite} || jsonb_build_object('owner', ${input.owner}::text, 'heartbeatAt', ${input.timestamp}::text)`,
      updatedAt: toDate(input.timestamp),
    }).where(and(
      eq(scriptStageRuns.accountId, input.accountId), eq(scriptStageRuns.scriptId, input.scriptId), eq(scriptStageRuns.stage, input.stage),
      sql`${scriptStageRuns.autoWrite}->>'status' = 'running'`,
      sql`(${scriptStageRuns.autoWrite}->>'owner' is null or ${scriptStageRuns.autoWrite}->>'owner' = ${input.owner}
        or coalesce(${scriptStageRuns.autoWrite}->>'heartbeatAt', '') < ${input.staleBefore}::text)`,
    )).returning({ autoWrite: scriptStageRuns.autoWrite })
    return row?.autoWrite ?? undefined
  }

  async listStaleAutoWrites(input: Parameters<ScreenwritingRuntimeRepository['listStaleAutoWrites']>[0]) {
    return this.db.select({ accountId: scriptStageRuns.accountId, scriptId: scriptStageRuns.scriptId, stage: scriptStageRuns.stage })
      .from(scriptStageRuns).where(and(
        sql`${scriptStageRuns.autoWrite}->>'status' = 'running'`,
        sql`coalesce(${scriptStageRuns.autoWrite}->>'heartbeatAt', '') < ${input.staleBefore}::text`,
      )).limit(input.limit)
  }

  async setAutoContinue(input: { accountId: string; scriptId: string; stage: number; value: boolean; timestamp: string }) {
    const [row] = await this.db.update(scriptStageRuns).set({ autoContinue: input.value, updatedAt: toDate(input.timestamp) }).where(and(
      eq(scriptStageRuns.accountId, input.accountId), eq(scriptStageRuns.scriptId, input.scriptId), eq(scriptStageRuns.stage, input.stage),
    )).returning(stageStatusColumns)
    return row ? stageRunFromRow(row) : undefined
  }

  async failStepRun(input: Parameters<ScreenwritingRuntimeRepository['failStepRun']>[0]): Promise<boolean> {
    if (!this.transactionScoped) return this.db.transaction((tx) => new DrizzleScreenwritingRuntimeRepository(tx as unknown as MinaDbClient, true).failStepRun(input))
    const [stage] = await this.db.select(stageStatusColumns).from(scriptStageRuns).where(and(eq(scriptStageRuns.id, input.stageRunId), eq(scriptStageRuns.accountId, input.accountId))).for('update')
    const [round] = await this.db.select().from(scriptGenerationRounds).where(and(eq(scriptGenerationRounds.id, input.roundId), eq(scriptGenerationRounds.accountId, input.accountId)))
    if (!stage || stage.generationRoundId !== input.roundId || !round || round.record.lastStepRunId !== input.stepRunId) return false
    const [owner] = await this.db.update(scriptStepRuns).set({ status: 'failed', errorCode: input.errorCode,
      errorMessage: input.errorMessage, latencyMs: input.latencyMs, finishedAt: toDate(input.timestamp), updatedAt: toDate(input.timestamp) })
      .where(and(eq(scriptStepRuns.id, input.stepRunId), eq(scriptStepRuns.stageRunId, stage.id), eq(scriptStepRuns.status, 'running'))).returning({ id: scriptStepRuns.id })
    if (!owner) return false
    if (input.errorCode === 'SCRIPT_STEP_CANCELLED') await new DrizzleGenerationTargetStore(this.db).cancelRunning(input.accountId, input.roundId, input.timestamp)
    await this.db.update(scriptGenerationRounds).set({ record: { ...round.record, status: 'paused', updatedAt: input.timestamp,
    } }).where(eq(scriptGenerationRounds.id, round.id))
    await this.db.update(scriptStageRuns).set({ status: 'awaiting_checkpoint', pauseReason: 'runtime_error', pendingStepRunId: null,
      stateRevision: sql`${scriptStageRuns.stateRevision} + 1`, updatedAt: toDate(input.timestamp) }).where(eq(scriptStageRuns.id, stage.id))
    return true
  }

  async restoreFailedRevision(input: Parameters<ScreenwritingRuntimeRepository['restoreFailedRevision']>[0]): Promise<boolean> {
    if (!this.transactionScoped) return this.db.transaction((tx) => new DrizzleScreenwritingRuntimeRepository(tx as unknown as MinaDbClient, true).restoreFailedRevision(input))
    const [stage] = await this.db.select(stageStatusColumns).from(scriptStageRuns).where(and(eq(scriptStageRuns.accountId, input.accountId), eq(scriptStageRuns.scriptId, input.scriptId), eq(scriptStageRuns.stage, input.stage))).for('update')
    if (!stage) return false
    const [running] = await this.db.select({ id: scriptStepRuns.id }).from(scriptStepRuns).where(and(eq(scriptStepRuns.stageRunId, stage.id), eq(scriptStepRuns.status, 'running')))
    if (running) return false
    const [base] = await this.db.select().from(scriptStepRuns).where(and(eq(scriptStepRuns.id, input.baseStepRunId), eq(scriptStepRuns.stageRunId, stage.id), eq(scriptStepRuns.accountId, input.accountId)))
    if (!base || !['succeeded', 'failed'].includes(base.status) || base.step !== stage.step || base.cursorFrom !== (stage.cursorFrom ?? 0) || base.cursorTo !== (stage.cursorTo ?? 0)) return false
    const [round] = stage.generationRoundId ? await this.db.select().from(scriptGenerationRounds).where(and(eq(scriptGenerationRounds.id, stage.generationRoundId), eq(scriptGenerationRounds.accountId, input.accountId))) : []
    if (input.owner) {
      if (round?.record.candidate && round.record.lastGeneration) return false
      const [owner] = await this.db.select().from(scriptStepRuns).where(and(eq(scriptStepRuns.id, input.owner.stepRunId), eq(scriptStepRuns.stageRunId, stage.id)))
      if (stage.generationRoundId !== input.owner.roundId || round?.record.lastStepRunId !== input.owner.stepRunId || owner?.status !== 'failed'
        || round.record.status !== 'paused' || stage.validationConfigId !== round.configId || stage.status !== 'awaiting_checkpoint'
        || stage.pauseReason !== 'runtime_error' || stage.pendingStepRunId !== null) return false
    } else {
      // Credential/preflight failures before claiming an attempt may restore the
      // base only while no other request has acquired generation ownership.
      if (stage.status !== 'running' || stage.pendingStepRunId !== base.id || (stage.stateRevision !== input.expectedStartRevision && stage.stateRevision !== input.expectedStartRevision + 1)
        || (round && (round.record.lastStepRunId !== null || round.record.status !== 'active'))) return false
      if (round) await this.db.update(scriptGenerationRounds).set({ record: { ...round.record, status: 'paused', updatedAt: input.timestamp } }).where(eq(scriptGenerationRounds.id, round.id))
    }
    await this.db.update(scriptStageRuns).set({ status: 'awaiting_checkpoint', pendingStepRunId: base.id, pauseReason: 'runtime_error',
      stateRevision: sql`${scriptStageRuns.stateRevision} + 1`, updatedAt: toDate(input.timestamp) }).where(eq(scriptStageRuns.id, stage.id))
    return true
  }

  async heartbeatStepRun(input: Parameters<ScreenwritingRuntimeRepository['heartbeatStepRun']>[0]): Promise<boolean> {
    if (!this.transactionScoped) return this.db.transaction((tx) => new DrizzleScreenwritingRuntimeRepository(tx as unknown as MinaDbClient, true).heartbeatStepRun(input))
    const [stage] = await this.db.select(stageStatusColumns).from(scriptStageRuns).where(and(eq(scriptStageRuns.id, input.stageRunId), eq(scriptStageRuns.accountId, input.accountId))).for('update')
    if (!stage || stage.generationRoundId !== input.roundId) return false
    const [round] = await this.db.select().from(scriptGenerationRounds).where(eq(scriptGenerationRounds.id, input.roundId))
    if (!round || round.record.lastStepRunId !== input.stepRunId) return false
    const [owner] = await this.db.update(scriptStepRuns).set({ updatedAt: toDate(input.timestamp) })
      .where(and(eq(scriptStepRuns.id, input.stepRunId), eq(scriptStepRuns.stageRunId, stage.id), eq(scriptStepRuns.status, 'running'),
        gte(scriptStepRuns.updatedAt, new Date(toDate(input.timestamp).getTime() - SCRIPT_STEP_LEASE_MS)))).returning({ id: scriptStepRuns.id })
    return Boolean(owner)
  }

  async reconcileInterruptedStepRuns(input: Parameters<ScreenwritingRuntimeRepository['reconcileInterruptedStepRuns']>[0]) {
    const staleBefore = toDate(input.staleBefore)
    const timestamp = toDate(input.timestamp)
    return this.db.transaction(async (tx) => {
      const rows = await tx.select({ stageRun: scriptStageRuns, stepRun: scriptStepRuns }).from(scriptStepRuns)
        .innerJoin(scriptStageRuns, eq(scriptStageRuns.id, scriptStepRuns.stageRunId))
        .innerJoin(scripts, eq(scripts.id, scriptStageRuns.scriptId))
        .where(and(
          eq(scriptStepRuns.status, 'running'),
          lt(scriptStepRuns.updatedAt, staleBefore),
          isNull(scripts.deletedAt),
        )).orderBy(asc(scriptStepRuns.stageRunId), asc(scriptStepRuns.id))
      const reconciled: Array<{
        accountId: string
        scriptId: string
        sessionId?: string
        stage: number
        step: number
        stepRunId: string
      }> = []
      for (const { stageRun, stepRun } of rows) {
        const [currentStage] = await tx.select(stageStatusColumns).from(scriptStageRuns).where(eq(scriptStageRuns.id, stageRun.id)).for('update')
        const [updated] = await tx.update(scriptStepRuns).set({
          errorCode: 'SCRIPT_STEP_INTERRUPTED',
          errorMessage: 'The worker stopped before this step completed.',
          finishedAt: timestamp,
          status: 'failed',
          updatedAt: timestamp,
        }).where(and(eq(scriptStepRuns.id, stepRun.id), eq(scriptStepRuns.status, 'running'), lt(scriptStepRuns.updatedAt, staleBefore))).returning({ id: scriptStepRuns.id })
        if (!updated) continue
        // A stale scan may observe an old worker after another operation has
        // moved the stage. Retire that row without touching the new execution.
        if (stepRun.generationRoundId && currentStage?.generationRoundId !== stepRun.generationRoundId) continue
        await tx.update(scriptStageRuns).set({
          pendingStepRunId: null,
          status: stepRun.generationRoundId ? 'awaiting_checkpoint' : 'running',
          ...(stepRun.generationRoundId ? { pauseReason: 'runtime_error' as const, stateRevision: sql`${scriptStageRuns.stateRevision} + 1` } : {}),
          updatedAt: timestamp,
        }).where(eq(scriptStageRuns.id, stageRun.id))
        if (stepRun.generationRoundId) {
          const [round] = await tx.select().from(scriptGenerationRounds).where(eq(scriptGenerationRounds.id, stepRun.generationRoundId))
          if (round) await tx.update(scriptGenerationRounds).set({ record: { ...round.record, status: 'paused', updatedAt: input.timestamp } }).where(eq(scriptGenerationRounds.id, round.id))
        }
        reconciled.push({
          accountId: stageRun.accountId,
          scriptId: stageRun.scriptId,
          ...(stageRun.sessionId ? { sessionId: stageRun.sessionId } : {}),
          stage: stageRun.stage,
          step: stepRun.step,
          stepRunId: stepRun.id,
        })
      }
      return reconciled
    })
  }

  async updateStepRun(input: Parameters<ScreenwritingRuntimeRepository['updateStepRun']>[0]): Promise<ScriptStepRun | undefined> {
    if (input.status === 'succeeded' && !this.transactionScoped) return this.db.transaction(tx =>
      new DrizzleScreenwritingRuntimeRepository(tx as unknown as MinaDbClient, true).updateStepRun(input))
    let stageForJob: typeof scriptStageRuns.$inferSelect | undefined
    if (input.status === 'succeeded') {
      const [step] = await this.db.select({ stageRunId: scriptStepRuns.stageRunId }).from(scriptStepRuns)
        .where(and(eq(scriptStepRuns.id, input.stepRunId), eq(scriptStepRuns.accountId, input.accountId)))
      if (!step) return undefined
      // Preserve the stage -> step lock order before the outbox FK takes its
      // stage key-share lock; concurrent rollback must not deadlock completion.
      const [stage] = await this.db.select(stageReadColumns).from(scriptStageRuns)
        .where(and(eq(scriptStageRuns.id, step.stageRunId), eq(scriptStageRuns.accountId, input.accountId))).for('key share')
      stageForJob = stage
      if (!stageForJob) throw new Error('SCRIPT_STAGE_RUN_LOST')
    }
    const [row] = await this.db.update(scriptStepRuns).set({
      ...(input.cachedTokens !== undefined ? { cachedTokens: input.cachedTokens } : {}),
      ...(input.completionTokens !== undefined ? { completionTokens: input.completionTokens } : {}),
      ...(input.errorCode !== undefined ? { errorCode: input.errorCode } : {}),
      ...(input.errorMessage !== undefined ? { errorMessage: input.errorMessage } : {}),
      finishedAt: toDate(input.finishedAt),
      ...(input.latencyMs !== undefined ? { latencyMs: input.latencyMs } : {}),
      ...(input.modelId !== undefined ? { modelId: input.modelId } : {}),
      ...(input.promptTokens !== undefined ? { promptTokens: input.promptTokens } : {}),
      status: input.status,
      ...(input.violations !== undefined ? { violations: input.violations } : {}),
      updatedAt: toDate(input.finishedAt),
    }).where(and(eq(scriptStepRuns.id, input.stepRunId), eq(scriptStepRuns.accountId, input.accountId),
      ...(['succeeded', 'failed'].includes(input.status) ? [eq(scriptStepRuns.status, 'running')] : []))).returning()
    if (row && input.status === 'succeeded') {
      const stage = stageForJob!
      const definition = stage.playbookSnapshot?.stages.find(item => item.stage === row.stage)
      const finalStep = definition?.steps.at(-1)?.no
      await new CastSyncJobStore(this.db).enqueue({ stepRunId: row.id, stageRunId: row.stageRunId,
        accountId: row.accountId, scriptId: stage.scriptId,
        reason: finalStep === undefined ? 'recovery' : row.step === finalStep ? 'stage_result' : 'intermediate' }, toDate(input.finishedAt))
    }
    return row ? stepRunFromRow(row) : undefined
  }

  async listStepRuns(input: Parameters<ScreenwritingRuntimeRepository['listStepRuns']>[0]) {
    const cursor = input.cursor ? decodeStepCursor(input.cursor) : undefined
    const rows = await this.db.select({ step: scriptStepRuns }).from(scriptStepRuns)
      .innerJoin(scriptStageRuns, eq(scriptStageRuns.id, scriptStepRuns.stageRunId)).where(and(
        eq(scriptStageRuns.accountId, input.accountId),
        eq(scriptStageRuns.scriptId, input.scriptId),
        input.stage ? eq(scriptStepRuns.stage, input.stage) : undefined,
        cursor ? or(
          lt(scriptStepRuns.createdAt, cursor[0]),
          and(eq(scriptStepRuns.createdAt, cursor[0]), lt(scriptStepRuns.id, cursor[1])),
        ) : undefined,
      )).orderBy(desc(scriptStepRuns.createdAt), desc(scriptStepRuns.id)).limit(input.limit + 1)
    const hasMore = rows.length > input.limit
    const items = rows.slice(0, input.limit).map((row) => stepRunFromRow(row.step))
    const last = rows.slice(0, input.limit).at(-1)?.step
    return { items, ...(hasMore && last ? { nextCursor: encodeStepCursor(last.createdAt, last.id) } : {}) }
  }

  async findStepRun(accountId: string, scriptId: string, stepRunId: string) {
    const [row] = await this.db.select({ step: scriptStepRuns }).from(scriptStepRuns)
      .innerJoin(scriptStageRuns, eq(scriptStageRuns.id, scriptStepRuns.stageRunId)).where(and(
        eq(scriptStepRuns.id, stepRunId),
        eq(scriptStageRuns.accountId, accountId),
        eq(scriptStageRuns.scriptId, scriptId),
      )).limit(1)
    return row ? stepRunFromRow(row.step) : undefined
  }

  async listStepMessages(accountId: string, scriptId: string, stepRunId: string) {
    const step = await this.findStepRun(accountId, scriptId, stepRunId)
    if (!step) return []
    const [stage] = await this.db.select({ sessionId: scriptStageRuns.sessionId }).from(scriptStageRuns)
      .where(and(eq(scriptStageRuns.id, step.stageRunId), eq(scriptStageRuns.accountId, accountId)))
    if (!stage?.sessionId) return []
    const [round] = step.generationRoundId ? await this.db.select({ requestId: scriptGenerationRounds.requestId }).from(scriptGenerationRounds)
      .where(and(eq(scriptGenerationRounds.id, step.generationRoundId), eq(scriptGenerationRounds.accountId, accountId), eq(scriptGenerationRounds.stageRunId, step.stageRunId))) : []
    // Author messages precede the step claim, so their durable link is the generation request ID.
    // Never infer a historical request from the nearest message or the current round.
    const rows = await this.db.select().from(scriptSessionMessages).where(and(
      eq(scriptSessionMessages.accountId, accountId), eq(scriptSessionMessages.sessionId, stage.sessionId),
      or(eq(scriptSessionMessages.stepRunId, stepRunId), round ? and(eq(scriptSessionMessages.role, 'user'),
        sql`${scriptSessionMessages.body}->'inputScope'->>'requestId' = ${round.requestId}`) : undefined),
    )).orderBy(asc(scriptSessionMessages.sequence))
    return rows.map(messageFromRow)
  }

  async recordStepOutputs(input: Parameters<ScreenwritingRuntimeRepository['recordStepOutputs']>[0]) {
    if (input.outputs.length === 0) return []
    const timestamp = toDate(input.timestamp)
    const rows = await this.db.insert(scriptStepRunOutputs).values(input.outputs.map((output) => ({
      accountId: input.accountId,
      createdAt: timestamp,
      documentId: output.documentId,
      episodeId: output.episodeId ?? null,
      id: output.id,
      mode: output.mode,
      proposalId: output.proposalId ?? null,
      sectionId: output.sectionId,
      status: 'pending' as const,
      stepRunId: input.stepRunId,
      updatedAt: timestamp,
    }))).returning()
    return rows.map(outputFromRow)
  }

  async supersedeStepRuns(input: Parameters<ScreenwritingRuntimeRepository['supersedeStepRuns']>[0]) {
    const rows = await this.db.update(scriptStepRuns).set({
      status: 'superseded', updatedAt: toDate(input.timestamp),
    }).where(and(
      eq(scriptStepRuns.accountId, input.accountId),
      eq(scriptStepRuns.stageRunId, input.stageRunId),
      inArray(scriptStepRuns.status, ['succeeded', 'failed']),
      or(
        gt(scriptStepRuns.cursorFrom, input.cursorFrom),
        and(eq(scriptStepRuns.cursorFrom, input.cursorFrom), gte(scriptStepRuns.step, input.step)),
      ),
    )).returning({ id: scriptStepRuns.id })
    return rows.length
  }

  async listStepOutputs(accountId: string, stepRunId: string) {
    const rows = await this.db.select({ output: scriptStepRunOutputs }).from(scriptStepRunOutputs)
      .innerJoin(scriptStepRuns, eq(scriptStepRuns.id, scriptStepRunOutputs.stepRunId)).where(and(
        eq(scriptStepRunOutputs.stepRunId, stepRunId), eq(scriptStepRuns.accountId, accountId),
      )).orderBy(asc(scriptStepRunOutputs.createdAt), asc(scriptStepRunOutputs.id))
    return rows.map((row) => outputFromRow(row.output))
  }

  async updateStepOutputs(input: Parameters<ScreenwritingRuntimeRepository['updateStepOutputs']>[0]) {
    const owned = await this.db.select({ id: scriptStepRuns.id }).from(scriptStepRuns).where(and(
      eq(scriptStepRuns.id, input.stepRunId), eq(scriptStepRuns.accountId, input.accountId),
    )).limit(1)
    if (!owned[0]) return []
    const timestamp = toDate(input.timestamp)
    if (!input.appliedVersions) {
      const rows = await this.db.update(scriptStepRunOutputs).set({
        status: input.status, updatedAt: timestamp,
      }).where(eq(scriptStepRunOutputs.stepRunId, input.stepRunId)).returning()
      return rows.map(outputFromRow)
    }
    const update = async (tx: MinaDbClient) => {
      const rows: ScriptStepRunOutput[] = []
      const current = await tx.select().from(scriptStepRunOutputs).where(eq(scriptStepRunOutputs.stepRunId, input.stepRunId))
      for (const output of current) {
        const [updated] = await tx.update(scriptStepRunOutputs).set({
          appliedVersion: input.appliedVersions?.[output.documentId] ?? null,
          status: input.status,
          updatedAt: timestamp,
        }).where(eq(scriptStepRunOutputs.id, output.id)).returning()
        if (updated) rows.push(outputFromRow(updated))
      }
      return rows
    }
    return this.transactionScoped
      ? update(this.db)
      : this.db.transaction((tx) => update(tx as unknown as MinaDbClient))
  }

  async appendMessage(input: Parameters<ScreenwritingRuntimeRepository['appendMessage']>[0]) {
    return this.db.transaction(async (tx) => {
      const timestamp = toDate(input.timestamp)
      await lockAccountForScriptWrite(tx as unknown as MinaDbClient, input.accountId)
      const [session] = await tx.update(scriptSessions).set({ updatedAt: timestamp }).where(and(
        eq(scriptSessions.id, input.sessionId), eq(scriptSessions.accountId, input.accountId),
      )).returning()
      if (!session) throw new Error('Script session not found.')
      const [latest] = await tx.select({ value: max(scriptSessionMessages.sequence) }).from(scriptSessionMessages)
        .where(eq(scriptSessionMessages.sessionId, input.sessionId))
      const [row] = await tx.insert(scriptSessionMessages).values({
        accountId: input.accountId,
        authoredByUserId: input.authoredByUserId ?? null,
        body: storedScriptMessageBody(input.body),
        createdAt: timestamp,
        id: input.id,
        kind: input.kind,
        role: input.role,
        sequence: (latest?.value ?? 0) + 1,
        sessionId: input.sessionId,
        stepRunId: input.stepRunId ?? null,
        updatedAt: timestamp,
      }).returning()
      if (!row) throw new Error('Script message was not persisted.')
      return messageFromRow(row)
    })
  }

  async findMessage(accountId: string, scriptId: string, messageId: string) {
    const [row] = await this.db.select({ message: scriptSessionMessages }).from(scriptSessionMessages)
      .innerJoin(scriptSessions, and(eq(scriptSessions.id, scriptSessionMessages.sessionId), eq(scriptSessions.accountId, scriptSessionMessages.accountId)))
      .where(and(eq(scriptSessionMessages.id, messageId), eq(scriptSessionMessages.accountId, accountId), eq(scriptSessions.scriptId, scriptId))).limit(1)
    return row ? messageFromRow(row.message) : undefined
  }

  async listMessages(input: Parameters<ScreenwritingRuntimeRepository['listMessages']>[0]) {
    const cursor = input.cursor ? Number(input.cursor) : undefined
    const rows = await this.db.select().from(scriptSessionMessages).where(and(
      eq(scriptSessionMessages.accountId, input.accountId),
      eq(scriptSessionMessages.sessionId, input.sessionId),
      cursor ? lt(scriptSessionMessages.sequence, cursor) : undefined,
    )).orderBy(desc(scriptSessionMessages.sequence)).limit(input.limit + 1)
    const hasMore = rows.length > input.limit
    const items = rows.slice(0, input.limit).map(messageFromRow)
    const last = items.at(-1)
    return { items, ...(hasMore && last ? { nextCursor: String(last.sequence) } : {}) }
  }

  async appendEvent(input: Parameters<ScreenwritingRuntimeRepository['appendEvent']>[0]) {
    if (input.type === 'stream.reset' || input.type === 'stream.progress') throw new Error('Stream control packets are not durable events.')
    const item = await this.db.transaction(async (tx) => {
      const timestamp = toDate(input.timestamp)
      await lockAccountForScriptWrite(tx as unknown as MinaDbClient, input.accountId)
      const [owned] = await tx.select({ id: scripts.id }).from(scripts).where(and(
        eq(scripts.id, input.scriptId), eq(scripts.accountId, input.accountId), isNull(scripts.deletedAt),
      )).for('share')
      if (!owned) throw new Error('Script not found.')
      const allocate = () => tx.update(scriptEventStreams).set({ lastSequence: sql`${scriptEventStreams.lastSequence} + 1` })
        .where(and(eq(scriptEventStreams.scriptId, input.scriptId), eq(scriptEventStreams.accountId, input.accountId)))
        .returning({ sequence: scriptEventStreams.lastSequence })
      let [cursor] = await allocate()
      if (!cursor) {
        // Concurrent initializers converge on one stream row. Only the winner
        // seeds it from retained legacy events; conflicts never reset a cursor.
        const [latest] = await tx.select({ value: max(scriptRunEvents.sequence) }).from(scriptRunEvents)
          .where(eq(scriptRunEvents.scriptId, input.scriptId))
        await tx.insert(scriptEventStreams).values({ scriptId: input.scriptId, accountId: input.accountId,
          lastSequence: latest?.value ?? 0, replayFloor: 0, epoch: crypto.randomUUID() }).onConflictDoNothing()
        cursor = (await allocate())[0]
      }
      if (!cursor) throw new Error('Script event cursor was not allocated.')
      const [row] = await tx.insert(scriptRunEvents).values({
        accountId: input.accountId, createdAt: timestamp, id: input.id, payload: input.payload,
        scriptId: input.scriptId, sequence: cursor.sequence, type: input.type, updatedAt: timestamp,
      }).returning()
      if (!row) throw new Error('Script event was not persisted.')
      return eventFromRow(row)
    })
    this.eventBus?.publish(item)
    return item
  }

  async probeEvents(accountId: string, scriptId: string) {
    const [row] = await this.db.select({ lastSequence: scriptEventStreams.lastSequence, replayFloor: scriptEventStreams.replayFloor,
      epoch: scriptEventStreams.epoch,
      // Served by script_model_progress_list_idx; bodies are never read here.
      progressAt: sql<string | null>`(select max(progress.updated_at)::text from script_model_progress progress
        where progress.account_id = ${scripts.accountId} and progress.script_id = ${scripts.id})`,
    }).from(scripts).leftJoin(scriptEventStreams, and(eq(scriptEventStreams.scriptId, scripts.id), eq(scriptEventStreams.accountId, scripts.accountId)))
      .where(and(eq(scripts.id, scriptId), eq(scripts.accountId, accountId), isNull(scripts.deletedAt))).limit(1)
    if (!row) return undefined
    return { ...(row.epoch !== null && row.lastSequence !== null && row.replayFloor !== null
      ? { stream: { lastSequence: row.lastSequence, replayFloor: row.replayFloor, epoch: row.epoch } } : {}),
    ...(row.progressAt ? { progressAt: row.progressAt } : {}) }
  }

  async listEvents(accountId: string, scriptId: string, sinceSequence: number, limit = 100, streamEpoch?: string, replayFloor?: number): Promise<ScriptRunEvent[]> {
    // Cursor, retained history and a pruning transaction must be observed from
    // the same snapshot. Otherwise a deletion racing the read can conceal a gap.
    return this.db.transaction(async tx => {
      const [owned] = await tx.select({ id: scripts.id }).from(scripts).where(and(
        eq(scripts.id, scriptId), eq(scripts.accountId, accountId), isNull(scripts.deletedAt)))
      if (!owned) return []
      const [cursor] = await tx.select().from(scriptEventStreams).where(and(
        eq(scriptEventStreams.scriptId, scriptId), eq(scriptEventStreams.accountId, accountId)))
      const size = Math.max(1, Math.min(201, limit))
      if (cursor && (sinceSequence < cursor.replayFloor || sinceSequence > cursor.lastSequence
        || streamEpoch !== undefined && streamEpoch !== cursor.epoch
        || replayFloor !== undefined && replayFloor !== cursor.replayFloor)) {
        const process = sql`${scriptRunEvents.type} = 'step.delta' and coalesce(${scriptRunEvents.payload}->>'phase','') = 'model_progress'`
        const scope = and(eq(scriptRunEvents.accountId, accountId), eq(scriptRunEvents.scriptId, scriptId))
        const recent = await tx.select().from(scriptRunEvents).where(and(scope, sql`not (${process})`))
          .orderBy(desc(scriptRunEvents.sequence)).limit(300)
        // Bound logical observations, not raw heartbeat rows. A single noisy
        // call must not evict the author's earlier lifecycle/context events.
        const stepKey = sql`${scriptRunEvents.payload}->>'stepRunId'`
        const callKey = sql`coalesce(${scriptRunEvents.payload}->>'modelCallId', ${scriptRunEvents.id})`
        const latest = tx.selectDistinctOn([stepKey, callKey]).from(scriptRunEvents).where(and(scope, process))
          .orderBy(stepKey, callKey, desc(scriptRunEvents.sequence)).as('latest_progress')
        const progress = await tx.select().from(latest).orderBy(desc(latest.sequence)).limit(300)
        const snapshot = [...recent, ...progress].sort((a, b) => a.sequence - b.sequence).slice(-300)
        return [{ id: `script_reset_${cursor.epoch}_${cursor.lastSequence}_${cursor.replayFloor}`,
          scriptId, sequence: cursor.lastSequence, type: 'stream.reset' as const, createdAt: new Date().toISOString(),
          payload: { streamEpoch: cursor.epoch, replayFloor: cursor.replayFloor,
            events: snapshot.map(eventFromRow) } }]
      }
      const rows = await tx.select().from(scriptRunEvents).where(and(
        eq(scriptRunEvents.scriptId, scriptId), eq(scriptRunEvents.accountId, accountId),
        gt(scriptRunEvents.sequence, sinceSequence)))
        .orderBy(asc(scriptRunEvents.sequence)).limit(size)
      return rows.map(eventFromRow)
    }, { isolationLevel: 'repeatable read', accessMode: 'read only' })
  }
}
