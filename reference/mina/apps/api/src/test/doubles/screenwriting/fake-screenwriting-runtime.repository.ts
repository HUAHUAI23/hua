import { storedScriptMessageBody } from '../../../modules/screenwriting/script-attachment-storage'
import type {
ScriptRunEvent,
ScriptSession,
ScriptSessionMessage,
ScriptStageRun,
ScriptStepRun,
ScriptStepRunOutput
} from '@mina/contracts/modules/screenwriting'

import type {
CreateScriptStageRunInput,
CreateScriptStepRunInput,
ScreenwritingRuntimeRepository,
ScriptStageRunRecord,
UpdateScriptStageRunInput,
} from '../../../modules/screenwriting/runtime.repository'
import type { ScriptEventBus } from '../../../modules/screenwriting/screenwriting-event-bus'
import { checkHash } from '../../../modules/screenwriting/validation/core'
import { FakeValidationRuntimeRepository } from './fake-validation-runtime.repository'
import { SCRIPT_STEP_LEASE_MS } from '../../../modules/screenwriting/engine/execution-lease'

export class FakeScreenwritingRuntimeRepository implements ScreenwritingRuntimeRepository {
  readonly events: ScriptRunEvent[] = []
  readonly messages: ScriptSessionMessage[] = []
  readonly outputs: ScriptStepRunOutput[] = []
  readonly sessions = new Map<string, ScriptSession>()
  readonly stageRuns = new Map<string, ScriptStageRunRecord>()
  readonly stepRuns = new Map<string, ScriptStepRun>()
  readonly validation = new FakeValidationRuntimeRepository(this.stageRuns, this.stepRuns)
  readonly stepHeartbeats = new Map<string, string>()

  constructor(private readonly eventBus?: ScriptEventBus) {}

  private stageKey(accountId: string, scriptId: string, stage: number) {
    return `${accountId}:${scriptId}:${stage}`
  }

  async ensureSession(input: Parameters<ScreenwritingRuntimeRepository['ensureSession']>[0]) {
    const existing = [...this.sessions.values()].find((item) => item.accountId === input.accountId
      && item.scriptId === input.scriptId && item.stage === input.stage)
    if (existing) return existing
    const session: ScriptSession = {
      accountId: input.accountId,
      createdAt: input.timestamp,
      id: input.id,
      scriptId: input.scriptId,
      stage: input.stage,
      updatedAt: input.timestamp,
    }
    this.sessions.set(session.id, session)
    return session
  }

  async createStageRun(input: CreateScriptStageRunInput) {
    const run: ScriptStageRunRecord = {
      executionVersion: 2, stateRevision: 1,
      accountId: input.accountId,
      attempt: 0,
      ...(input.cursorFrom ? { cursorFrom: input.cursorFrom } : {}),
      ...(input.cursorTo ? { cursorTo: input.cursorTo } : {}),
      id: input.id,
      ...(input.playbookId ? { playbookId: input.playbookId } : {}),
      ...(input.playbookSnapshot ? { playbookSnapshot: structuredClone(input.playbookSnapshot) } : {}),
      ...(input.playbookVersionTag ? { playbookVersionTag: input.playbookVersionTag } : {}),
      scriptId: input.scriptId,
      sessionId: input.sessionId,
      stage: input.stage,
      startedAt: input.timestamp,
      status: input.status,
      step: 1,
      ...(input.upstreamVersionTag ? { upstreamVersionTag: input.upstreamVersionTag } : {}),
      updatedAt: input.timestamp,
    }
    this.stageRuns.set(this.stageKey(input.accountId, input.scriptId, input.stage), run)
    return run
  }

  async findStageRun(accountId: string, scriptId: string, stage: number) {
    return this.stageRuns.get(this.stageKey(accountId, scriptId, stage))
  }

