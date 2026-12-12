import { and,desc,eq,sql } from 'drizzle-orm'
import { storedScriptAttachments } from './script-attachment-storage'
import {
ScriptGenerationRoundRecordSchema,ScriptValidationConfigRecordSchema,ScriptValidationRunRecordSchema,type ScriptGenerationRoundRecord
} from '@mina/contracts/modules/screenwriting'

import { lockAccountForScriptWrite } from './document-write-lock'
import type { MinaDbClient } from '../../db/client'
import { scriptGenerationRounds,scriptStageRuns,scriptStepRuns,scriptValidationConfigs,scriptValidationRuns } from '../../db/schema'
import { checkHash } from './validation/core'
import { DrizzleGenerationTargetStore } from './generation-target-store.drizzle-repository'
import { accountScriptRoundTokens,scriptStepUsage } from './validation/usage'
import { assertScriptRoundCanGenerate,scriptRoundBudgetExhausted,type ScreenwritingValidationRuntimeRepository } from './validation-runtime.repository'

const id = (prefix: string) => `${prefix}_${crypto.randomUUID()}`
export class DrizzleScreenwritingValidationRuntimeRepository implements ScreenwritingValidationRuntimeRepository {
  constructor(private readonly db: MinaDbClient, private readonly transactionScoped = false) {}
  private transaction<T>(fn: (db: MinaDbClient) => Promise<T>): Promise<T> {
    return this.transactionScoped ? fn(this.db) : this.db.transaction((tx) => fn(tx as unknown as MinaDbClient))
  }
  private async stage(db: MinaDbClient, accountId: string, stageRunId: string, lock = false) {
    const query = db.select({ id: scriptStageRuns.id, generationRoundId: scriptStageRuns.generationRoundId,
      validationConfigId: scriptStageRuns.validationConfigId, step: scriptStageRuns.step, cursorFrom: scriptStageRuns.cursorFrom,
      pendingStepRunId: scriptStageRuns.pendingStepRunId,
      cursorTo: scriptStageRuns.cursorTo, status: scriptStageRuns.status, stateRevision: scriptStageRuns.stateRevision,
    }).from(scriptStageRuns).where(and(eq(scriptStageRuns.accountId, accountId), eq(scriptStageRuns.id, stageRunId)))
    const [row] = await (lock ? query.for('update') : query)
    if (!row) throw new Error('SCRIPT_STAGE_RUN_LOST')
    return row
  }
  async read(accountId: string, stageRunId: string) {
    const stage = await this.stage(this.db, accountId, stageRunId)
    const [config] = stage.validationConfigId ? await this.db.select().from(scriptValidationConfigs).where(and(eq(scriptValidationConfigs.id, stage.validationConfigId), eq(scriptValidationConfigs.accountId, accountId))) : []
    const [round] = stage.generationRoundId ? await this.db.select().from(scriptGenerationRounds).where(and(eq(scriptGenerationRounds.id, stage.generationRoundId), eq(scriptGenerationRounds.accountId, accountId))) : []
    const [current] = round?.record.lastValidationRunId ? await this.db.select().from(scriptValidationRuns).where(and(eq(scriptValidationRuns.id, round.record.lastValidationRunId), eq(scriptValidationRuns.accountId, accountId))) : []
    const tasks = round ? await new DrizzleGenerationTargetStore(this.db).read(accountId, round.id) : []
    return { config: config?.record ?? null, round: round ? { ...round.record,
      targetTasks: tasks.length ? tasks : round.record.targetTasks,
      updatedAt: tasks.reduce((latest, task) => task.updatedAt > latest ? task.updatedAt : latest, round.record.updatedAt),
    } : null, current: current?.record ?? null }
  }
  async findRun(accountId: string, runId: string) {
    const [row] = await this.db.select().from(scriptValidationRuns).where(and(eq(scriptValidationRuns.id, runId), eq(scriptValidationRuns.accountId, accountId)))
    return row?.record
  }
  completeCandidate(input: Parameters<ScreenwritingValidationRuntimeRepository['completeCandidate']>[0]) {
    return this.transaction(async (db) => {
      const stage = await this.stage(db, input.accountId, input.stageRunId, true)
      const [row] = await db.select().from(scriptGenerationRounds).where(and(eq(scriptGenerationRounds.id, input.roundId), eq(scriptGenerationRounds.accountId, input.accountId)))
      if (!row || stage.generationRoundId !== row.id || row.record.candidate?.validationRunId !== input.validationRunId) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
      // Proposals now own the generated bodies and their comparison bases.
      const { comparisonBases: _bases, ...candidate } = row.record.candidate
      const proposed = input.status === 'proposed'
      await db.update(scriptGenerationRounds).set({ record: { ...row.record,
        candidate: proposed ? { ...candidate, status: input.status } : { ...row.record.candidate, status: input.status },
        ...(proposed && row.record.lastGeneration ? { lastGeneration: { ...row.record.lastGeneration, patches: [] } } : {}),
        status: proposed ? 'paused' : 'active', updatedAt: input.timestamp } }).where(eq(scriptGenerationRounds.id, row.id))
      if (proposed) await new DrizzleGenerationTargetStore(db).releaseBodies(input.accountId, row.id)
    })
  }
  // 目标写入复用阶段锁，旧执行者不能在重试后覆盖新稿。
  private async targetOwner(db: MinaDbClient, input: { accountId: string; stageRunId: string; roundId: string; stepRunId: string }) {
    const stage = await this.stage(db, input.accountId, input.stageRunId, true)
    const [round] = await db.select().from(scriptGenerationRounds).where(and(eq(scriptGenerationRounds.id, input.roundId), eq(scriptGenerationRounds.accountId, input.accountId)))
    const [step] = await db.select({ status: scriptStepRuns.status, stageRunId: scriptStepRuns.stageRunId }).from(scriptStepRuns).where(and(eq(scriptStepRuns.id, input.stepRunId), eq(scriptStepRuns.accountId, input.accountId)))
    if (!round || stage.generationRoundId !== round.id || round.stageRunId !== stage.id || round.record.lastStepRunId !== input.stepRunId
      || round.record.status !== 'active' || stage.status !== 'running' || step?.status !== 'running' || step.stageRunId !== stage.id) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
    return round
  }
  private async targetStore(db: MinaDbClient, row: typeof scriptGenerationRounds.$inferSelect) {
    const store = new DrizzleGenerationTargetStore(db)
    if (row.record.targetTasks.length) {
      await store.importLegacy({ accountId: row.accountId, stageRunId: row.stageRunId, roundId: row.id }, row.record.targetTasks)
      row.record = { ...row.record, targetTasks: [] }
      await db.update(scriptGenerationRounds).set({ record: row.record }).where(eq(scriptGenerationRounds.id, row.id))
    }
    return store
  }
  claimTarget(input: Parameters<ScreenwritingValidationRuntimeRepository['claimTarget']>[0]) {
    return this.transaction(async db => {
      const row = await this.targetOwner(db, input)
      if (input.task.stepRunId !== input.stepRunId || input.task.status !== 'running' || input.task.content !== '') throw new Error('SCRIPT_GENERATION_TARGET_INVALID')
      const store = await this.targetStore(db, row)
      const tasks = await store.rows(input.accountId, input.roundId)
      const existing = tasks.find(task => task.documentId === input.task.documentId && task.sectionId === input.task.sectionId)
      if (existing) {
        if (existing.inputHash !== input.task.inputHash) throw new Error('SCRIPT_GENERATION_INPUT_CHANGED')
        return (await store.hydrate([existing]))[0]!
      }
      // A real revise transaction closes the detached round. It remains a valid
      // recovery source only while its failed owner is still authoritative;
      // rollback/reopen supersedes that owner and must never resurrect its work.
      const history = await db.select({ id: scriptGenerationRounds.id, record: scriptGenerationRounds.record }).from(scriptGenerationRounds)
        .innerJoin(scriptStepRuns, and(eq(scriptStepRuns.id, sql`${scriptGenerationRounds.record}->>'lastStepRunId'`),
          eq(scriptStepRuns.generationRoundId, scriptGenerationRounds.id), eq(scriptStepRuns.accountId, scriptGenerationRounds.accountId),
          eq(scriptStepRuns.stageRunId, scriptGenerationRounds.stageRunId)))
        .where(and(eq(scriptGenerationRounds.accountId, input.accountId), eq(scriptGenerationRounds.stageRunId, input.stageRunId),
          sql`(${scriptGenerationRounds.record}->>'step')::integer = ${row.record.step}`,
          sql`(${scriptGenerationRounds.record}->>'cursorFrom')::integer = ${row.record.cursorFrom}`,
          sql`(${scriptGenerationRounds.record}->>'cursorTo')::integer = ${row.record.cursorTo}`,
          sql`${scriptGenerationRounds.record}->>'inputHash' = ${row.record.inputHash}`,
          sql`coalesce(${scriptGenerationRounds.record}->'candidate', 'null'::jsonb) = 'null'::jsonb`,
          eq(scriptStepRuns.status, 'failed'), sql`${scriptGenerationRounds.record}->>'status' in ('paused', 'completed')`))
        .orderBy(desc(sql`${scriptGenerationRounds.record}->>'createdAt'`), desc(scriptGenerationRounds.id)).limit(30)
      const eligible = history.filter(item => item.id !== row.id && item.record.step === row.record.step
        && item.record.cursorFrom === row.record.cursorFrom && item.record.cursorTo === row.record.cursorTo
        && item.record.inputHash === row.record.inputHash && !item.record.candidate)
      const previous = await store.reusable(input.accountId, eligible.map(item => item.id), input.task)
        ?? eligible.flatMap(item => item.record.targetTasks ?? []).find(task => task.status === 'complete' && task.inputHash === input.task.inputHash
          && task.documentId === input.task.documentId && task.sectionId === input.task.sectionId)
      const task = previous ? { ...input.task, content: previous.content, status: 'complete' as const,
        ...(previous.modelId ? { modelId: previous.modelId } : {}), reusedFromId: previous.id } : input.task
      await store.create(input, task, tasks.length)
      const record = ScriptGenerationRoundRecordSchema.parse({ ...row.record, targetCount: input.targetCount, targetTasks: [], updatedAt: input.timestamp })
      await db.update(scriptGenerationRounds).set({ record }).where(eq(scriptGenerationRounds.id, row.id))
      return task
    })
  }
  saveTarget(input: Parameters<ScreenwritingValidationRuntimeRepository['saveTarget']>[0]) {
    return this.transaction(async db => {
      const row = await this.targetOwner(db, input)
      if (input.status === 'complete' && (!input.content.trim() || new Date(input.timestamp) >= new Date(row.record.deadline))) throw new Error('SCRIPT_CREATIVE_OUTPUT_INCOMPLETE')
      await (await this.targetStore(db, row)).save(input)
    })
  }
  begin(input: Parameters<ScreenwritingValidationRuntimeRepository['begin']>[0]) {
    return this.transaction(async (db) => {
      const stage = await this.stage(db, input.accountId, input.stageRunId, true)
      const [replay] = await db.select().from(scriptGenerationRounds).where(and(eq(scriptGenerationRounds.accountId, input.accountId), eq(scriptGenerationRounds.requestId, input.requestId)))
      if (replay && (replay.record.requestHash !== input.requestHash || replay.stageRunId !== stage.id)) throw new Error('SCRIPT_REQUEST_CONFLICT')
      if (replay && stage.generationRoundId !== replay.id) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
      if (!replay && input.expectedStateRevision !== undefined && stage.stateRevision !== input.expectedStateRevision) throw new Error('SCRIPT_STAGE_STATE_CONFLICT')
      const scoped = new DrizzleScreenwritingValidationRuntimeRepository(db, true)
      const existing = await scoped.read(input.accountId, stage.id)
      // A fresh HTTP request cannot reset the current round's durable budget.
      if (existing.round && existing.round.step === stage.step && existing.round.cursorFrom === (stage.cursorFrom ?? 0)
        && existing.round.cursorTo === (stage.cursorTo ?? 0) && existing.round.status !== 'completed') {
        if (existing.round.status === 'active' && (existing.round.inputHash !== input.inputHash || existing.round.requestHash !== input.requestHash)) throw new Error('SCRIPT_GENERATION_INPUT_CHANGED')
        return existing
      }
      if (replay) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
      if (!['running'].includes(stage.status)) throw new Error('SCRIPT_STEP_NOT_RUNNABLE')
      const config = existing.config ?? ScriptValidationConfigRecordSchema.parse({
        id: id('validation_config'), accountId: input.accountId, stageRunId: stage.id, parentId: null, revision: 1,
        snapshot: input.snapshot, fingerprint: checkHash(input.snapshot), reason: 'stage_snapshot', createdAt: input.timestamp,
      })
      if (!existing.config) await db.insert(scriptValidationConfigs).values({ id: config.id, accountId: config.accountId, stageRunId: stage.id, record: config })
      const settings = input.settings
      const round = ScriptGenerationRoundRecordSchema.parse({
        id: id('generation_round'), accountId: input.accountId, stageRunId: stage.id, step: stage.step,
        cursorFrom: stage.cursorFrom ?? 0, cursorTo: stage.cursorTo ?? 0, requestId: input.requestId, requestHash: input.requestHash,
        inputHash: input.inputHash, configId: config.id, settings, attemptsUsed: 0, tokensUsed: 0,
        ...(input.userNotes ? { userNotes: input.userNotes } : {}),
        ...(input.attachments?.length ? { attachments: storedScriptAttachments(input.attachments) } : {}),
        ...(input.generationKey ? { generationKey: input.generationKey } : {}),
        deadline: new Date(new Date(input.timestamp).getTime() + settings.roundDeadlineMs).toISOString(), status: 'active',
        lastStepRunId: null, lastValidationRunId: null, lastGeneration: null, createdAt: input.timestamp, updatedAt: input.timestamp,
      })
      await db.insert(scriptGenerationRounds).values({ id: round.id, accountId: round.accountId, stageRunId: stage.id, configId: config.id, requestId: round.requestId, record: round })
      await db.update(scriptStageRuns).set({ generationRoundId: round.id, validationConfigId: config.id, executionVersion: 2,
        stateRevision: sql`${scriptStageRuns.stateRevision} + 1`, updatedAt: new Date(input.timestamp) }).where(eq(scriptStageRuns.id, stage.id))
      return { config, round, current: null }
    })
  }
  claimAttempt(input: Parameters<ScreenwritingValidationRuntimeRepository['claimAttempt']>[0]) {
    return this.transaction(async (db) => {
      const stage = await this.stage(db, input.accountId, input.stageRunId, true)
      if (stage.generationRoundId !== input.roundId || !['running'].includes(stage.status)) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
      const [row] = await db.select().from(scriptGenerationRounds).where(and(eq(scriptGenerationRounds.id, input.roundId), eq(scriptGenerationRounds.accountId, input.accountId)))
      if (!row) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
      assertScriptRoundCanGenerate(row.record, { step: stage.step, ...(stage.cursorFrom ? { cursorFrom: stage.cursorFrom } : {}), ...(stage.cursorTo ? { cursorTo: stage.cursorTo } : {}) }, input.timestamp)
      const record = ScriptGenerationRoundRecordSchema.parse({ ...row.record, attemptsUsed: row.record.attemptsUsed + 1, lastStepRunId: input.stepRunId, updatedAt: input.timestamp })
      await db.update(scriptGenerationRounds).set({ record }).where(eq(scriptGenerationRounds.id, row.id))
      return row.record.attemptsUsed
    })
  }
  recordUsage(input: Parameters<ScreenwritingValidationRuntimeRepository['recordUsage']>[0]) {
    return this.transaction(async (db) => {
      // A reply's usage lands after delivery, beside the author's own operations: account first.
      await lockAccountForScriptWrite(db, input.accountId)
      const [owner] = await db.select({ id: scriptStepRuns.id, stageRunId: scriptStepRuns.stageRunId,
        generationRoundId: scriptStepRuns.generationRoundId, promptTokens: scriptStepRuns.promptTokens,
        completionTokens: scriptStepRuns.completionTokens, cachedTokens: scriptStepRuns.cachedTokens,
      }).from(scriptStepRuns).where(and(eq(scriptStepRuns.id, input.stepRunId), eq(scriptStepRuns.accountId, input.accountId)))
      if (!owner) throw new Error('SCRIPT_STEP_RUN_LOST')
      if (!owner.generationRoundId) return
      await this.stage(db, input.accountId, owner.stageRunId, true)
      const [row] = await db.select().from(scriptGenerationRounds).where(and(eq(scriptGenerationRounds.id, owner.generationRoundId),
        eq(scriptGenerationRounds.accountId, input.accountId), eq(scriptGenerationRounds.stageRunId, owner.stageRunId)))
      if (!row) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
      for (const tokens of Object.values(input.usage)) if (!Number.isSafeInteger(tokens) || tokens < 0) throw new Error('SCRIPT_MODEL_USAGE_INVALID')
      const usage = accountScriptRoundTokens(row.record, { ...input, tokens: input.usage.promptTokens + input.usage.completionTokens })
      const changed = checkHash(usage) !== checkHash({ callUsage: row.record.callUsage, tokensUsed: row.record.tokensUsed })
      const record = ScriptGenerationRoundRecordSchema.parse({ ...row.record, ...usage,
        updatedAt: new Date(Math.max(new Date(row.record.updatedAt).getTime(), new Date(input.timestamp).getTime())).toISOString() })
      if (changed) await db.update(scriptGenerationRounds).set({ record }).where(eq(scriptGenerationRounds.id, row.id))
      // Usage updates deliberately leave updatedAt untouched: that is a lease
      // heartbeat, and a delayed provider receipt must never revive a worker.
      const totalUsage = scriptStepUsage(record, owner.id)
      if (owner.promptTokens === null || owner.completionTokens === null || owner.cachedTokens === null
        || totalUsage.promptTokens > owner.promptTokens || totalUsage.completionTokens > owner.completionTokens
        || totalUsage.cachedTokens > owner.cachedTokens) await db.update(scriptStepRuns).set({
        promptTokens: sql`greatest(coalesce(${scriptStepRuns.promptTokens}, 0), ${totalUsage.promptTokens})`,
        completionTokens: sql`greatest(coalesce(${scriptStepRuns.completionTokens}, 0), ${totalUsage.completionTokens})`,
        cachedTokens: sql`greatest(coalesce(${scriptStepRuns.cachedTokens}, 0), ${totalUsage.cachedTokens})`,
      }).where(and(eq(scriptStepRuns.id, owner.id), eq(scriptStepRuns.accountId, input.accountId)))
    })
  }
  record(input: Parameters<ScreenwritingValidationRuntimeRepository['record']>[0]) {
    return this.transaction(async (db) => {
      const run = ScriptValidationRunRecordSchema.parse(input.run)
      const stage = await this.stage(db, run.accountId, run.stageRunId, true)
      if (stage.generationRoundId !== input.roundId || stage.validationConfigId !== run.configId) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
      const [row] = await db.select().from(scriptGenerationRounds).where(eq(scriptGenerationRounds.id, input.roundId))
      if (!row || (row.record.lastStepRunId !== run.stepRunId
        && (input.generationAttempt || stage.pendingStepRunId !== run.stepRunId))) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
      if (input.preflight && (stage.stateRevision !== input.preflight.expectedStateRevision || row.record.attemptsUsed !== 0
        || run.stepRunId !== null || !['running', 'awaiting_checkpoint'].includes(stage.status))) throw new Error('SCRIPT_STAGE_STATE_CONFLICT')
      if (input.generationAttempt) {
        const [owner] = run.stepRunId ? await db.select().from(scriptStepRuns).where(and(eq(scriptStepRuns.id, run.stepRunId), eq(scriptStepRuns.accountId, run.accountId))).for('share') : []
        if (owner?.status !== 'running' || row.record.status !== 'active' || !['running'].includes(stage.status)) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
      }
      await db.insert(scriptValidationRuns).values({ id: run.id, accountId: run.accountId, stageRunId: run.stageRunId, configId: run.configId, stepRunId: run.stepRunId, record: run })
      const resumed = input.preflight?.resumeIfReady && run.decision.action === 'ready'
      const record = ScriptGenerationRoundRecordSchema.parse({ ...row.record, lastGeneration: input.generation,
        ...(input.candidate ? { candidate: input.candidate } : {}),
        lastValidationRunId: run.id,
        ...(run.stepRunId ? accountScriptRoundTokens(row.record, { stepRunId: run.stepRunId, purpose: 'step', tokens: input.tokens }) : {}),
        status: resumed ? 'completed' : 'paused', updatedAt: run.createdAt })
      await db.update(scriptGenerationRounds).set({ record }).where(eq(scriptGenerationRounds.id, row.id))
      if (input.preflight) await db.update(scriptStageRuns).set({ status: resumed ? 'running' : 'awaiting_checkpoint',
        pauseReason: resumed ? null : run.decision.reason === 'clean' ? 'human_checkpoint' : run.decision.reason, pendingStepRunId: null,
        stateRevision: sql`${scriptStageRuns.stateRevision} + 1`, updatedAt: new Date(run.createdAt) }).where(eq(scriptStageRuns.id, stage.id))
    })
  }
  pause(accountId: string, stageRunId: string, roundId: string, timestamp: string) {
    return this.transaction(async (db) => {
      const stage = await this.stage(db, accountId, stageRunId, true)
      if (stage.generationRoundId !== roundId) return
      const [row] = await db.select().from(scriptGenerationRounds).where(and(eq(scriptGenerationRounds.id, roundId), eq(scriptGenerationRounds.accountId, accountId)))
      if (row) await db.update(scriptGenerationRounds).set({ record: { ...row.record, status: 'paused', updatedAt: timestamp } satisfies ScriptGenerationRoundRecord }).where(eq(scriptGenerationRounds.id, roundId))
    })
  }
  pauseExhausted(accountId: string, stageRunId: string, roundId: string, timestamp: string) {
    return this.transaction(async (db) => {
      const stage = await this.stage(db, accountId, stageRunId, true)
      const [row] = await db.select().from(scriptGenerationRounds).where(and(eq(scriptGenerationRounds.id, roundId), eq(scriptGenerationRounds.accountId, accountId)))
      if (stage.generationRoundId !== roundId || !row || row.record.status !== 'active' || !scriptRoundBudgetExhausted(row.record, timestamp)) return false
      const [running] = await db.select({ id: scriptStepRuns.id }).from(scriptStepRuns).where(and(eq(scriptStepRuns.stageRunId, stage.id), eq(scriptStepRuns.status, 'running')))
      if (running) return false
      await db.update(scriptGenerationRounds).set({ record: { ...row.record, status: 'paused', updatedAt: timestamp } }).where(eq(scriptGenerationRounds.id, row.id))
      await db.update(scriptStageRuns).set({ status: 'awaiting_checkpoint', pauseReason: 'generation_budget_exhausted', pendingStepRunId: null,
        stateRevision: sql`${scriptStageRuns.stateRevision} + 1`, updatedAt: new Date(timestamp) }).where(eq(scriptStageRuns.id, stage.id))
      return true
    })
  }
}
