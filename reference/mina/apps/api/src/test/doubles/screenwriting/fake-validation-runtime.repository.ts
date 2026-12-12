import { storedScriptAttachments } from '../../../modules/screenwriting/script-attachment-storage'
import {
ScriptGenerationRoundRecordSchema,ScriptValidationConfigRecordSchema,type ScriptGenerationRoundRecord,type ScriptValidationConfigRecord,type ScriptValidationRunRecord,type ScriptStepRun
} from '@mina/contracts/modules/screenwriting'
import type { ScriptStageRunRecord } from '../../../modules/screenwriting/runtime.repository'
import { assertScriptRoundCanGenerate,scriptRoundBudgetExhausted,type ScreenwritingValidationRuntimeRepository } from '../../../modules/screenwriting/validation-runtime.repository'
import { checkHash } from '../../../modules/screenwriting/validation/core'
import { accountScriptRoundTokens,scriptStepUsage } from '../../../modules/screenwriting/validation/usage'

export class FakeValidationRuntimeRepository implements ScreenwritingValidationRuntimeRepository {
  readonly configs = new Map<string, ScriptValidationConfigRecord>()
  readonly rounds = new Map<string, ScriptGenerationRoundRecord>()
  readonly runs = new Map<string, ScriptValidationRunRecord>()
  readonly configRequests = new Map<string, { hash: string; record: ScriptValidationConfigRecord }>()
  constructor(private readonly stages: Map<string, ScriptStageRunRecord>, private readonly steps = new Map<string, ScriptStepRun>()) {}
  private stage(accountId: string, stageRunId: string) {
    const stage = [...this.stages.values()].find((item) => item.accountId === accountId && item.id === stageRunId)
    if (!stage) throw new Error('SCRIPT_STAGE_RUN_LOST')
    return stage
  }
  async read(accountId: string, stageRunId: string) {
    const stage = this.stage(accountId, stageRunId)
    const config = this.configs.get(stage.validationConfigId ?? '') ?? null
    const round = this.rounds.get(stage.generationRoundId ?? '') ?? null
    return structuredClone({ config, round, current: this.runs.get(round?.lastValidationRunId ?? '') ?? null,
 })
  }
  private targetOwner(input: { accountId: string; stageRunId: string; roundId: string; stepRunId: string }) {
    const stage = this.stage(input.accountId, input.stageRunId), round = this.rounds.get(input.roundId), step = this.steps.get(input.stepRunId)
    if (!round || round.accountId !== input.accountId || round.stageRunId !== stage.id || stage.generationRoundId !== round.id
      || round.lastStepRunId !== input.stepRunId || round.status !== 'active' || stage.status !== 'running' || step?.status !== 'running' || step.stageRunId !== stage.id) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
    return round
  }
  async claimTarget(input: Parameters<ScreenwritingValidationRuntimeRepository['claimTarget']>[0]) {
    const round = this.targetOwner(input)
    if (input.task.stepRunId !== input.stepRunId || input.task.status !== 'running' || input.task.content !== '') throw new Error('SCRIPT_GENERATION_TARGET_INVALID')
    round.targetCount = input.targetCount
    const existing = round.targetTasks.find(task => task.documentId === input.task.documentId && task.sectionId === input.task.sectionId)
    if (existing) {
      if (existing.inputHash !== input.task.inputHash) throw new Error('SCRIPT_GENERATION_INPUT_CHANGED')
      return structuredClone(existing)
    }
    const previous = [...this.rounds.values()].reverse().filter(item => item.id !== round.id && item.accountId === input.accountId
      && item.stageRunId === round.stageRunId && item.step === round.step && item.cursorFrom === round.cursorFrom && item.cursorTo === round.cursorTo
      && ['paused', 'completed'].includes(item.status) && !item.candidate && item.inputHash === round.inputHash
      && this.steps.get(item.lastStepRunId ?? '')?.status === 'failed'
      && this.steps.get(item.lastStepRunId ?? '')?.generationRoundId === item.id).flatMap(item => item.targetTasks).find(task => task.status === 'complete'
        && task.inputHash === input.task.inputHash && task.documentId === input.task.documentId && task.sectionId === input.task.sectionId)
    const task = previous ? { ...input.task, content: previous.content, status: 'complete' as const,
      ...(previous.modelId ? { modelId: previous.modelId } : {}), reusedFromId: previous.id } : input.task
    round.targetTasks.push(structuredClone(task)); return structuredClone(task)
  }
  async saveTarget(input: Parameters<ScreenwritingValidationRuntimeRepository['saveTarget']>[0]) {
    const round = this.targetOwner(input), task = round.targetTasks.find(item => item.id === input.taskId && item.stepRunId === input.stepRunId)
    if (task?.status === 'complete' && input.status === 'complete' && task.content === input.content
      && (input.modelId === undefined || input.modelId === task.modelId)) return
    if (!task || task.status === 'complete') throw new Error('SCRIPT_GENERATION_TARGET_STALE')
    if (input.status === 'complete' && (!input.content.trim() || new Date(input.timestamp) >= new Date(round.deadline))) throw new Error('SCRIPT_CREATIVE_OUTPUT_INCOMPLETE')
    Object.assign(task, { content: input.content, status: input.status, updatedAt: input.timestamp,
      ...(input.modelId ? { modelId: input.modelId } : {}), ...(input.errorCode ? { errorCode: input.errorCode } : {}),
      ...(input.errorDetails && Object.keys(input.errorDetails).length ? { errorDetails: input.errorDetails } : {}) })
  }
  async begin(input: Parameters<ScreenwritingValidationRuntimeRepository['begin']>[0]) {
    const stage = this.stage(input.accountId, input.stageRunId)
    const replay = [...this.rounds.values()].find((item) => item.accountId === input.accountId && item.requestId === input.requestId)
    if (replay && (replay.requestHash !== input.requestHash || replay.stageRunId !== stage.id)) throw new Error('SCRIPT_REQUEST_CONFLICT')
    if (replay && stage.generationRoundId !== replay.id) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
    if (!replay && input.expectedStateRevision !== undefined && (stage.stateRevision ?? 1) !== input.expectedStateRevision) throw new Error('SCRIPT_STAGE_STATE_CONFLICT')
    const existing = await this.read(input.accountId, stage.id)
    if (existing.round && existing.round.step === stage.step && existing.round.cursorFrom === (stage.cursorFrom ?? 0) && existing.round.cursorTo === (stage.cursorTo ?? 0) && existing.round.status !== 'completed') {
      if (existing.round.status === 'active' && (existing.round.inputHash !== input.inputHash || existing.round.requestHash !== input.requestHash)) throw new Error('SCRIPT_GENERATION_INPUT_CHANGED')
      return existing
    }
    if (replay) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
    if (!['running'].includes(stage.status)) throw new Error('SCRIPT_STEP_NOT_RUNNABLE')
    const config = existing.config ?? ScriptValidationConfigRecordSchema.parse({ id: `config_${crypto.randomUUID()}`, accountId: input.accountId, stageRunId: stage.id,
      parentId: null, revision: 1, snapshot: input.snapshot, fingerprint: checkHash(input.snapshot), reason: 'stage_snapshot', createdAt: input.timestamp })
    this.configs.set(config.id, config)
    const settings = input.settings
    const round = ScriptGenerationRoundRecordSchema.parse({ id: `round_${crypto.randomUUID()}`, accountId: input.accountId, stageRunId: stage.id,
      step: stage.step, cursorFrom: stage.cursorFrom ?? 0, cursorTo: stage.cursorTo ?? 0, requestId: input.requestId, requestHash: input.requestHash,
      inputHash: input.inputHash, configId: config.id, settings, attemptsUsed: 0, tokensUsed: 0,
      ...(input.userNotes ? { userNotes: input.userNotes } : {}),
      ...(input.attachments?.length ? { attachments: storedScriptAttachments(input.attachments) } : {}),
      ...(input.generationKey ? { generationKey: input.generationKey } : {}),
      deadline: new Date(new Date(input.timestamp).getTime() + settings.roundDeadlineMs).toISOString(), status: 'active',
      lastStepRunId: null, lastValidationRunId: null, lastGeneration: null, createdAt: input.timestamp, updatedAt: input.timestamp })
    this.rounds.set(round.id, round)
    Object.assign(stage, { stateRevision: (stage.stateRevision ?? 1) + 1, executionVersion: 2, validationConfigId: config.id, generationRoundId: round.id })
    return { config, round: structuredClone(round), current: null }
  }
  async findRun(accountId: string, runId: string) {
    const run = this.runs.get(runId)
    return run?.accountId === accountId ? structuredClone(run) : undefined
  }
  async completeCandidate(input: Parameters<ScreenwritingValidationRuntimeRepository['completeCandidate']>[0]) {
    const stage = this.stage(input.accountId, input.stageRunId), round = this.rounds.get(input.roundId)
    if (!round || stage.generationRoundId !== round.id || round.candidate?.validationRunId !== input.validationRunId) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
    round.candidate.status = input.status; round.status = input.status === 'proposed' ? 'paused' : 'active'; round.updatedAt = input.timestamp
  }
  async claimAttempt(input: Parameters<ScreenwritingValidationRuntimeRepository['claimAttempt']>[0]) {
    const stage = this.stage(input.accountId, input.stageRunId)
    const round = this.rounds.get(input.roundId)
    if (!round || stage.generationRoundId !== round.id || !['running'].includes(stage.status)) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
    assertScriptRoundCanGenerate(round, stage, input.timestamp)
    const attempt = round.attemptsUsed
    round.attemptsUsed++; round.lastStepRunId = input.stepRunId; round.updatedAt = input.timestamp
    return attempt
  }
  async recordUsage(input: Parameters<ScreenwritingValidationRuntimeRepository['recordUsage']>[0]) {
    const owner = this.steps.get(input.stepRunId)
    if (!owner || owner.accountId !== input.accountId) throw new Error('SCRIPT_STEP_RUN_LOST')
    if (!owner.generationRoundId) return
    this.stage(input.accountId, owner.stageRunId)
    const round = this.rounds.get(owner.generationRoundId)
    if (!round || round.accountId !== input.accountId || round.stageRunId !== owner.stageRunId) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
    for (const tokens of Object.values(input.usage)) if (!Number.isSafeInteger(tokens) || tokens < 0) throw new Error('SCRIPT_MODEL_USAGE_INVALID')
    Object.assign(round, accountScriptRoundTokens(round, { ...input, tokens: input.usage.promptTokens + input.usage.completionTokens }))
    round.updatedAt = new Date(Math.max(new Date(round.updatedAt).getTime(), new Date(input.timestamp).getTime())).toISOString()
    Object.assign(owner, scriptStepUsage(round, owner.id))
  }
  async record(input: Parameters<ScreenwritingValidationRuntimeRepository['record']>[0]) {
    const stage = this.stage(input.run.accountId, input.run.stageRunId)
    const round = this.rounds.get(input.roundId)
    if (!round || stage.generationRoundId !== round.id || stage.validationConfigId !== input.run.configId
      || (round.lastStepRunId !== input.run.stepRunId && (input.generationAttempt || stage.pendingStepRunId !== input.run.stepRunId))) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
    if (input.preflight && (stage.stateRevision !== input.preflight.expectedStateRevision || round.attemptsUsed !== 0
      || input.run.stepRunId !== null || !['running', 'awaiting_checkpoint'].includes(stage.status))) throw new Error('SCRIPT_STAGE_STATE_CONFLICT')
    this.runs.set(input.run.id, structuredClone(input.run))
    round.lastGeneration = structuredClone(input.generation); round.lastValidationRunId = input.run.id
    if (input.candidate) round.candidate = structuredClone(input.candidate)
    if (input.run.stepRunId) Object.assign(round, accountScriptRoundTokens(round, { stepRunId: input.run.stepRunId, purpose: 'step', tokens: input.tokens }))
    const resumed = input.preflight?.resumeIfReady && input.run.decision.action === 'ready'
    round.status = resumed ? 'completed' : 'paused'; round.updatedAt = input.run.createdAt
    if (input.preflight) { stage.status = resumed ? 'running' : 'awaiting_checkpoint'; stage.pauseReason = resumed ? undefined : input.run.decision.reason === 'clean' ? 'human_checkpoint' : input.run.decision.reason
      stage.pendingStepRunId = undefined; stage.stateRevision = (stage.stateRevision ?? 1) + 1 }
  }
  async pause(accountId: string, stageRunId: string, roundId: string, timestamp: string) {
    const stage = this.stage(accountId, stageRunId)
    const round = this.rounds.get(roundId)
    if (round && stage.generationRoundId === roundId) { round.status = 'paused'; round.updatedAt = timestamp }
  }
  async pauseExhausted(accountId: string, stageRunId: string, roundId: string, timestamp: string) {
    const stage = this.stage(accountId, stageRunId), round = this.rounds.get(roundId)
    if (stage.generationRoundId !== roundId || !round || round.status !== 'active' || !scriptRoundBudgetExhausted(round, timestamp)
      || [...this.steps.values()].some((step) => step.stageRunId === stage.id && step.status === 'running')) return false
    round.status = 'paused'; round.updatedAt = timestamp
    Object.assign(stage, { status: 'awaiting_checkpoint', pauseReason: 'generation_budget_exhausted', pendingStepRunId: undefined,
      stateRevision: (stage.stateRevision ?? 1) + 1, updatedAt: timestamp })
    return true
  }
}