  async findStageRunStatus(accountId: string, scriptId: string, stage: number) {
    const row = this.stageRuns.get(this.stageKey(accountId, scriptId, stage))
    if (!row) return undefined
    const { playbookSnapshot: _snapshot, ...status } = row
    return structuredClone(status)
  }

  async listStageRuns(accountId: string, scriptId: string) {
    return [...this.stageRuns.values()].filter((item) => item.accountId === accountId && item.scriptId === scriptId)
  }

  async updateStageRun(input: UpdateScriptStageRunInput) {
    const current = await this.findStageRun(input.accountId, input.scriptId, input.stage)
    if (!current) return undefined
    if ((input.expectedStateRevision !== undefined && input.expectedStateRevision !== current.stateRevision)
      || (input.expectedGenerationRoundId !== undefined && input.expectedGenerationRoundId !== current.generationRoundId)
      || (input.expectedExecutingStepRunId !== undefined && this.stepRuns.get(input.expectedExecutingStepRunId)?.status !== 'running')
      || (input.expectedPendingStepRunId !== undefined && input.expectedPendingStepRunId !== current.pendingStepRunId)) throw new Error('SCRIPT_STAGE_STATE_CONFLICT')
    const updated: ScriptStageRun = {
      ...current,
      stateRevision: (current.stateRevision ?? 1) + 1,
      ...(input.generationRoundId === null ? { generationRoundId: undefined } : input.generationRoundId ? { generationRoundId: input.generationRoundId } : {}),
      ...(input.pauseReason === null ? { pauseReason: undefined } : input.pauseReason ? { pauseReason: input.pauseReason } : {}),
      ...(input.attempt !== undefined ? { attempt: input.attempt } : {}),
      ...(input.completedAt === null ? { completedAt: undefined } : input.completedAt ? { completedAt: input.completedAt } : {}),
      ...(input.cursorFrom === null ? { cursorFrom: undefined } : input.cursorFrom ? { cursorFrom: input.cursorFrom } : {}),
      ...(input.cursorTo === null ? { cursorTo: undefined } : input.cursorTo ? { cursorTo: input.cursorTo } : {}),
      ...(input.pendingStepRunId === null ? { pendingStepRunId: undefined } : input.pendingStepRunId ? { pendingStepRunId: input.pendingStepRunId } : {}),
      ...(input.reopenedFromVersion === null ? { reopenedFromVersion: undefined } : input.reopenedFromVersion ? { reopenedFromVersion: input.reopenedFromVersion } : {}),
      ...(input.checkpointHeadId === null ? { checkpointHeadId: undefined } : input.checkpointHeadId ? { checkpointHeadId: input.checkpointHeadId } : {}),
      ...(input.status ? { status: input.status } : {}),
      ...(input.step !== undefined ? { step: input.step } : {}),
      updatedAt: input.timestamp,
    }
    this.stageRuns.set(this.stageKey(input.accountId, input.scriptId, input.stage), updated)
    return updated
  }

  async createOrFindStepRun(input: CreateScriptStepRunInput) {
    const existing = [...this.stepRuns.values()].find((item) => item.stageRunId === input.stageRunId
      && item.status === 'running')
    if (existing) return { created: false, stepRun: existing }
    const item: ScriptStepRun = {
      ...(input.generationRoundId ? { generationRoundId: input.generationRoundId } : {}),
      ...(input.generationRoundId ? { generationRoundId: input.generationRoundId } : {}),
      accountId: input.accountId,
      attempt: input.attempt,
      cursorFrom: input.cursorFrom,
      cursorTo: input.cursorTo,
      credentialSource: input.credentialSource ?? 'system',
      id: input.id,
      promptSource: input.promptSource ?? 'system',
      moduleFingerprints: input.moduleFingerprints,
      moduleKeys: input.moduleKeys,
      modelTier: input.modelTier,
      stage: input.stage,
      stageInstructionHash: input.stageInstructionHash,
      stageRunId: input.stageRunId,
      startedAt: input.timestamp,
      status: 'running',
      step: input.step,
      violations: [],
    }
    this.stepRuns.set(item.id, item)
    try {
      if (input.generationRoundId) item.attempt = await this.validation.claimAttempt({ accountId: input.accountId, stageRunId: input.stageRunId,
        roundId: input.generationRoundId, stepRunId: item.id, timestamp: input.timestamp })
    } catch (error) { this.stepRuns.delete(item.id); throw error }
    return { created: true, stepRun: item }
  }

  async prepareStepRun(input: Parameters<ScreenwritingRuntimeRepository['prepareStepRun']>[0]) {
    const stage = [...this.stageRuns.values()].find((item) => item.id === input.stageRunId && item.accountId === input.accountId)
    const round = this.validation.rounds.get(input.roundId), owner = this.stepRuns.get(input.stepRunId)
    if (!stage || stage.generationRoundId !== input.roundId || !round || round.lastStepRunId !== input.stepRunId
      || stage.validationConfigId !== round.configId || round.status !== 'active' || !['running'].includes(stage.status)
      || owner?.status !== 'running' || owner.stageRunId !== stage.id || owner.accountId !== input.accountId) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
    if (round.routing && checkHash(round.routing) !== checkHash(input.routing)) throw new Error('SCRIPT_ROUTING_ALREADY_FROZEN')
    if (!round.routing && input.routing.stepRunId !== input.stepRunId) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
    round.routing = structuredClone(input.routing); round.updatedAt = input.timestamp
    Object.assign(owner, { moduleKeys: input.moduleKeys, moduleFingerprints: input.moduleFingerprints, modelTier: input.modelTier,
      ...(input.moduleNames && Object.keys(input.moduleNames).length ? { moduleNames: input.moduleNames } : {}),
      ...(input.stepRouting ? { routing: structuredClone(input.stepRouting) } : {}) })
    this.stepHeartbeats.set(owner.id, input.timestamp)
  }

  async findStepRouting(input: { accountId: string; stageRunId: string; step: number; fingerprint: string }) {
    const match = [...this.stepRuns.values()].reverse().find(run => run.accountId === input.accountId && run.stageRunId === input.stageRunId
      && run.step === input.step && run.routing?.fingerprint === input.fingerprint && run.routing.status !== 'failed')
    return match?.routing ? { status: match.routing.status, decisions: structuredClone(match.routing.decisions) } : undefined
  }

  async listStepNotes(input: { accountId: string; sessionId: string; step: number; limit: number }) {
    return this.messages.filter(item => item.accountId === input.accountId && item.sessionId === input.sessionId && item.kind === 'user_note'
      && item.body.type === 'text' && item.body.inputScope?.step === input.step)
      .sort((left, right) => right.sequence - left.sequence).slice(0, input.limit).map(item => structuredClone(item))
  }

  async repinPlaybook(input: Parameters<ScreenwritingRuntimeRepository['repinPlaybook']>[0]) {
    const run = this.stageRuns.get(this.stageKey(input.accountId, input.scriptId, input.stage))
    if (!run || (run.stateRevision ?? 1) !== input.expectedStateRevision) throw new Error('SCRIPT_STAGE_STATE_CONFLICT')
    Object.assign(run, { playbookSnapshot: structuredClone(input.playbookSnapshot), playbookVersionTag: input.playbookVersionTag,
      stateRevision: (run.stateRevision ?? 1) + 1, updatedAt: input.timestamp })
    return run.stateRevision!
  }

  async clearStaleAutoContinue(input: { staleBefore: string; timestamp: string }) {
    let cleared = 0
    for (const run of this.stageRuns.values()) {
      if (!run.autoContinue || run.updatedAt >= input.staleBefore) continue
      if ([...this.stepRuns.values()].some(step => step.stageRunId === run.id && step.status === 'running')) continue
      delete run.autoContinue
      run.updatedAt = input.timestamp
      cleared += 1
    }
    return cleared
  }

  async writeAutoWrite(input: Parameters<ScreenwritingRuntimeRepository['writeAutoWrite']>[0]) {
    const run = this.stageRuns.get(this.stageKey(input.accountId, input.scriptId, input.stage))
    if (!run || input.owner && run.autoWrite?.owner !== input.owner) return false
    if (input.value) run.autoWrite = structuredClone(input.value)
    else delete run.autoWrite
    run.updatedAt = input.timestamp
    return true
  }

  async claimAutoWrite(input: Parameters<ScreenwritingRuntimeRepository['claimAutoWrite']>[0]) {
    const run = this.stageRuns.get(this.stageKey(input.accountId, input.scriptId, input.stage))
    const current = run?.autoWrite
    if (!run || current?.status !== 'running') return undefined
    if (current.owner && current.owner !== input.owner && (current.heartbeatAt ?? '') >= input.staleBefore) return undefined
    run.autoWrite = { ...current, owner: input.owner, heartbeatAt: input.timestamp }
    return structuredClone(run.autoWrite)
  }

  async listStaleAutoWrites(input: Parameters<ScreenwritingRuntimeRepository['listStaleAutoWrites']>[0]) {
    return [...this.stageRuns.values()].filter(run => run.autoWrite?.status === 'running' && (run.autoWrite.heartbeatAt ?? '') < input.staleBefore)
      .slice(0, input.limit).map(run => ({ accountId: run.accountId, scriptId: run.scriptId, stage: run.stage }))
  }

  async setAutoContinue(input: { accountId: string; scriptId: string; stage: number; value: boolean; timestamp: string }) {
    const run = this.stageRuns.get(this.stageKey(input.accountId, input.scriptId, input.stage))
    if (!run) return undefined
    if (input.value) run.autoContinue = true
    else delete run.autoContinue
    run.updatedAt = input.timestamp
    const { playbookSnapshot: _snapshot, ...status } = structuredClone(run)
    return status
  }
  async failStepRun(input: Parameters<ScreenwritingRuntimeRepository['failStepRun']>[0]) {
    const stage = [...this.stageRuns.values()].find((item) => item.id === input.stageRunId && item.accountId === input.accountId)
    const round = this.validation.rounds.get(input.roundId), owner = this.stepRuns.get(input.stepRunId)
    if (!stage || stage.generationRoundId !== input.roundId || !round || round.lastStepRunId !== input.stepRunId
      || owner?.status !== 'running' || owner.stageRunId !== stage.id || owner.accountId !== input.accountId) return false
    Object.assign(owner, { status: 'failed', errorCode: input.errorCode, errorMessage: input.errorMessage,
      latencyMs: input.latencyMs, finishedAt: input.timestamp })
    round.status = 'paused'; round.updatedAt = input.timestamp
    if (input.errorCode === 'SCRIPT_STEP_CANCELLED') round.targetTasks = round.targetTasks.map(task => task.status === 'running'
      ? { ...task, status: 'failed', errorCode: 'SCRIPT_STEP_CANCELLED', updatedAt: input.timestamp, errorDetails: { requestOutcome: 'unknown' } } : task)
    stage.status = 'awaiting_checkpoint'; stage.pauseReason = 'runtime_error'; stage.pendingStepRunId = undefined
    stage.stateRevision = (stage.stateRevision ?? 1) + 1; stage.updatedAt = input.timestamp
    return true
  }

  async restoreFailedRevision(input: Parameters<ScreenwritingRuntimeRepository['restoreFailedRevision']>[0]) {
    const stage = await this.findStageRun(input.accountId, input.scriptId, input.stage)
    const base = this.stepRuns.get(input.baseStepRunId)
    if (!stage || [...this.stepRuns.values()].some((step) => step.stageRunId === stage.id && step.status === 'running')
      || !base || base.accountId !== input.accountId || base.stageRunId !== stage.id || !['succeeded', 'failed'].includes(base.status)
      || base.step !== stage.step || (base.cursorFrom ?? 0) !== (stage.cursorFrom ?? 0) || (base.cursorTo ?? 0) !== (stage.cursorTo ?? 0)) return false
    const round = stage.generationRoundId ? this.validation.rounds.get(stage.generationRoundId) : undefined
    if (input.owner) {
      if (round?.candidate && round.lastGeneration) return false
      const owner = this.stepRuns.get(input.owner.stepRunId)
      if (stage.generationRoundId !== input.owner.roundId || round?.lastStepRunId !== input.owner.stepRunId || owner?.status !== 'failed'
        || round.status !== 'paused' || stage.validationConfigId !== round.configId || stage.status !== 'awaiting_checkpoint'
        || stage.pauseReason !== 'runtime_error' || stage.pendingStepRunId !== undefined) return false
    } else {
      if (stage.status !== 'running' || stage.pendingStepRunId !== base.id || (stage.stateRevision !== input.expectedStartRevision && stage.stateRevision !== input.expectedStartRevision + 1)
        || (round && (round.lastStepRunId !== null || round.status !== 'active'))) return false
      if (round) { round.status = 'paused'; round.updatedAt = input.timestamp }
    }
    await this.updateStageRun({ accountId: input.accountId, scriptId: input.scriptId, stage: input.stage, expectedStateRevision: stage.stateRevision!,
      status: 'awaiting_checkpoint', pendingStepRunId: base.id, pauseReason: 'runtime_error', timestamp: input.timestamp })
    return true
  }

  async heartbeatStepRun(input: Parameters<ScreenwritingRuntimeRepository['heartbeatStepRun']>[0]) {
    const stage = [...this.stageRuns.values()].find((item) => item.id === input.stageRunId && item.accountId === input.accountId)
    const round = this.validation.rounds.get(input.roundId), owner = this.stepRuns.get(input.stepRunId)
    if (!stage || stage.generationRoundId !== input.roundId || !round || round.lastStepRunId !== input.stepRunId
      || owner?.status !== 'running' || owner.stageRunId !== stage.id || owner.accountId !== input.accountId
      || new Date(this.stepHeartbeats.get(owner.id) ?? owner.startedAt).getTime() < new Date(input.timestamp).getTime() - SCRIPT_STEP_LEASE_MS) return false
    this.stepHeartbeats.set(owner.id, input.timestamp)
    return true
  }

  async reconcileInterruptedStepRuns(input: Parameters<ScreenwritingRuntimeRepository['reconcileInterruptedStepRuns']>[0]) {
    const reconciled: Array<{
      accountId: string
      scriptId: string
      sessionId?: string
      stage: number
      step: number
      stepRunId: string
    }> = []
    for (const stepRun of this.stepRuns.values()) {
      if (stepRun.status !== 'running' || (this.stepHeartbeats.get(stepRun.id) ?? stepRun.startedAt) >= input.staleBefore) continue
      const stageRun = [...this.stageRuns.values()].find((item) => item.id === stepRun.stageRunId)
      if (!stageRun) continue
      this.stepRuns.set(stepRun.id, {
        ...stepRun,
        errorCode: 'SCRIPT_STEP_INTERRUPTED',
        errorMessage: 'The worker stopped before this step completed.',
        finishedAt: input.timestamp,
        status: 'failed',
      })
      if (stepRun.generationRoundId && stageRun.generationRoundId !== stepRun.generationRoundId) continue
      if (stepRun.generationRoundId) {
        const round = this.validation.rounds.get(stepRun.generationRoundId)
        if (round) { round.status = 'paused'; round.updatedAt = input.timestamp }
        Object.assign(stageRun, { pendingStepRunId: undefined, status: 'awaiting_checkpoint', pauseReason: 'runtime_error',
          stateRevision: (stageRun.stateRevision ?? 1) + 1, updatedAt: input.timestamp })
      } else Object.assign(stageRun, { pendingStepRunId: undefined, status: 'running', updatedAt: input.timestamp })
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
  }

  async updateStepRun(input: Parameters<ScreenwritingRuntimeRepository['updateStepRun']>[0]) {
    const current = this.stepRuns.get(input.stepRunId)
    if (!current || current.accountId !== input.accountId) return undefined
    if (['succeeded', 'failed'].includes(input.status) && current.status !== 'running') return undefined
    const updated: ScriptStepRun = {
      ...current,
      ...(input.cachedTokens !== undefined ? { cachedTokens: input.cachedTokens } : {}),
      ...(input.completionTokens !== undefined ? { completionTokens: input.completionTokens } : {}),
      ...(input.errorCode ? { errorCode: input.errorCode } : {}),
      ...(input.errorMessage ? { errorMessage: input.errorMessage } : {}),
      finishedAt: input.finishedAt,
      ...(input.latencyMs !== undefined ? { latencyMs: input.latencyMs } : {}),
      ...(input.modelId ? { modelId: input.modelId } : {}),
      ...(input.promptTokens !== undefined ? { promptTokens: input.promptTokens } : {}),
      status: input.status,
      ...(input.violations ? { violations: input.violations } : {}),
    }
    this.stepRuns.set(current.id, updated)
    return updated
  }

  async listStepRuns(input: Parameters<ScreenwritingRuntimeRepository['listStepRuns']>[0]) {
    const runIds = new Set((await this.listStageRuns(input.accountId, input.scriptId))
      .filter((run) => !input.stage || run.stage === input.stage).map((run) => run.id))
    const items = [...this.stepRuns.values()].filter((run) => runIds.has(run.stageRunId)).slice(0, input.limit)
    return { items }
  }

  async findStepRun(accountId: string, scriptId: string, stepRunId: string) {
    const item = this.stepRuns.get(stepRunId)
    if (!item || item.accountId !== accountId) return undefined
    const stageRun = [...this.stageRuns.values()].find((run) => run.id === item.stageRunId)
    return stageRun?.scriptId === scriptId ? item : undefined
  }

  async listStepMessages(accountId: string, scriptId: string, stepRunId: string) {
    const step = await this.findStepRun(accountId, scriptId, stepRunId)
    if (!step) return []
    const stage = [...this.stageRuns.values()].find(run => run.id === step.stageRunId)
    const round = step.generationRoundId ? this.validation.rounds.get(step.generationRoundId) : undefined
    return this.messages.filter(message => message.accountId === accountId && message.sessionId === stage?.sessionId
      && (message.stepRunId === stepRunId || round && message.role === 'user' && message.body.type === 'text' && message.body.inputScope?.requestId === round.requestId))
      .sort((a, b) => a.sequence - b.sequence)
  }

  async recordStepOutputs(input: Parameters<ScreenwritingRuntimeRepository['recordStepOutputs']>[0]) {
    const items = input.outputs.map((output): ScriptStepRunOutput => ({
      documentId: output.documentId,
      ...(output.episodeId ? { episodeId: output.episodeId } : {}),
      id: output.id,
      mode: output.mode,
      ...(output.proposalId ? { proposalId: output.proposalId } : {}),
      sectionId: output.sectionId,
      status: 'pending',
      stepRunId: input.stepRunId,
    }))
    this.outputs.push(...items)
    return items
  }

  async supersedeStepRuns(input: Parameters<ScreenwritingRuntimeRepository['supersedeStepRuns']>[0]) {
    let count = 0
    for (const [id, item] of this.stepRuns) {
      const afterTarget = item.cursorFrom > input.cursorFrom
        || (item.cursorFrom === input.cursorFrom && item.step >= input.step)
      if (item.accountId !== input.accountId || item.stageRunId !== input.stageRunId || !afterTarget
        || !['succeeded', 'failed'].includes(item.status)) continue
      this.stepRuns.set(id, { ...item, status: 'superseded' })
      count += 1
    }
    return count
  }

  async listStepOutputs(accountId: string, stepRunId: string) {
    const run = this.stepRuns.get(stepRunId)
    return run?.accountId === accountId ? this.outputs.filter((item) => item.stepRunId === stepRunId) : []
  }

  async updateStepOutputs(input: Parameters<ScreenwritingRuntimeRepository['updateStepOutputs']>[0]) {
    const run = this.stepRuns.get(input.stepRunId)
    if (run?.accountId !== input.accountId) return []
    return this.outputs.filter((item) => item.stepRunId === input.stepRunId).map((item) => {
      const updated: ScriptStepRunOutput = {
        ...item,
        ...(input.appliedVersions?.[item.documentId]
          ? { appliedVersion: input.appliedVersions[item.documentId] }
          : {}),
        status: input.status,
      }
      const index = this.outputs.findIndex((candidate) => candidate.id === item.id)
      if (index >= 0) this.outputs[index] = updated
      return updated
    })
  }

  async appendMessage(input: Parameters<ScreenwritingRuntimeRepository['appendMessage']>[0]) {
    const sequence = this.messages.filter((item) => item.sessionId === input.sessionId).length + 1
    const item: ScriptSessionMessage = {
      accountId: input.accountId,
      ...(input.authoredByUserId ? { authoredByUserId: input.authoredByUserId } : {}),
      body: storedScriptMessageBody(input.body),
      createdAt: input.timestamp,
      id: input.id,
      kind: input.kind,
      role: input.role,
      sequence,
      sessionId: input.sessionId,
      ...(input.stepRunId ? { stepRunId: input.stepRunId } : {}),
    }
    this.messages.push(item)
    return item
  }

  async findMessage(accountId: string, scriptId: string, messageId: string) {
    const message = this.messages.find(item => item.id === messageId && item.accountId === accountId)
    const session = message ? this.sessions.get(message.sessionId) : undefined
    return message && session?.accountId === accountId && session.scriptId === scriptId ? structuredClone(message) : undefined
  }

  async listMessages(input: Parameters<ScreenwritingRuntimeRepository['listMessages']>[0]) {
    const cursor = input.cursor ? Number(input.cursor) : undefined
    const rows = this.messages
      .filter((item) => item.accountId === input.accountId && item.sessionId === input.sessionId
        && (cursor === undefined || item.sequence < cursor))
      .sort((left, right) => right.sequence - left.sequence)
    const items = rows.slice(0, input.limit)
    const last = items.at(-1)
    return {
      items,
      ...(rows.length > input.limit && last ? { nextCursor: String(last.sequence) } : {}),
    }
  }

  async appendEvent(input: Parameters<ScreenwritingRuntimeRepository['appendEvent']>[0]) {
    const item: ScriptRunEvent = {
      createdAt: input.timestamp,
      id: input.id,
      payload: input.payload,
      scriptId: input.scriptId,
      sequence: this.events.filter((event) => event.scriptId === input.scriptId).length + 1,
      type: input.type,
    }
    this.events.push(item)
    this.eventBus?.publish(item)
    return item
  }

  async probeEvents(accountId: string, scriptId: string) {
    if (!(await this.listStageRuns(accountId, scriptId)).length) return undefined
    const lastSequence = Math.max(0, ...this.events.filter(event => event.scriptId === scriptId).map(event => event.sequence))
    return { stream: { lastSequence, replayFloor: 0, epoch: 'fake-epoch' } }
  }

  async listEvents(accountId: string, scriptId: string, sinceSequence: number, limit = 100) {
    const owned = await this.listStageRuns(accountId, scriptId)
    return owned.length > 0 ? this.events.filter((event) => event.scriptId === scriptId && event.sequence > sinceSequence)
      .sort((a, b) => a.sequence - b.sequence).slice(0, Math.max(1, Math.min(201, limit))) : []
  }
}
