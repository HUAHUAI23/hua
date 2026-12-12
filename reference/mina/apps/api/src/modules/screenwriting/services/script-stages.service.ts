import { isPromptDetailsVisible } from '@mina/contracts/modules/market'
import { aiFailureRecovery } from '@mina/contracts/schemas/model-call'
import { knownModelFailure } from '../../../lib/ai/model-errors'
import type {
ScriptStageDecision,ScriptStageOperationGuard,ReopenScriptStageInput,PreviewReopenScriptStageInput,ScriptReopenPreview,
ScriptAttachmentRef,ScriptAttachment,ScriptSessionMessageBody,
PlaybookStage,PlaybookStep,
ScriptAutoWrite,ScriptDocument,ScriptStageRun,ScriptStageChecksResponse,ScriptRevalidateRequest,ScriptRollbackPreviewRequest,ScriptRollbackRequest
} from '@mina/contracts/modules/screenwriting'
import { SCRIPT_EPISODES_MAX,ScriptStageOperationGuardSchema,followedScriptStage,scriptDeliveryStage,scriptStageDocumentSlots,scriptStepContext,scriptStepIdentity,scriptTimelineSources,scriptUpstreamGate } from '@mina/contracts/modules/screenwriting'

import { appLogger } from '../../../lib/logger/logger'
import { HttpError } from '../../../lib/http/http-error'
import type { ResolvedScriptPlaybook } from '../capability/playbook-resolution'
import { resolveScriptPlaybook, stageReadinessIssues } from '../capability/playbook-resolution'
import type { ScriptStepNote } from '../engine/step-notes'
import { PendingWork } from '../../../lib/process/pending-work'
import type { ScriptCheckpointCommitter } from '../checkpoint-committer'
import type { ScriptStepTarget } from '../engine/step-runner'
import { ScriptStepRunner,scriptFailureCode,scriptStepContractCodes } from '../engine/step-runner'
import { SCRIPT_STEP_LEASE_MS, cancelLocalScriptStep } from '../engine/execution-lease'
import {
confirmScriptCheckpoint,reopenScriptStage,
reviseScriptCheckpoint,
rollbackScriptCheckpoint,
ScriptStageMachineError,
startScriptStage,
submitScriptStageGate,
type ScriptStageMachineState
} from '../engine/stage-machine'
import type { ScreenwritingRuntimeRepository } from '../runtime.repository'
import type { ScriptStageRunRecord } from '../runtime.repository'
import type { ScreenwritingRepository,ScriptRecord } from '../screenwriting.repository'
import { ScriptDocumentsService } from './script-documents.service'
import { ScriptsService } from './scripts.service'
import { checkHash } from '../validation/core'
import { scriptBasisByTarget } from '../revision-basis'
import { inCheckpointScope } from '../checkpoint-snapshots'
import { scriptValidationContext,scriptValidationSnapshot,scriptValidationSnapshotDocuments,scriptValidationSnapshotMatches } from '../validation/runtime'
import { evaluateScriptCheckpoint } from '../validation/checkpoint'
import type { ScriptStageOperations,ScriptStageOperationScope } from '../stage-operations'
import { prepareScriptReopenPreview } from '../reopen-preview'
import { resolveExplicitScriptContext } from '../explicit-context'
import { authorEditedPassages } from '../engine/author-edits'
import type { ScriptAttachmentService } from '../script-attachments'
import { scriptAttachmentIdentities, storedScriptAttachments } from '../script-attachment-storage'
import { attachmentTextNotFound } from '../../media/attachment-text.repository'
import type { ScriptMarketTrials } from './market-methods.port'

type ReopenInput = Omit<ReopenScriptStageInput, keyof ScriptStageOperationGuard | 'previewFingerprint'>
  & Partial<ScriptStageOperationGuard> & { previewFingerprint?: string; accountId: string; userId?: string; scriptId: string; stage: number }

const nowIso = (): string => new Date().toISOString()
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`
const sameMethodPackage = (runId: string | undefined, latestId: string | undefined): boolean =>
  Boolean(runId && latestId && runId === latestId)
/** Auto-continuing stages this process is running, so one stage never runs two chains here. */
const autoChains = new Map<string, Promise<void>>()
const autoChainWork = new PendingWork()
/** Resolves when every auto-continuing chain this process started has stopped (tests, shutdown). */
export const drainScriptAutoContinuations = (): Promise<void> => autoChainWork.settled()
const withoutGenerated = <T extends { generated?: boolean | undefined } | undefined>(scope: T) => {
  if (!scope) return scope
  const { generated: _generated, ...rest } = scope
  return rest
}
/** Each process names itself so a worker can tell its own auto-write lease from another replica's. */
const AUTO_WRITE_WORKER = `script_worker_${crypto.randomUUID()}`
/**
 * Auto-write timing. `retryDelaysMs`: the wait before each automatic retry of a transient failure;
 * the run pauses once they are used up. `pollMs`: how often a waiting worker checks for a stop.
 * Mutable only so tests can shorten the waits.
 */
export const scriptAutoWriteTiming = { retryDelaysMs: [10_000, 30_000, 60_000, 120_000, 300_000], pollMs: 5_000 }
/** A worker that has not written its heartbeat for this long is gone; another one takes its auto-write over. */
export const SCRIPT_AUTO_WRITE_LEASE_MS = 3 * 60_000
const AUTO_WRITE_HEARTBEAT_MS = 30_000
/** Failures that mean "try again" even before a model was called: the state moved under the worker. */
const AUTO_WRITE_RETRYABLE_CONFLICTS = new Set(['SCRIPT_STAGE_STATE_CONFLICT', 'SCRIPT_GENERATION_ROUND_STALE', 'SCRIPT_STEP_ALREADY_RUNNING',
  'SCRIPT_REQUEST_CONFLICT', 'SCRIPT_STEP_LEASE_LOST', 'SCRIPT_STEP_INTERRUPTED'])
/** How many earlier requests of a step are read back at most. */
const STEP_NOTE_HISTORY_LIMIT = 50
export interface ScriptPlaybookProvider {
  resolve(accountId: string, script: ScriptRecord): Promise<ResolvedScriptPlaybook>
  resolveIfChanged?(accountId: string, script: ScriptRecord, pinned: ResolvedScriptPlaybook): Promise<ResolvedScriptPlaybook | undefined>
}

export class BuiltinScriptPlaybookProvider implements ScriptPlaybookProvider {
  async resolve(_accountId: string, script: ScriptRecord) {
    return resolveScriptPlaybook(script.locale)
  }
}

// Headings and anchors only. `placeholder` states the section's machine-readable
// shape for the model that writes it; pasting it into the document would make an
// empty deliverable look written and would be handed to the reader as prose.
const machineFromRun = (run: ScriptStageRun, totalEpisodes?: number): ScriptStageMachineState => ({
  attempt: run.attempt,
  ...(run.cursorFrom ? { cursorFrom: run.cursorFrom } : {}),
  ...(run.cursorTo ? { cursorTo: run.cursorTo } : {}),
  ...(run.pendingStepRunId ? { pendingStepRunId: run.pendingStepRunId } : {}),
  ...(run.reopenedFromVersion ? { reopenedFromVersion: run.reopenedFromVersion } : {}),
  stage: run.stage,
  status: run.status,
  step: run.step,
  ...(totalEpisodes ? { totalEpisodes } : {}),
  violations: [],
})

export class ScriptStagesService {
  constructor(
    private readonly repository: ScreenwritingRepository,
    private readonly runtime: ScreenwritingRuntimeRepository,
    private readonly documents: ScriptDocumentsService,
    private readonly scripts: ScriptsService,
    private readonly runner: ScriptStepRunner,
    private readonly playbooks: ScriptPlaybookProvider = new BuiltinScriptPlaybookProvider(),
    private readonly checkpointCommitter?: ScriptCheckpointCommitter,
    private readonly operations?: ScriptStageOperations,
    private readonly cast?: { syncStep?(accountId: string, scriptId: string, stepRunId: string, reason?: 'stage_result' | 'intermediate'): Promise<void>; tick?(): Promise<void> },
    private readonly attachments?: ScriptAttachmentService,
    /** The creative market's trial gate: trial scripts run only their trial stages, a turn per step. */
    private readonly marketTrials?: ScriptMarketTrials,
  ) {}

  private scoped(scope: ScriptStageOperationScope) {
    return new ScriptStagesService(scope.repository, scope.runtime, new ScriptDocumentsService(scope.repository),
      new ScriptsService(scope.repository, scope.runtime), this.runner, scope.playbooks, scope.committer, undefined, this.cast, this.attachments, this.marketTrials)
  }

  #trialGate(): ScriptMarketTrials {
    if (!this.marketTrials) throw new HttpError(409, 'MARKET_TRIAL_UNAVAILABLE', { fallbackMessage: 'This package cannot be tried right now.', messageKey: 'api_error_market_trial_unavailable' })
    return this.marketTrials
  }

  listStageRuns(accountId: string, scriptId: string) {
    return this.runtime.listStageRuns(accountId, scriptId)
  }

  async canViewStepProcess(accountId: string, scriptId: string, stepRunId: string, isAdmin: boolean) {
    const run = await this.runtime.findStepRun(accountId, scriptId, stepRunId)
    if (!run) throw new HttpError(404, 'SCRIPT_STEP_RUN_NOT_FOUND', { fallbackMessage: 'Script step run not found.' })
    return isAdmin || isPromptDetailsVisible(run.promptSource)
  }

  async stepRun(accountId: string, scriptId: string, stepRunId: string) {
    const run = await this.runtime.findStepRun(accountId, scriptId, stepRunId)
    if (!run) throw new HttpError(404, 'SCRIPT_STEP_RUN_NOT_FOUND', { fallbackMessage: 'Script step run not found.' })
    return run
  }

  async outputs(accountId: string, scriptId: string, stepRunId: string) {
    if (!await this.runtime.findStepRun(accountId, scriptId, stepRunId)) {
      throw new HttpError(404, 'SCRIPT_STEP_RUN_NOT_FOUND', { fallbackMessage: 'Script step run not found.' })
    }
    return this.runtime.listStepOutputs(accountId, stepRunId)
  }

  async cancelStep(accountId: string, scriptId: string, stepRunId: string) {
    const run = await this.runtime.findStepRun(accountId, scriptId, stepRunId)
    if (!run) throw new HttpError(404, 'SCRIPT_STEP_RUN_NOT_FOUND', { fallbackMessage: 'Script step run not found.' })
    if (run.status === 'running' && run.generationRoundId) {
      const timestamp = nowIso()
      const cancelled = await this.runtime.failStepRun({ accountId, stepRunId, stageRunId: run.stageRunId,
        roundId: run.generationRoundId, errorCode: 'SCRIPT_STEP_CANCELLED', errorMessage: 'Cancelled by the author.',
        latencyMs: Math.max(0, Date.now() - new Date(run.startedAt).getTime()), timestamp })
      if (cancelled) {
        cancelLocalScriptStep(`${accountId}:${stepRunId}`)
        await this.runtime.appendEvent({ accountId, scriptId, id: createId('script_event'), timestamp,
          type: 'step.interrupted', payload: { stepRunId, code: 'SCRIPT_STEP_CANCELLED' } })
      }
    }
    return (await this.runtime.findStepRun(accountId, scriptId, stepRunId))!
  }

  async reconcileStepRuns(staleBefore = new Date(Date.now() - SCRIPT_STEP_LEASE_MS).toISOString()) {
    const timestamp = nowIso()
    const interrupted = await this.runtime.reconcileInterruptedStepRuns({ staleBefore, timestamp })
    // A chain that died with its process leaves its marker behind; the author can run the next step again.
    await this.runtime.clearStaleAutoContinue({ staleBefore, timestamp })
    // Auto-write outlives its worker: a run whose worker went silent is picked up here, not dropped.
    await this.resumeAutoWrites().catch((error: unknown) => appLogger.warn({ err: error, module: 'screenwriting' }, 'Resuming auto-write failed.'))
    for (const item of interrupted) {
      const recovered = await this.runner.recoverCandidate({ accountId: item.accountId, scriptId: item.scriptId, stage: item.stage })
      if (recovered) continue
      if (item.sessionId) await this.runtime.appendMessage({
        accountId: item.accountId,
        body: {
          code: 'SCRIPT_STEP_INTERRUPTED',
          text: 'The previous step was interrupted and can be run again.',
          type: 'system',
        },
        id: createId('script_message'),
        kind: 'system',
        role: 'system',
        sessionId: item.sessionId,
        stepRunId: item.stepRunId,
        timestamp,
      })
      await this.runtime.appendEvent({
        accountId: item.accountId,
        id: createId('script_event'),
        payload: { stage: item.stage, step: item.step, stepRunId: item.stepRunId },
        scriptId: item.scriptId,
        timestamp,
        type: 'step.interrupted',
      })
    }
    await this.cast?.tick?.()
    return interrupted.length
  }

  async start(accountId: string, scriptId: string, stageNumber: number): Promise<ScriptStageRun> {
    const script = await this.scripts.get(accountId, scriptId)
    if (script.marketTrialListingId) await this.#trialGate().assertStage(script.marketTrialListingId, stageNumber)
    const current = await this.runtime.findStageRun(accountId, scriptId, stageNumber)
    if (current && current.status !== 'idle') {
      const pinned = current.playbookSnapshot ?? await this.playbooks.resolve(accountId, script)
      const definition = this.definition(pinned, stageNumber)
      await this.ensureDocuments(accountId, script, definition, machineFromRun(current, script.totalEpisodes))
      return current
    }
    const playbook = current?.playbookSnapshot ?? await this.playbooks.resolve(accountId, script)
    const definition = this.definition(playbook, stageNumber)
    const machine = this.machine(() => startScriptStage({
      ...(current ? { current: machineFromRun(current, script.totalEpisodes) } : {}),
      stage: definition,
      ...(script.totalEpisodes ? { totalEpisodes: script.totalEpisodes } : {}),
      upstreamReady: true,
    }))
    const timestamp = nowIso()
    const session = await this.runtime.ensureSession({
      accountId, id: createId('script_session'), scriptId, stage: stageNumber, timestamp,
    })
    const resolvedPlaybookId = 'playbookId' in playbook && typeof playbook.playbookId === 'string' ? playbook.playbookId : undefined
    const stagePlaybookId: string | undefined = current?.playbookId ?? script.playbookId
      ?? (!current ? resolvedPlaybookId : undefined)
    let run: ScriptStageRunRecord
    try {
      run = await this.runtime.createStageRun({
        accountId,
        ...(machine.cursorFrom ? { cursorFrom: machine.cursorFrom } : {}),
        ...(machine.cursorTo ? { cursorTo: machine.cursorTo } : {}),
        id: createId('script_stage_run'),
        ...(stagePlaybookId ? { playbookId: stagePlaybookId } : {}),
        playbookSnapshot: playbook,
        playbookVersionTag: playbook.fingerprint,
        scriptId,
        sessionId: session.id,
        stage: stageNumber,
        status: machine.status,
        timestamp,
      })
    } catch (error) {
      if (error instanceof Error && error.message === 'SCRIPT_METHOD_CHANGED_DURING_START') {
        throw new HttpError(409, 'SCRIPT_METHOD_CHANGED_DURING_START', {
          fallbackMessage: 'The script method changed while this stage was opening. Reload the script and try again.',
          messageKey: 'api_error_script_method_changed_during_start',
        })
      }
      throw error
    }
    // Persist the method binding and stage run before materializing documents:
    // a concurrent pre-run method change must not seed slots from the stale choice.
    await this.ensureDocuments(accountId, script, definition, machine)
    await this.runtime.appendEvent({
      accountId, id: createId('script_event'), payload: { stage: stageNumber }, scriptId, timestamp,
      type: machine.status === 'awaiting_gate' ? 'stage.gate_required' : 'stage.started',
    })
    const zh = script.locale === 'zh-Hans'
    const title = definition.title
    const outputs = definition.deliverable.map(item => item.title).join(zh ? '、' : ', ')
    const opening = definition.openingMessage?.trim() || (zh
      ? `这一阶段完成「${title}」${outputs ? `，产出${outputs}` : ''}。你可以在下方输入想法或创作要求并发送，也可以点击“运行”从当前步骤开始。`
      : `This stage develops ${title}${outputs ? ` and produces ${outputs}` : ''}. Send your ideas or requests below, or click Run to begin the current step.`)
    await this.runtime.appendMessage({
      accountId,
      body: { code: 'SCRIPT_STAGE_OPENING', type: 'system', text: [opening,
        ...(machine.status === 'awaiting_gate' ? [zh ? '开始创作前，请先在下方确认总集数。' : 'Before writing, confirm the total episode count below.'] : []),
      ].join('\n\n') },
      id: createId('script_message'),
      kind: 'system',
      role: 'system',
      sessionId: session.id,
      timestamp,
    })
    if (machine.status === 'awaiting_gate') await this.runtime.appendMessage({
      accountId, id: createId('script_message'), sessionId: session.id, timestamp,
      body: { state: 'required', type: 'gate' }, kind: 'gate', role: 'system',
    })
    return run
  }

  async submitGate(input: {
    accountId: string
    scriptId: string
    stage: number
    totalEpisodes: number
  }): Promise<ScriptStageRun> {
    const [script, run] = await Promise.all([
      this.scripts.get(input.accountId, input.scriptId),
      this.requireRun(input.accountId, input.scriptId, input.stage),
    ])
    const playbook = await this.playbookForRun(input.accountId, script, run)
    const definition = this.definition(playbook, input.stage)
    const machine = this.machine(() => submitScriptStageGate({
      stage: definition,
      state: machineFromRun(run, script.totalEpisodes),
      totalEpisodes: input.totalEpisodes,
    }))
    await this.repository.updateScript({
      accountId: input.accountId,
      scriptId: input.scriptId,
      timestamp: nowIso(),
      totalEpisodes: input.totalEpisodes,
    })
    const updatedScript = await this.scripts.get(input.accountId, input.scriptId)
    await this.scripts.materializeEpisodes(input.accountId, input.scriptId)
    await this.ensureDocuments(input.accountId, updatedScript, definition, machine)
    const persisted = await this.persist(input.accountId, input.scriptId, machine)
    if (persisted.sessionId) await this.runtime.appendMessage({
      accountId: input.accountId,
      body: { state: 'answered', totalEpisodes: input.totalEpisodes, type: 'gate' },
      id: createId('script_message'),
      kind: 'gate',
      role: 'user',
      sessionId: persisted.sessionId,
      timestamp: nowIso(),
    })
    return persisted
  }

  async runStep(input: {
    /** Set by the server's own auto-continuation, which schedules the next step itself. */
    chained?: boolean
    /** The author starts an episode before the stage it follows has adopted it. */
    proceedWithoutUpstream?: boolean
    /** Run by auto-write: no per-step reply or adoption notice, one summary when the run ends. */
    autoWrite?: boolean
    generationKey?: string
    attachments?: ScriptAttachmentRef[]
    requestId?: string
    expectedStateRevision?: number
    accountId: string
    note?: string
    scriptId: string
    stage: number
  }) {
    const [script, initialStageRun] = await Promise.all([
      this.scripts.get(input.accountId, input.scriptId),
      this.requireRun(input.accountId, input.scriptId, input.stage),
    ])
    let stageRun = initialStageRun
    // While auto-write runs, the stage is its; the author stops it first.
    if (!input.autoWrite && stageRun.autoWrite?.status === 'running') throw this.autoWriteActive()
    if (script.marketTrialListingId) await this.#trialGate().takeTurn(input.accountId, script.marketTrialListingId, { stage: input.stage })
    if (input.expectedStateRevision !== undefined && input.expectedStateRevision !== stageRun.stateRevision) {
      throw this.mapMachineError(new Error('SCRIPT_STAGE_STATE_CONFLICT'))
    }
    let prepared: Awaited<ReturnType<ScriptAttachmentService['prepare']>> | undefined
    try {
      if (input.attachments?.length && !this.attachments) throw new HttpError(503, 'SCRIPT_ATTACHMENTS_UNAVAILABLE', { fallbackMessage: '附件服务暂不可用。' })
      prepared = input.attachments?.length ? await this.attachments!.prepare(input.accountId, input.attachments) : undefined
    } catch (error) {
      if (stageRun.status === 'running' && stageRun.pendingStepRunId) await this.runtime.restoreFailedRevision({
        accountId: input.accountId, scriptId: input.scriptId, stage: input.stage, baseStepRunId: stageRun.pendingStepRunId,
        expectedStartRevision: stageRun.stateRevision ?? 1, timestamp: nowIso(),
      })
      throw error
    }
    if (stageRun.status === 'awaiting_checkpoint' && !stageRun.pendingStepRunId) {
      const recovered = await this.runner.recoverCandidate(input)
      if (recovered) return { stageRun: recovered, generation: (await this.runtime.validation.read(input.accountId, stageRun.id)).round!.lastGeneration! }
    }
    const resolvedStage = await this.resolveStagePlaybook(input.accountId, script, stageRun)
    stageRun = resolvedStage.stageRun
    const playbook = resolvedStage.playbook
    let expectedStateRevision = resolvedStage.repinned ? stageRun.stateRevision : input.expectedStateRevision
    const definition = this.definition(playbook, input.stage)
    // A batch opened before episodes were written one at a time narrows to its first episode while
    // nothing of it has been written; a batch already under way finishes as it started.
    if (definition.episodic && stageRun.status === 'running' && !stageRun.pendingStepRunId && stageRun.cursorFrom && stageRun.cursorTo
      && stageRun.cursorTo > stageRun.cursorFrom && stageRun.step === (stageRun.cursorFrom === 1 ? 1 : definition.episodic.resumeStep)) {
      stageRun = { ...stageRun, ...await this.persistUpdate({ accountId: input.accountId, scriptId: script.id, stage: input.stage,
        cursorTo: stageRun.cursorFrom, expectedStateRevision: stageRun.stateRevision ?? 1, timestamp: nowIso() }) }
      expectedStateRevision = stageRun.stateRevision
    }
    const step = definition.steps.find((item) => item.no === stageRun.step)
    if (!step) throw new HttpError(409, 'SCRIPT_STEP_UNKNOWN', { fallbackMessage: 'The current script step is invalid.' })
    this.assertStepReady(playbook, input.stage, step.no)
    // A stage that follows another one starts an episode once that stage has adopted it, unless the author goes ahead.
    if (!input.chained && !input.proceedWithoutUpstream) await this.assertUpstreamAdopted(input.accountId, script.id, playbook, definition, stageRun)
    // A complete rollback can remove documents first created after its target.
    // Recreate declared empty slots before resolving the next generation input.
    if (stageRun.status === 'running') await this.ensureDocuments(input.accountId, script, definition, stageRun)
    const revisionBaseStepRunId = stageRun.status === 'running' ? stageRun.pendingStepRunId : undefined
    const revisionBase = revisionBaseStepRunId
      ? await this.revisionDraftContents(input.accountId, input.scriptId, revisionBaseStepRunId)
      : { contents: new Map<string, string>(), authorEdits: new Map<string, string[]>() }
    const revisionBaseContents = revisionBase.contents
    let targets = (await this.resolveTargets(input.accountId, script, stageRun, step.writes, revisionBaseContents))
      .map(target => { const edits = revisionBase.authorEdits.get(target.documentId); return edits ? { ...target, authorEdits: edits } : target })
    let inputCheckpointId: string | undefined
    if (this.checkpointCommitter) {
      const allTargets = await this.resolveTargets(input.accountId, script, stageRun, definition.steps.flatMap((item) => item.writes), new Map())
      const inputCheckpoint = await this.checkpointCommitter.ensureBaseline({ accountId: input.accountId, scriptId: input.scriptId, stage: input.stage,
        expectedStateRevision: expectedStateRevision ?? stageRun.stateRevision ?? 1,
        ownedDocumentIds: [...new Set(allTargets.map((target) => target.documentId))], timestamp: nowIso() }).catch((error: unknown) => { throw this.mapCheckpointError(error) })
      inputCheckpointId = inputCheckpoint.id
    }
    const context = await this.resolveStepContext({ accountId: input.accountId, script, playbook, definition, step, run: stageRun, targets })
    const { documents, readSections, upstream } = context
    targets = context.targets
    if (!upstream.trim() && !input.note?.trim() && !prepared?.items.length && !readSections.some(section => section.content.trim()) && !targets.some(target => target.content.trim())) {
      throw new HttpError(409, 'SCRIPT_CREATIVE_MATERIAL_REQUIRED', { fallbackMessage: '请先补充创作素材或采用已有稿件，再开始这一步。' })
    }
    // Read before this turn's note is stored, so the history never repeats the current request.
    const priorNotes = await this.stepNoteHistory(input.accountId, script.id, stageRun, input.note)
    if ((input.note || prepared?.items.length) && stageRun.sessionId) {
      await this.appendUserNoteOnce(input.accountId, stageRun.sessionId, input.note ?? '', prepared?.items, {
        stage: stageRun.stage, step: stageRun.step, generated: true,
        ...(stageRun.cursorFrom !== undefined ? { cursorFrom: stageRun.cursorFrom } : {}),
        ...(stageRun.cursorTo !== undefined ? { cursorTo: stageRun.cursorTo } : {}),
        ...(input.requestId ? { requestId: input.requestId } : {}),
        ...(inputCheckpointId ? { checkpointId: inputCheckpointId } : {}),
      })
    }
    let result: Awaited<ReturnType<ScriptStepRunner['run']>>
    let revisionOwner: { stepRunId: string; roundId: string } | undefined
    try {
      result = await this.runner.run({
        ...(input.generationKey ? { generationKey: input.generationKey } : {}),
        onAttemptClaimed: (owner) => { revisionOwner = owner },
        ...(input.requestId ? { requestId: input.requestId } : {}),
        ...(expectedStateRevision !== undefined ? { expectedStateRevision } : {}),
        documentVersions: Object.fromEntries(documents.map((document) => [document.id, document.version])),
        inputRefs: context.inputRefs,
        basisRefs: context.basisRefs,
        contextSources: context.contextSources,
        accountId: input.accountId,
        ...(prepared ? { attachments: prepared.items, images: prepared.images } : {}),
        playbook,
        ...(revisionBaseContents.size ? { proposalBaseContents: revisionBaseContents } : {}),
        readSections,
        ...(context.misses.length ? { contextMisses: context.misses } : {}),
        relatedDocuments: context.relatedDocuments,
        script,
        stageRun,
        targets,
        upstream,
        ...(input.note ? { userNotes: input.note } : {}),
        ...(priorNotes.length ? { priorNotes } : {}),
        ...(input.autoWrite ? { quiet: true } : {}),
      })
    } catch (error) {
      if (revisionBaseStepRunId) await this.runtime.restoreFailedRevision({
        accountId: input.accountId, scriptId: input.scriptId, stage: input.stage, baseStepRunId: revisionBaseStepRunId,
        expectedStartRevision: stageRun.stateRevision ?? 1, ...(revisionOwner ? { owner: revisionOwner } : {}), timestamp: nowIso(),
      })
      throw this.mapMachineError(error)
    }
    const completedStepRunId = result.stageRun.pendingStepRunId
    // Delivery is durable before optional indexing starts. Do not hold the step,
    // checkpoint or next creative call open for a character-model response.
    // The scheduler picks up successful steps missed by a process restart.
    // Only the stage's final step integrates its result; earlier steps are plans and analyses, so
    // they are marked skipped instead of spending a call on them.
    if (completedStepRunId) void this.cast?.syncStep?.(input.accountId, script.id, completedStepRunId,
      step.no === definition.steps.at(-1)?.no ? 'stage_result' : 'intermediate').catch(() => undefined)
    if (step.checkpoint !== 'required' && result.stageRun.status === 'running' && result.stageRun.pendingStepRunId) {
      const committed = {
        ...result,
        stageRun: await this.commitCheckpoint(input.accountId, script, result.stageRun, definition, true),
      }
      if (committed.stageRun.sessionId && !input.autoWrite) await this.runtime.appendMessage({ accountId: input.accountId, sessionId: committed.stageRun.sessionId,
        id: createId('script_message'), kind: 'system', role: 'system', stepRunId: completedStepRunId!, timestamp: nowIso(),
        body: { type: 'system', code: 'SCRIPT_STEP_AUTO_ADOPTED', params: { step: step.no, title: step.title },
          text: `Step ${step.no}, “${step.title}”, was adopted automatically.` } })
      // The next step runs on the server, whether or not the author keeps this page open.
      if (!input.chained && committed.stageRun.status === 'running') this.continueAutomatically(input.accountId, script.id, input.stage)
      return committed
    }
    return result
  }

  /**
   * Runs the stage's next steps one after another for as long as each one
   * adopts itself. It stops at a step that waits for the author, at a failure,
   * at the end of the stage, or when the author stops it from any window.
   */
  private continueAutomatically(accountId: string, scriptId: string, stage: number) {
    const key = `${accountId}:${scriptId}:${stage}`
    if (autoChains.has(key)) return
    const chain = (async () => {
      const changed = (value: boolean) => this.runtime.appendEvent({ accountId, scriptId, id: createId('script_event'), timestamp: nowIso(),
        type: 'stage.auto_continue', payload: { stage, active: value } })
      await this.runtime.setAutoContinue({ accountId, scriptId, stage, value: true, timestamp: nowIso() })
      await changed(true)
      try {
        for (let steps = 0; steps < 100; steps += 1) {
          const run = await this.runtime.findStageRunStatus(accountId, scriptId, stage)
          if (!run || run.status !== 'running' || !run.autoContinue || run.pendingStepRunId) break
          const result = await this.runStep({ accountId, scriptId, stage, chained: true })
          if (result.stageRun.status !== 'running') break
        }
      } catch (error) {
        appLogger.warn({ err: error, module: 'screenwriting', scriptId, stage }, 'Automatic continuation stopped on a failed step.')
      } finally {
        autoChains.delete(key)
        await this.runtime.setAutoContinue({ accountId, scriptId, stage, value: false, timestamp: nowIso() }).catch(() => undefined)
        await changed(false).catch(() => undefined)
      }
    })()
    autoChains.set(key, chain)
    autoChainWork.track(chain)
  }

  /** Stops an automatic continuation after its current step; the running step itself is left to finish or be cancelled. */
  async stopAutoContinue(accountId: string, scriptId: string, stage: number): Promise<ScriptStageRun> {
    await this.scripts.get(accountId, scriptId)
    const run = await this.runtime.setAutoContinue({ accountId, scriptId, stage, value: false, timestamp: nowIso() })
    if (!run) throw new HttpError(404, 'SCRIPT_STAGE_RUN_NOT_FOUND', { fallbackMessage: 'Script stage run not found.' })
    await this.runtime.appendEvent({ accountId, scriptId, id: createId('script_event'), timestamp: nowIso(),
      type: 'stage.auto_continue', payload: { stage, active: false } })
    return run
  }

  /**
   * Auto-write (docs/design/script-episode-serial §3): the server writes
   * episode after episode up to `toEpisode`, adopting each one with a review
   * mark. Starting again after a pause continues the same run.
   */
  async startAutoWrite(input: { accountId: string; scriptId: string; stage: number; toEpisode: number; expectedStateRevision?: number }): Promise<ScriptStageRun> {
    const [script, run] = await Promise.all([this.scripts.get(input.accountId, input.scriptId), this.requireRun(input.accountId, input.scriptId, input.stage)])
    if (input.expectedStateRevision !== undefined && run.stateRevision !== input.expectedStateRevision) throw this.mapMachineError(new Error('SCRIPT_STAGE_STATE_CONFLICT'))
    const definition = this.definition(await this.playbookForRun(input.accountId, script, run), input.stage)
    if (!definition.episodic || !script.totalEpisodes || !run.cursorFrom || !['running', 'awaiting_checkpoint'].includes(run.status)) {
      throw new HttpError(409, 'SCRIPT_AUTO_WRITE_UNAVAILABLE', { fallbackMessage: 'Auto-write needs an episode stage that is being written.',
        messageKey: 'api_error_script_auto_write_unavailable' })
    }
    if (script.marketTrialListingId) throw new HttpError(409, 'SCRIPT_AUTO_WRITE_UNAVAILABLE', { fallbackMessage: 'Trial scripts are written a turn at a time.',
      messageKey: 'api_error_script_auto_write_unavailable' })
    const toEpisode = Math.min(Math.max(input.toEpisode, run.cursorFrom), script.totalEpisodes)
    const previous = run.autoWrite
    // Already running: its worker carries on; starting again changes nothing.
    if (previous?.status === 'running') { this.driveAutoWrite(input.accountId, script.id, input.stage); return run }
    const value: ScriptAutoWrite = previous?.status === 'paused'
      ? { from: previous.from, toEpisode, status: 'running', written: previous.written, retries: 0 }
      : { from: run.cursorFrom, toEpisode, status: 'running', written: [], retries: 0 }
    // A fresh heartbeat keeps other replicas from taking the run over before this one claims it.
    const { owner: _owner, ...unowned } = value
    await this.runtime.writeAutoWrite({ accountId: input.accountId, scriptId: script.id, stage: input.stage, value: { ...unowned, heartbeatAt: nowIso() }, timestamp: nowIso() })
    await this.autoWriteEvent(input.accountId, script.id, input.stage, 'running')
    this.driveAutoWrite(input.accountId, script.id, input.stage)
    return this.requireRun(input.accountId, script.id, input.stage)
  }

  /** Stops auto-write after the step under way; a paused run is simply closed. Written episodes stay adopted. */
  async stopAutoWrite(accountId: string, scriptId: string, stage: number): Promise<ScriptStageRun> {
    await this.scripts.get(accountId, scriptId)
    const run = await this.requireRun(accountId, scriptId, stage)
    const state = run.autoWrite && structuredClone(run.autoWrite)
    if (state) {
      await this.runtime.writeAutoWrite({ accountId, scriptId, stage, value: null, timestamp: nowIso() })
      // A running worker posts the summary when it notices; a paused run has none, so it is posted here.
      if (state.status === 'paused') await this.autoWriteSummary(accountId, scriptId, run, state)
      await this.autoWriteEvent(accountId, scriptId, stage, 'stopped')
    }
    return this.requireRun(accountId, scriptId, stage)
  }

  /** Clears the review mark of an episode auto-write adopted. */
  async markReviewed(accountId: string, scriptId: string, documentIds: readonly string[]) {
    await this.scripts.get(accountId, scriptId)
    await this.repository.markAutoAdopted({ accountId, scriptId, documentIds, pending: false })
    await this.runtime.appendEvent({ accountId, scriptId, id: createId('script_event'), timestamp: nowIso(), type: 'document.reviewed', payload: { documentIds: [...documentIds] } })
  }

  /** Picks up auto-writes whose worker went silent, e.g. after a restart. */
  async resumeAutoWrites(staleBefore = new Date(Date.now() - SCRIPT_AUTO_WRITE_LEASE_MS).toISOString()) {
    const stale = await this.runtime.listStaleAutoWrites({ staleBefore, limit: 20 })
    for (const item of stale) this.driveAutoWrite(item.accountId, item.scriptId, item.stage)
    return stale.length
  }

  private autoWriteActive() {
    return new HttpError(409, 'SCRIPT_AUTO_WRITE_ACTIVE', { fallbackMessage: 'Auto-write is running on this stage. Stop it first.',
      messageKey: 'api_error_script_auto_write_active' })
  }

  private autoWriteEvent(accountId: string, scriptId: string, stage: number, status: string) {
    return this.runtime.appendEvent({ accountId, scriptId, id: createId('script_event'), timestamp: nowIso(), type: 'stage.auto_write', payload: { stage, status } })
      .catch(() => undefined)
  }

  /** One line in the session for a whole auto-write run, composed here rather than by a model. */
  private async autoWriteSummary(accountId: string, _scriptId: string, run: Pick<ScriptStageRun, 'sessionId'>, state: ScriptAutoWrite, reason?: string) {
    if (!run.sessionId) return
    const written = state.written
    const first = written[0], last = written.at(-1)
    const pause = reason ?? (state.status === 'paused' ? state.pauseReason : undefined)
    const episode = state.failure?.episodeNumber
    await this.runtime.appendMessage({ accountId, sessionId: run.sessionId, id: createId('script_message'), kind: 'system', role: 'system', timestamp: nowIso(),
      body: { type: 'system', code: 'SCRIPT_AUTO_WRITE_SUMMARY', params: { count: written.length, from: first ?? 0, to: last ?? 0,
        ...(pause ? { reason: pause } : {}), ...(episode ? { episode } : {}), ...(state.failure?.code ? { code: state.failure.code } : {}) },
      text: written.length ? `Auto-write adopted episodes ${first}–${last} for review.${pause ? ` Stopped: ${pause}.` : ''}` : `Auto-write stopped${pause ? `: ${pause}` : ''}.` } })
      .catch(() => undefined)
  }

  /**
   * The auto-write worker. It holds a lease on the run (heartbeat in the row),
   * so one replica writes it at a time and a restart elsewhere takes it over.
   * Each turn reads the stage afresh and does the one thing its state calls
   * for: run the next step, retry a failed one, or adopt a finished episode.
   */
  private driveAutoWrite(accountId: string, scriptId: string, stage: number) {
    const key = `auto_write:${accountId}:${scriptId}:${stage}`
    if (autoChains.has(key)) return
    const owner = `${AUTO_WRITE_WORKER}:${stage}`
    const chain = (async () => {
      const claimed = await this.runtime.claimAutoWrite({ accountId, scriptId, stage, owner, timestamp: nowIso(),
        staleBefore: new Date(Date.now() - SCRIPT_AUTO_WRITE_LEASE_MS).toISOString() })
      if (!claimed) return
      let state: ScriptAutoWrite = claimed
      const save = async (next: ScriptAutoWrite) => {
        state = { ...next, owner, heartbeatAt: nowIso() }
        if (!await this.runtime.writeAutoWrite({ accountId, scriptId, stage, value: state, owner, timestamp: nowIso() })) throw new Error('SCRIPT_AUTO_WRITE_RELEASED')
      }
      // The heartbeat only renews the lease; it never writes progress over a newer state.
      const beat = setInterval(() => { void this.runtime.claimAutoWrite({ accountId, scriptId, stage, owner, timestamp: nowIso(),
        staleBefore: new Date(0).toISOString() }).catch(() => undefined) }, AUTO_WRITE_HEARTBEAT_MS)
      beat.unref?.()
      let ended: 'done' | 'paused' | 'released' = 'released'
      const finish = async (run: ScriptStageRun) => {
        ended = 'done'
        if (!await this.runtime.writeAutoWrite({ accountId, scriptId, stage, value: null, owner, timestamp: nowIso() })) { ended = 'released'; return }
        await this.autoWriteSummary(accountId, scriptId, run, state)
      }
      const pause = async (run: ScriptStageRun, reason: NonNullable<ScriptAutoWrite['pauseReason']>, failure?: ScriptAutoWrite['failure']) => {
        const { retryAt: _retryAt, ...rest } = state
        await save({ ...rest, status: 'paused', pauseReason: reason, ...(failure ? { failure } : {}) })
        ended = 'paused'
        await this.autoWriteSummary(accountId, scriptId, run, state)
      }
      /** Whether the run is no longer this worker's: stopped by the author (then said here, once) or taken over. */
      const released = async (run: ScriptStageRun) => {
        if (run.autoWrite?.status === 'running' && run.autoWrite.owner === owner) return false
        if (!run.autoWrite) await this.autoWriteSummary(accountId, scriptId, run, state, 'stopped')
        return true
      }
      /** Waits out a retry delay, returning false when the run was stopped or taken meanwhile. */
      const wait = async (ms: number) => {
        const until = Date.now() + ms
        while (Date.now() < until) {
          await new Promise(resolve => setTimeout(resolve, Math.min(scriptAutoWriteTiming.pollMs, until - Date.now())))
          const current = (await this.runtime.findStageRunStatus(accountId, scriptId, stage))?.autoWrite
          if (current?.status !== 'running' || current.owner !== owner) return false
        }
        return true
      }
      /** Transient failures retry with backoff; anything else, or a spent budget, pauses the run. */
      const failed = async (run: ScriptStageRun, error: unknown): Promise<boolean> => {
        const round = run.generationRoundId ? (await this.runtime.validation.read(accountId, run.id)).round : undefined
        const task = round?.targetTasks.find(item => item.status === 'failed')
        const code = task?.errorCode?.split(':')[0] ?? (error instanceof HttpError ? error.code : scriptFailureCode(error, 'SCRIPT_AI_STEP_FAILED'))
        const kind = aiFailureRecovery(code)
        const transient = (kind === 'retry' || kind === 'retry_later')
          && (Boolean(task) || AUTO_WRITE_RETRYABLE_CONFLICTS.has(code) || !(error instanceof HttpError) || error.status >= 500)
        const failure = { code, ...((task?.episodeNumber ?? run.cursorFrom) ? { episodeNumber: task?.episodeNumber ?? run.cursorFrom } : {}) }
        if (code === 'SCRIPT_CHECKPOINT_VALIDATION_REQUIRED') { await pause(run, 'validation', failure); return false }
        if (code === 'SCRIPT_EPISODE_UPSTREAM_PENDING') { await pause(run, 'upstream', failure); return false }
        if (!transient || state.retries >= scriptAutoWriteTiming.retryDelaysMs.length) {
          appLogger.warn({ err: error, module: 'screenwriting', scriptId, stage, code }, 'Auto-write paused on a failure.')
          await pause(run, 'failed', failure)
          return false
        }
        const delay = Math.max(scriptAutoWriteTiming.retryDelaysMs[state.retries]!, task?.errorDetails?.retryAfterMs ?? 0)
        await save({ ...state, retries: state.retries + 1, failure, retryAt: new Date(Date.now() + delay).toISOString() })
        await this.autoWriteEvent(accountId, scriptId, stage, 'retrying')
        // A stop during the wait is noticed at the top of the next turn.
        await wait(delay)
        return true
      }
      try {
        await this.autoWriteEvent(accountId, scriptId, stage, 'running')
        for (let turn = 0; turn < 100_000; turn += 1) {
          const run = await this.requireRun(accountId, scriptId, stage)
          if (await released(run)) return
          state = run.autoWrite!
          const script = await this.scripts.get(accountId, scriptId)
          if (run.status === 'stage_done' || (run.cursorFrom ?? 0) > state.toEpisode) { await finish(run); return }
          const playbook = await this.playbookForRun(accountId, script, run)
          const definition = this.definition(playbook, stage)
          try {
            if (run.status === 'running') {
              // A fresh episode waits for the stage it follows, as it would for the author.
              await this.assertUpstreamAdopted(accountId, scriptId, playbook, definition, run)
              await this.runStep({ accountId, scriptId, stage, chained: true, autoWrite: true })
            } else if (run.status === 'awaiting_checkpoint' && !run.pendingStepRunId) {
              // A failed generation round: resume it with its original request, reusing finished targets.
              const round = run.generationRoundId ? (await this.runtime.validation.read(accountId, run.id)).round : undefined
              if (round?.candidate) { await this.runStep({ accountId, scriptId, stage, chained: true, autoWrite: true }); continue }
              const resumed = await this.advance({ accountId, scriptId, stage, autoWrite: true, decision: { decision: 'revise', deferMessage: true,
                notes: round?.userNotes ?? 'Retry the unfinished drafts with the original request.', requestId: createId('auto_write_retry'),
                expectedStateRevision: run.stateRevision ?? 1, expectedPendingStepRunId: null } })
              await this.runStep({ accountId, scriptId, stage, chained: true, autoWrite: true, expectedStateRevision: resumed.stateRevision ?? 1,
                ...(round?.generationKey ? { generationKey: round.generationKey } : {}), ...(round?.userNotes ? { note: round.userNotes } : {}) })
            } else if (run.status === 'awaiting_checkpoint') {
              // A finished draft: adopt it. The last step's adoption completes the episode.
              const final = run.step === definition.steps.at(-1)?.no
              const episodes = (await this.repository.listEpisodes(accountId, scriptId))
                .filter(episode => episode.number >= (run.cursorFrom ?? 0) && episode.number <= (run.cursorTo ?? 0))
              await this.commitCheckpoint(accountId, script, run, definition)
              if (final) {
                const types = new Set(definition.deliverable.map(item => item.docType))
                const adopted = (await this.repository.listDocumentSummaries({ accountId, scriptId }))
                  .filter(document => types.has(document.docType) && episodes.some(episode => episode.id === document.episodeId) && document.finalizedVersion)
                await this.repository.markAutoAdopted({ accountId, scriptId, documentIds: adopted.map(document => document.id), pending: true })
                await save({ ...state, written: [...state.written, ...episodes.map(episode => episode.number).filter(number => !state.written.includes(number))] })
              }
            } else {
              await pause(run, 'blocked')
              return
            }
            if (state.retries) {
              const { failure: _failure, retryAt: _retryAt, ...rest } = state
              await save({ ...rest, retries: 0 })
            }
            await this.autoWriteEvent(accountId, scriptId, stage, 'running')
          } catch (error) {
            // A failure that comes from the author stopping (or another worker taking over) is not one to retry.
            const current = await this.requireRun(accountId, scriptId, stage)
            if (await released(current)) return
            if (!await failed(current, error)) return
          }
        }
      } catch (error) {
        if (error instanceof Error && error.message === 'SCRIPT_AUTO_WRITE_RELEASED'
          && await released(await this.requireRun(accountId, scriptId, stage)).catch(() => true)) return
        appLogger.warn({ err: error, module: 'screenwriting', scriptId, stage }, 'Auto-write worker stopped.')
      } finally {
        clearInterval(beat)
        autoChains.delete(key)
        await this.autoWriteEvent(accountId, scriptId, stage, ended)
      }
    })()
    autoChains.set(key, chain)
    autoChainWork.track(chain)
  }

  /**
   * A stage that follows another one starts an episode once that stage has
   * adopted the episode. Only the first step of a fresh cursor asks: later
   * steps and revisions continue what the author already started.
   */
  private async assertUpstreamAdopted(accountId: string, scriptId: string, playbook: ResolvedScriptPlaybook, definition: PlaybookStage, run: ScriptStageRun) {
    if (!followedScriptStage(playbook.stages, definition)) return
    const [documents, episodes] = await Promise.all([
      this.repository.listDocumentSummaries({ accountId, scriptId }),
      this.repository.listEpisodes(accountId, scriptId),
    ])
    const gate = scriptUpstreamGate({ stages: playbook.stages, stage: definition, run, documents, episodes })
    if (gate) throw new HttpError(409, 'SCRIPT_EPISODE_UPSTREAM_PENDING', {
      fallbackMessage: `Episode ${gate.episodes.join(', ')} has no adopted “${gate.followed.title}” yet.`,
      messageKey: 'api_error_script_episode_upstream_pending', params: { stage: gate.followed.stage, title: gate.followed.title, episodes: gate.episodes.join(', ') },
    })
  }

  /** A step whose method is incomplete waits; the author fixes the method, not the draft. */
  private assertStepReady(playbook: ResolvedScriptPlaybook, stage: number, step: number) {
    const issues = stageReadinessIssues(playbook, stage).filter(issue => issue.split(':')[2] === String(step))
    if (issues.length) throw new HttpError(409, 'SCRIPT_PLAYBOOK_NOT_READY', {
      fallbackMessage: `This step's method is incomplete: ${issues.join(', ')}`,
      messageKey: 'api_error_script_playbook_not_ready', params: { issue: issues[0]!.split(':')[0]!, count: issues.length },
    })
  }

  /**
   * The author's earlier requests to the current step, oldest first: only those
   * on the version line the current text grew from, so a request made on a
   * branch the author rolled back no longer applies.
   */
  private async stepNoteHistory(accountId: string, scriptId: string, run: ScriptStageRun, currentNote?: string): Promise<ScriptStepNote[]> {
    if (!run.sessionId) return []
    const notes = await this.runtime.listStepNotes({ accountId, sessionId: run.sessionId, step: run.step, limit: STEP_NOTE_HISTORY_LIMIT })
    const chain = this.checkpointCommitter ? await this.checkpointCommitter.chain(accountId, scriptId, run.stage) : undefined
    const lineage = new Set<string>()
    if (chain) {
      const parents = new Map(chain.items.map(item => [item.id, item.parentId]))
      for (let id = chain.headId; id && !lineage.has(id); id = parents.get(id) ?? null) lineage.add(id)
    }
    const kept = notes.flatMap(message => {
      if (message.body.type !== 'text' || !message.body.text.trim()) return []
      const scope = message.body.inputScope
      if (scope?.stage !== undefined && scope.stage !== run.stage) return []
      // Only requests that drove a generation are history; records from before the flag carry their checkpoint.
      if (!(scope?.generated ?? Boolean(scope?.checkpointId))) return []
      if (chain && scope?.checkpointId && !lineage.has(scope.checkpointId)) return []
      // A retry resends the request it repeats; that request is this turn's, not history.
      if (currentNote && message.body.text.trim() === currentNote.trim()) return []
      return [{ text: message.body.text, ...(scope?.cursorFrom ? { cursorFrom: scope.cursorFrom } : {}), ...(scope?.cursorTo ? { cursorTo: scope.cursorTo } : {}) }]
    })
    return kept.reverse()
  }

  /** Silently follows edits to the same bound package when the active step remains compatible. */
  private async resolveStagePlaybook(accountId: string, script: ScriptRecord, run: ScriptStageRunRecord): Promise<{
    playbook: ResolvedScriptPlaybook
    stageRun: ScriptStageRunRecord
    repinned: boolean
  }> {
    const pinned = await this.playbookForRun(accountId, script, run)
    const boundMethodId = run.playbookId ?? script.playbookId
    if (!boundMethodId) return { playbook: pinned, stageRun: run, repinned: false }
    const boundScript = script.playbookId === boundMethodId ? script : { ...script, playbookId: boundMethodId }
    const latest = this.playbooks.resolveIfChanged
      ? await this.playbooks.resolveIfChanged(accountId, boundScript, pinned)
      : await this.playbooks.resolve(accountId, boundScript)
    if (!latest || !sameMethodPackage(boundMethodId, latest.playbookId)) return { playbook: pinned, stageRun: run, repinned: false }
    if (latest.fingerprint === pinned.fingerprint || !this.compatibleStageWorkflow(pinned, latest, run.stage)) {
      return { playbook: pinned, stageRun: run, repinned: false }
    }
    let stateRevision: number
    try {
      stateRevision = await this.runtime.repinPlaybook({ accountId, scriptId: script.id, stage: run.stage,
        expectedStateRevision: run.stateRevision ?? 1, playbookSnapshot: latest,
        playbookVersionTag: latest.fingerprint, timestamp: nowIso() })
    } catch (error) {
      throw this.mapMachineError(error)
    }
    return { playbook: latest, repinned: true, stageRun: {
      ...run, playbookSnapshot: latest, playbookVersionTag: latest.fingerprint, stateRevision,
    } }
  }

  private compatibleStageWorkflow(pinned: ResolvedScriptPlaybook, latest: ResolvedScriptPlaybook, stageNumber: number) {
    const before = pinned.stages.find(item => item.stage === stageNumber)
    const after = latest.stages.find(item => item.stage === stageNumber)
    if (!before || !after || before.steps.length !== after.steps.length) return false
    const shape = (stage: PlaybookStage) => ({
      episodic: stage.episodic ?? null,
      deliverable: stage.deliverable.map(item => ({ docType: item.docType, id: item.id })),
      steps: stage.steps.map(step => ({
        no: step.no,
        identity: scriptStepIdentity(stageNumber, step),
        checkpoint: step.checkpoint,
        writes: step.writes,
      })),
    })
    return JSON.stringify(shape(before)) === JSON.stringify(shape(after))
  }

  async advance(input: {
    accountId: string
    userId?: string
    decision: ScriptStageDecision & Partial<ScriptStageOperationGuard> & { expectedDocumentVersion?: number }
    scriptId: string
    stage: number
    /** Auto-write's own retry; anyone else waits until auto-write stops. */
    autoWrite?: boolean
  }): Promise<ScriptStageRun> {
    if (!input.autoWrite && (await this.runtime.findStageRunStatus(input.accountId, input.scriptId, input.stage))?.autoWrite?.status === 'running') throw this.autoWriteActive()
    if (this.operations) return this.operations.execute({ ...ScriptStageOperationGuardSchema.parse(input.decision), accountId: input.accountId,
      ...(input.userId ? { userId: input.userId } : {}), scriptId: input.scriptId, stage: input.stage, operation: input.decision.decision, payload: input.decision },
      (scope) => this.scoped(scope).advance(input))
    const [script, run] = await Promise.all([
      this.scripts.get(input.accountId, input.scriptId),
      this.requireRun(input.accountId, input.scriptId, input.stage),
    ])
    const playbook = await this.playbookForRun(input.accountId, script, run)
    const definition = this.definition(playbook, input.stage)
    const state = machineFromRun(run, script.totalEpisodes)
    if (input.decision.decision === 'revise') {
      const { notes } = input.decision
      if (run.sessionId && !input.decision.deferMessage) await this.appendUserNoteOnce(input.accountId, run.sessionId, notes, undefined, {
        stage: run.stage, step: run.step,
        ...(run.cursorFrom !== undefined ? { cursorFrom: run.cursorFrom } : {}),
        ...(run.cursorTo !== undefined ? { cursorTo: run.cursorTo } : {}),
      })
      return this.persist(input.accountId, input.scriptId, this.machine(() => reviseScriptCheckpoint(state, notes)))
    }
    if (input.decision.decision === 'rollback') {
      const { documentId, toStep, toVersion } = input.decision
      if (!definition.steps.some((item) => item.no === toStep)) throw new HttpError(409, 'SCRIPT_STAGE_REOPEN_TARGET_INVALID', { fallbackMessage: 'The selected rerun step is not in this method.' })
      const rolledBack = this.machine(() => rollbackScriptCheckpoint({ state, toStep, toVersion }))
      await this.restoreStageDocument({
        accountId: input.accountId,
        definition,
        documentId,
        script,
        state: rolledBack,
        version: toVersion,
        ...(input.userId ? { userId: input.userId } : {}),
        ...(input.decision.expectedDocumentVersion !== undefined ? { expectedDocumentVersion: input.decision.expectedDocumentVersion } : {}),
      })
      await this.rejectOutputs(input.accountId, run)
      await this.runtime.supersedeStepRuns({
        accountId: input.accountId,
        cursorFrom: run.cursorFrom ?? 0,
        stageRunId: run.id,
        step: toStep,
        timestamp: nowIso(),
      })
      const persisted = await this.persist(input.accountId, input.scriptId, rolledBack)
      return persisted
    }
    return this.commitCheckpoint(input.accountId, script, run, definition)
  }

  async checkpointPage(accountId: string, scriptId: string, query: import('@mina/contracts/modules/screenwriting').ScriptCheckpointPageQuery, stage?: number) {
    await this.scripts.get(accountId, scriptId)
    if (!this.checkpointCommitter) return { headId: null, items: [] }
    try { return await this.checkpointCommitter.page(accountId, scriptId, query, stage) }
    catch (error) {
      if (error instanceof Error && error.message === 'SCRIPT_CHECKPOINT_CURSOR_INVALID')
        throw new HttpError(400, 'VALIDATION_FAILED', { fallbackMessage: 'The history cursor is invalid.' })
      throw error
    }
  }

  async checkpointDetail(accountId: string, scriptId: string, id: string) {
    await this.scripts.get(accountId, scriptId)
    const item = await this.checkpointCommitter?.detail(accountId, scriptId, id)
    if (!item) throw new HttpError(404, 'NOT_FOUND', { fallbackMessage: 'Checkpoint was not found.' })
    return { item }
  }

  async previewRollback(accountId: string, userId: string, scriptId: string, stage: number, request: ScriptRollbackPreviewRequest) {
    await this.scripts.get(accountId, scriptId)
    if (!this.checkpointCommitter) throw new HttpError(409, 'SCRIPT_CHECKPOINT_UNAVAILABLE', { fallbackMessage: 'Checkpoint recovery is unavailable for this runtime.' })
    return this.checkpointCommitter.previewRollback({ accountId, userId, scriptId, stage, request, timestamp: nowIso() })
  }
  async rollback(accountId: string, userId: string, scriptId: string, stage: number, request: ScriptRollbackRequest) {
    await this.scripts.get(accountId, scriptId)
    if (!this.checkpointCommitter) throw new HttpError(409, 'SCRIPT_CHECKPOINT_UNAVAILABLE', { fallbackMessage: 'Checkpoint recovery is unavailable for this runtime.' })
    return this.checkpointCommitter.rollback({ accountId, userId, scriptId, stage, request, timestamp: nowIso() })
  }
  async checks(accountId: string, scriptId: string, stage: number, view: 'full' | 'poll' = 'full'): Promise<ScriptStageChecksResponse> {
    const run = await this.runtime.findStageRunStatus(accountId, scriptId, stage)
    if (!run) throw new HttpError(404, 'SCRIPT_STAGE_RUN_NOT_FOUND', { fallbackMessage: 'Script stage run not found.' })
    if (view === 'poll' && run.status === 'running') {
      // No validation/draft read and no inference of validation freshness.
      // A terminal read still computes the original checks and permissions.
      return { detail: 'progress', stageRun: { ...run, allowedActions: [] }, current: null, config: null, round: null, stale: true }
    }
    const state = await this.runtime.validation.read(accountId, run.id)
    const documents = await this.repository.listDocuments({ accountId, scriptId,
      documentIds: [...new Set(state.current?.inputSnapshot.documents.map(item => item.id) ?? [])] })
    let candidates = new Map<string, string>()
    let stale = Boolean(state.current && state.current.configId !== state.config?.id)
    if (run.pendingStepRunId) {
      const outputs = await this.runtime.listStepOutputs(accountId, run.pendingStepRunId)
      try {
        const prepared = await this.documents.prepareStepProposals(accountId, [...new Set(outputs.flatMap((output) => output.proposalId ? [output.proposalId] : []))])
        candidates = new Map(prepared.pending.map((item) => [item.documentId, item.content]))
      } catch { stale = true }
    }
    if (state.current) stale ||= state.current.inputSnapshot.documents.some((snapshot) => {
      const document = documents.find((item) => item.id === snapshot.id)
      return !document || document.version !== snapshot.revision || !scriptValidationSnapshotMatches(snapshot, candidates.get(document.id) ?? document.content)
    })
    const allowedActions: NonNullable<ScriptStageRun['allowedActions']> = run.status === 'awaiting_checkpoint'
      ? ['edit', 'revise', ...(run.pendingStepRunId ? ['revalidate' as const, 'rollback' as const]
        : state.round?.attemptsUsed === 0 && state.current?.inputSnapshot.when === 'before_consume' ? ['revalidate' as const] : [])] : []
    if (run.status === 'awaiting_checkpoint' && !stale && run.pendingStepRunId && state.current?.decision.action === 'ready') allowedActions.push('confirm')
    return { ...state, detail: 'full', stageRun: { ...run, allowedActions }, stale }
  }

  async revalidate(accountId: string, scriptId: string, stage: number, request: ScriptRevalidateRequest) {
    const [script, run] = await Promise.all([this.scripts.get(accountId, scriptId), this.requireRun(accountId, scriptId, stage)])
    if (run.stateRevision !== request.expectedStateRevision) throw new HttpError(409, 'SCRIPT_STAGE_STATE_CONFLICT', { fallbackMessage: 'The stage changed. Refresh before checking again.' })
    const playbook = await this.playbookForRun(accountId, script, run)
    if (!run.pendingStepRunId) throw new HttpError(409, 'SCRIPT_CHECKPOINT_OUTPUTS_MISSING', { fallbackMessage: 'There is no pending draft to confirm.' })
    await this.commitCheckpoint(accountId, script, run, this.definition(playbook, stage), false, true)
    return this.checks(accountId, scriptId, stage)
  }

  async previewReopen(input: PreviewReopenScriptStageInput & { accountId: string; userId: string; scriptId: string; stage: number }): Promise<ScriptReopenPreview> {
    if (!this.operations) throw new HttpError(503, 'SCRIPT_REOPEN_PREVIEW_UNAVAILABLE', { fallbackMessage: 'Stage recovery is unavailable.' })
    return this.operations.inspect(input, (scope) => this.reopenPreviewInScope(input, scope))
  }

  private async reopenPreviewInScope(input: ReopenInput, scope: ScriptStageOperationScope) {
    const guard = ScriptStageOperationGuardSchema.parse(input)
    const target = await this.scoped(scope).prepareReopen(input)
    const source = await scope.reopenSources()
    if (target.run.stateRevision !== guard.expectedStateRevision || (target.run.pendingStepRunId ?? null) !== guard.expectedPendingStepRunId) {
      throw new HttpError(409, 'SCRIPT_STAGE_STATE_CONFLICT', { fallbackMessage: 'The stage changed. Refresh its recovery preview.' })
    }
    if (source.steps.some((step) => step.status === 'running')) throw new HttpError(409, 'SCRIPT_STEP_ALREADY_RUNNING', { fallbackMessage: 'A step is still generating. Wait before reopening.' })
    return prepareScriptReopenPreview(source, { stageRunId: target.run.id, definition: target.definition, step: input.toStep,
      cursorFrom: target.reopened.cursorFrom ?? 0, cursorTo: target.reopened.cursorTo ?? 0,
      ...(target.restore ? { restore: { documentId: target.restore.document.id, version: target.restore.source.version, content: target.restore.source.content } } : {}),
    })
  }

  async reopen(input: ReopenInput): Promise<ScriptStageRun> {
    if ((await this.runtime.findStageRunStatus(input.accountId, input.scriptId, input.stage))?.autoWrite?.status === 'running') throw this.autoWriteActive()
    if (this.operations) return this.operations.execute({ ...ScriptStageOperationGuardSchema.parse(input), accountId: input.accountId,
      ...(input.userId ? { userId: input.userId } : {}), scriptId: input.scriptId, stage: input.stage, operation: 'reopen', payload: input },
      async (scope) => {
        if (input.previewFingerprint && (await this.reopenPreviewInScope(input, scope)).fingerprint !== input.previewFingerprint) {
          throw new HttpError(409, 'SCRIPT_REOPEN_PREVIEW_STALE', { fallbackMessage: 'The affected work changed. Refresh and review the reopening impact again.' })
        }
        return this.scoped(scope).reopen(input)
      })
    const { run, reopened, restore } = await this.prepareReopen(input)
    if (restore) await this.documents.restore({ accountId: input.accountId, documentId: restore.document.id,
      expectedCurrentVersion: restore.document.version, sourceVersion: restore.source.version, ...(input.userId ? { userId: input.userId } : {}) })
    await this.runtime.supersedeStepRuns({
      accountId: input.accountId, cursorFrom: reopened.cursorFrom ?? 0, stageRunId: run.id, step: input.toStep, timestamp: nowIso(),
    })
    const persisted = await this.persist(input.accountId, input.scriptId, reopened)
    await this.repository.updateScript({ accountId: input.accountId, scriptId: input.scriptId, status: 'drafting', timestamp: nowIso() })
    return persisted
  }

  private async prepareReopen(input: ReopenInput) {
    const [script, run] = await Promise.all([
      this.scripts.get(input.accountId, input.scriptId),
      this.requireRun(input.accountId, input.scriptId, input.stage),
    ])
    const state = machineFromRun(run, script.totalEpisodes)
    const playbook = await this.playbookForRun(input.accountId, script, run)
    const definition = this.definition(playbook, input.stage)
    const episodes = definition.episodic
      ? await this.repository.listEpisodes(input.accountId, script.id)
      : []
    const selectedEpisode = input.episodeNumber
      ? episodes.find((item) => item.number === input.episodeNumber)
      : undefined
    if (input.episodeNumber && !selectedEpisode) {
      throw new HttpError(409, 'SCRIPT_EPISODE_NOT_FOUND', {
        fallbackMessage: 'The selected script episode was not found.',
        params: { episodeNumber: input.episodeNumber },
      })
    }
    if (!definition.episodic && input.episodeNumber) {
      throw new HttpError(409, 'SCRIPT_STAGE_REOPEN_TARGET_INVALID', {
        fallbackMessage: 'This stage does not use an episode cursor.',
      })
    }
    if (definition.episodic && run.status !== 'needs_rebase' && !selectedEpisode) {
      throw new HttpError(400, 'SCRIPT_REOPEN_EPISODE_REQUIRED', {
        fallbackMessage: 'Choose the episode to reopen.',
      })
    }
    if (Boolean(input.documentId) !== Boolean(input.toVersion)) {
      throw new HttpError(400, 'SCRIPT_STAGE_REOPEN_TARGET_INVALID', {
        fallbackMessage: 'A document and its version must be selected together.',
      })
    }
    const cursor = this.reopenCursor({
      definition,
      ...(selectedEpisode ? { episodeNumber: selectedEpisode.number } : {}),
      needsRebase: run.status === 'needs_rebase',
      ...(script.totalEpisodes ? { totalEpisodes: script.totalEpisodes } : {}),
    })
    const reopened = this.machine(() => reopenScriptStage({
      state: {
        ...state,
        ...cursor,
      },
      ...(input.notes ? { userNotes: input.notes } : {}),
      toStep: input.toStep,
      ...(input.toVersion ? { toVersion: input.toVersion } : {}),
    }))
    if (!definition.steps.some((item) => item.no === input.toStep)) throw new HttpError(409, 'SCRIPT_STAGE_REOPEN_TARGET_INVALID', { fallbackMessage: 'The selected rerun step is not in this method.' })
    const restore = input.documentId && input.toVersion ? await this.restoreStageDocument({
      accountId: input.accountId, definition, documentId: input.documentId, script, state: reopened, version: input.toVersion,
      ...(input.expectedDocumentVersion !== undefined ? { expectedDocumentVersion: input.expectedDocumentVersion } : {}), dryRun: true,
    }) : undefined
    return { run, definition, reopened, restore }
  }

  async stepConversation(accountId: string, scriptId: string, stepRunId: string) {
    await this.scripts.get(accountId, scriptId)
    const step = await this.runtime.findStepRun(accountId, scriptId, stepRunId)
    if (!step) throw new HttpError(404, 'SCRIPT_STEP_NOT_FOUND', { fallbackMessage: 'Step not found.' })
    return { items: await this.runtime.listStepMessages(accountId, scriptId, stepRunId) }
  }

  async attachmentText(accountId: string, scriptId: string, messageId: string, attachmentIndex: number) {
    await this.scripts.get(accountId, scriptId)
    const message = await this.runtime.findMessage(accountId, scriptId, messageId)
    const item = message?.body.type === 'text' ? message.body.attachments?.[attachmentIndex] : undefined
    if (!item || !this.attachments) throw attachmentTextNotFound()
    return this.attachments.readStored(accountId, item)
  }

  messages(accountId: string, scriptId: string, stage: number, query: { cursor?: string; limit: number }) {
    return this.requireRun(accountId, scriptId, stage).then((run) => {
      if (!run.sessionId) return { items: [] }
      return this.runtime.listMessages({ accountId, sessionId: run.sessionId, ...query })
    })
  }

  steps(accountId: string, scriptId: string, query: { cursor?: string; limit: number; stage?: number }) {
    return this.runtime.listStepRuns({ accountId, scriptId, ...query })
  }

  /** Ownership is enforced by the probe query itself; it reads no history. */
  eventProbe(accountId: string, scriptId: string) {
    return this.runtime.probeEvents(accountId, scriptId)
  }

  events(accountId: string, scriptId: string, sinceSequence: number, limit = 100, streamEpoch?: string, replayFloor?: number) {
    return this.scripts.get(accountId, scriptId).then(() => this.runtime.listEvents(accountId, scriptId, sinceSequence, limit, streamEpoch, replayFloor))
  }

  private async ensureDocuments(accountId: string, script: ScriptRecord, definition: PlaybookStage, cursor?: { cursorFrom?: number | undefined; cursorTo?: number | undefined }) {
    if (script.totalEpisodes && definition.episodic) await this.scripts.materializeEpisodes(accountId, script.id)
    const episodes = (await this.repository.listEpisodes(accountId, script.id)).filter(episode => !definition.episodic
      || episode.number >= (cursor?.cursorFrom ?? 1) && episode.number <= (cursor?.cursorTo ?? cursor?.cursorFrom ?? 1))
    const documents = await this.repository.listDocumentSummaries({ accountId, scriptId: script.id })
    const slots = scriptStageDocumentSlots(definition)
    for (const slot of slots) {
      const writes = definition.steps.flatMap(step => step.writes).filter(write => write.docType === slot.docType && write.ownerStepId === slot.ownerStepId)
      if (!writes.length) continue
      const ownership = slot.ownerStepId ? { ownerStage: definition.stage, ownerStepId: slot.ownerStepId } : {}
      const format = { contentFormat: 'freeform' as const, bodySectionId: slot.id, ...ownership }
      const scopes = [
        ...(writes.some(write => write.scope === 'stage') ? [undefined] : []),
        ...(writes.some(write => write.scope === 'cursor_each') ? episodes : []),
      ]
      for (const episode of scopes) {
        const existing = documents.find(document => document.docType === slot.docType && document.episodeId === episode?.id
          && (slot.docType !== 'step_result' || document.ownerStage === definition.stage && document.ownerStepId === slot.ownerStepId))
        if (existing) {
          if (existing.contentFormat !== format.contentFormat || existing.bodySectionId !== format.bodySectionId
            || ownership.ownerStage && (existing.ownerStage !== ownership.ownerStage || existing.ownerStepId !== ownership.ownerStepId)) {
            await this.repository.configureDocumentFormat({ accountId, documentId: existing.id, ...format })
          }
          continue
        }
        const created = await this.repository.createDocument({ ...format, accountId, content: '', docType: slot.docType,
          ...(episode ? { episodeId: episode.id } : {}), id: createId('script_document'), scriptId: script.id, timestamp: nowIso(),
          title: episode ? `${slot.title} · ${script.locale === 'zh-Hans' ? `第 ${episode.number} 集` : `Episode ${episode.number}`}` : slot.title,
          versionId: createId('script_doc_version') })
        documents.push(created)
      }
    }
  }

  private async resolveTargets(
    accountId: string,
    script: ScriptRecord,
    run: ScriptStageRun,
    writes: PlaybookStage['steps'][number]['writes'],
    contentOverrides: ReadonlyMap<string, string> = new Map(),
  ): Promise<ScriptStepTarget[]> {
    const episodes = await this.repository.listEpisodes(accountId, script.id)
    const targets: ScriptStepTarget[] = []
    for (const write of writes) {
      const owner = write.docType === 'step_result' && write.ownerStepId ? { ownerStage: run.stage, ownerStepId: write.ownerStepId } : {}
      if (write.scope === 'stage') {
        const document = await this.repository.findDocumentSlot({ accountId, docType: write.docType, scriptId: script.id, ...owner })
        if (!document) throw this.documentMissing(write.docType)
        targets.push({
          contentFormat: document.contentFormat,
          content: contentOverrides.get(document.id) ?? document.content,
          docType: document.docType,
          documentId: document.id,
          ownerStage: document.ownerStage,
          ownerStepId: document.ownerStepId,
          sectionId: write.sectionId,
        })
      } else {
        const selected = episodes.filter((episode) => episode.number >= (run.cursorFrom ?? 0) && episode.number <= (run.cursorTo ?? 0))
        if (!run.cursorFrom || !run.cursorTo || selected.length !== run.cursorTo - run.cursorFrom + 1) throw new HttpError(409, 'SCRIPT_EPISODE_COVERAGE_MISSING', { fallbackMessage: 'The requested episode slots are incomplete.' })
        for (const episode of selected) {
          const document = await this.repository.findDocumentSlot({
            accountId, docType: write.docType, episodeId: episode.id, scriptId: script.id, ...owner,
          })
          if (!document) throw this.documentMissing(write.docType)
          targets.push({
            contentFormat: document.contentFormat,
            content: contentOverrides.get(document.id) ?? document.content,
            docType: document.docType,
            documentId: document.id,
            ownerStage: document.ownerStage,
            ownerStepId: document.ownerStepId,
            episodeId: episode.id,
            episodeNumber: episode.number,
            sectionId: write.sectionId,
          })
        }
      }
    }
    return targets
  }

  private async rejectOutputs(accountId: string, run: ScriptStageRun) {
    if (!run.pendingStepRunId) return
    await this.rejectStepOutputs(accountId, run.pendingStepRunId)
  }

  private async rejectStepOutputs(accountId: string, stepRunId: string) {
    const outputs = await this.runtime.listStepOutputs(accountId, stepRunId)
    for (const output of outputs) if (output.proposalId) {
      const proposal = await this.documents.getProposal(accountId, output.documentId, output.proposalId)
      if (proposal.status === 'pending' || proposal.status === 'conflict') {
        await this.documents.rejectProposal(accountId, output.documentId, output.proposalId)
      }
    }
    await this.runtime.updateStepOutputs({
      accountId, status: 'rejected', stepRunId, timestamp: nowIso(),
    })
  }

  private async revisionDraftContents(accountId: string, scriptId: string, stepRunId: string) {
    const contents = new Map<string, string>()
    const authorEdits = new Map<string, string[]>()
    for (const output of await this.runtime.listStepOutputs(accountId, stepRunId)) {
      if (!output.proposalId || contents.has(output.documentId)) continue
      const [document, proposal] = await Promise.all([
        this.repository.findDocument(accountId, output.documentId),
        this.documents.getProposal(accountId, output.documentId, output.proposalId),
      ])
      if (!document || document.scriptId !== scriptId) continue
      if (proposal.status !== 'pending' && proposal.status !== 'conflict') continue
      if (proposal.baseVersion !== document.version) throw new HttpError(409, 'SCRIPT_DOCUMENT_PROPOSAL_STATE_CONFLICT', {
        fallbackMessage: 'The checkpoint draft no longer matches the current document version.',
      })
      contents.set(output.documentId, proposal.proposedContent)
      const edits = authorEditedPassages(proposal.revisions, proposal.proposedContent)
      if (edits.length) authorEdits.set(output.documentId, edits)
    }
    return { contents, authorEdits }
  }

  private async commitCheckpoint(
    accountId: string,
    script: ScriptRecord,
    run: ScriptStageRun,
    definition: PlaybookStage,
    automatic = false,
    validationOnly = false,
  ): Promise<ScriptStageRun> {
    if (!run.pendingStepRunId) throw new HttpError(409, 'SCRIPT_CHECKPOINT_OUTPUTS_MISSING', { fallbackMessage: 'There is no pending checkpoint to confirm. Refresh the stage.' })
    if (this.operations && !validationOnly) return this.operations.execute({ accountId, scriptId: script.id, stage: run.stage,
      requestId: `auto_checkpoint_${run.pendingStepRunId}`, expectedStateRevision: run.stateRevision!, expectedPendingStepRunId: run.pendingStepRunId ?? null,
      operation: 'auto_confirm', payload: { automatic, stepRunId: run.pendingStepRunId } },
      (scope) => this.scoped(scope).commitCheckpoint(accountId, script, run, definition, automatic))
    const outputs = await this.runtime.listStepOutputs(accountId, run.pendingStepRunId)
    const proposalIds = [...new Set(outputs.map((output) => output.proposalId).filter((id): id is string => Boolean(id)))]
    const machine = this.machine(() => confirmScriptCheckpoint(
      machineFromRun(run, script.totalEpisodes),
      definition,
      { automatic },
    ))
    const timestamp = nowIso()
    const finalizeDocumentIds = await this.finalizeDocumentIds(accountId, script, run, definition, machine)
    const stageUpdate = this.stageUpdate(accountId, script.id, machine, timestamp)
    const prepared = await this.documents.prepareStepProposals(accountId, proposalIds)
    const playbook = await this.playbookForRun(accountId, script, run)
    // Integrity validation concerns this step's targets. Frozen reference
    // versions were recorded by generation; confirming does not fetch new
    // outlines, cast or conversation behind the author's selected inputs.
    const source = {
      documents: await this.repository.listDocuments({ accountId, scriptId: script.id }),
      episodes: await this.repository.listEpisodes(accountId, script.id),
      relatedDocuments: [], upstream: '',
    }
    const episodeNumbers = new Map(source.episodes.map((episode) => [episode.id, episode.number]))
    const targetDocuments = new Map(source.documents.map((document) => [document.id, document]))
    const targets: ScriptStepTarget[] = outputs.map((output) => {
      const document = targetDocuments.get(output.documentId)
      if (!document) throw new Error('SCRIPT_CHECKPOINT_OUTPUTS_MISSING')
      const episodeNumber = episodeNumbers.get(document.episodeId ?? '')
      return { documentId: document.id, docType: document.docType, sectionId: output.sectionId, content: document.content,
        contentFormat: document.contentFormat,
        ...(episodeNumber ? { episodeNumber } : {}) }
    })
    const baseContext = scriptValidationContext({ accountId, playbook, script, stageRun: run, targets, upstream: source.upstream,
      relatedDocuments: source.relatedDocuments,
      documentVersions: Object.fromEntries(source.documents.map((document) => [document.id, document.version])) })
    const context = { ...baseContext, documents: baseContext.documents.map((document) => ({ ...document,
      content: prepared.pending.find((item) => item.documentId === document.id)?.content ?? document.content })) }
    const validation = await this.runtime.validation.read(accountId, run.id)
    const snapshot = validation.config?.snapshot ?? scriptValidationSnapshot(playbook)
    const finalizeTargets = source.documents.filter((document) => finalizeDocumentIds.includes(document.id)).flatMap((document) => definition.deliverable
      .filter((section) => section.docType === document.docType).map((section) => ({ documentId: document.id, docType: document.docType, sectionId: section.id })))
    const checked = evaluateScriptCheckpoint({ snapshot, stage: run.stage, context, baseDocuments: baseContext.documents,
      targets, finalizeTargets })
    if (validation.round && validation.config) await this.runtime.validation.record({ roundId: validation.round.id,
      generation: validation.round.lastGeneration, tokens: 0, run: { id: createId('validation_run'), accountId, stageRunId: run.id,
        stepRunId: run.pendingStepRunId, configId: validation.config.id, mode: 'active', inputSnapshot: { documents: scriptValidationSnapshotDocuments(context.documents),
          facts: context.facts, step: context.step, when: context.when,
          targets: targets.map(({ documentId, docType, sectionId }) => ({ documentId, docType, sectionId })) },
        inputHash: checkHash({ context, configId: validation.config.id }), ...checked, createdAt: timestamp } })
    if (validationOnly || checked.decision.action !== 'ready') {
      await this.runtime.updateStageRun({ accountId, scriptId: script.id, stage: run.stage, status: 'awaiting_checkpoint',
        ...(run.stateRevision ? { expectedStateRevision: run.stateRevision } : {}),
        pauseReason: checked.decision.reason === 'clean' ? 'human_checkpoint' : checked.decision.reason, timestamp })
      if (validationOnly) return this.requireRun(accountId, script.id, run.stage)
      throw new HttpError(409, 'SCRIPT_CHECKPOINT_VALIDATION_REQUIRED', { fallbackMessage: 'Complete and save the current document before confirming.',
        params: { action: checked.decision.action, findings: checked.decision.findingIds.length,
          documents: [...new Set(checked.results.filter(result => result.status === 'fail' || result.status === 'error')
            .map(result => targetDocuments.get(result.location.documentId ?? '')?.title
              ?? definition.deliverable.find(section => section.docType === result.location.docType)?.title
              ?? result.location.docType ?? 'document'))].join(', ').slice(0, 600) } })
    }
    let persisted: ScriptStageRun
    if (this.checkpointCommitter) {
      const allTargets = await this.resolveTargets(accountId, script, run, definition.steps.flatMap((step) => step.writes), new Map())
      persisted = (await this.checkpointCommitter.commit({
        accountId,
        ownedDocumentIds: [...new Set(allTargets.map((target) => target.documentId))],
        prepared,
        ...(validation.config && validation.round ? { validationGuard: { stageRunId: run.id, configId: validation.config.id,
          roundId: validation.round.id, documents: baseContext.documents } } : {}),
        finalizeDocumentIds,
        proposalIds,
        stageUpdate: { ...stageUpdate, ...(run.stateRevision ? { expectedStateRevision: run.stateRevision } : {}), expectedPendingStepRunId: run.pendingStepRunId },
        stepRunId: run.pendingStepRunId,
        timestamp,
      }).catch((error: unknown) => { throw this.mapCheckpointError(error) })).stageRun
    } else {
      const applied = await this.documents.applyPreparedStepProposals(accountId, prepared)
      await this.runtime.updateStepOutputs({
        accountId,
        appliedVersions: Object.fromEntries(applied.map((document) => [document.id, document.version])),
        status: 'applied',
        stepRunId: run.pendingStepRunId,
        timestamp,
      })
      for (const documentId of finalizeDocumentIds) await this.documents.finalize(accountId, documentId)
      persisted = await this.persistUpdate(stageUpdate)
    }
    if (machine.status === 'stage_done') {
      if (scriptDeliveryStage(playbook.stages)?.stage === definition.stage) {
        await this.repository.updateScript({
          accountId,
          scriptId: script.id,
          status: await this.deliveryComplete(accountId, script.id, definition) ? 'completed' : 'drafting',
          timestamp: nowIso(),
        })
      }
      await this.runtime.appendEvent({
        accountId, id: createId('script_event'), payload: { stage: definition.stage },
        scriptId: script.id, timestamp: nowIso(), type: 'stage.done',
      })
    }
    return persisted
  }

  private mapCheckpointError(error: unknown) {
    if (error instanceof HttpError) return error
    const message = error instanceof Error ? error.message : ''
    if (['SCRIPT_STAGE_STATE_CONFLICT', 'SCRIPT_VALIDATION_STALE', 'SCRIPT_STEP_ALREADY_RUNNING', 'SCRIPT_CHECKPOINT_DOCUMENT_MISSING'].includes(message)) {
      return new HttpError(409, message, { fallbackMessage: 'The checkpoint or its inputs changed. Refresh the draft before retrying.' })
    }
    return error
  }

  private async appendUserNoteOnce(accountId: string, sessionId: string, text: string, attachments?: ScriptAttachment[], inputScope?: Extract<ScriptSessionMessageBody, { type: 'text' }>['inputScope']) {
    const latest = (await this.runtime.listMessages({ accountId, limit: 1, sessionId })).items[0]
    if (latest?.role === 'user' && latest.body.type === 'text' && latest.body.text === text
      && checkHash(scriptAttachmentIdentities(latest.body.attachments ?? [])) === checkHash(scriptAttachmentIdentities(attachments ?? []))
      // The same request stored a moment ago by a revision decision is the one this run sends.
      && checkHash(withoutGenerated(latest.body.inputScope)) === checkHash(withoutGenerated(inputScope))) return latest
    return this.runtime.appendMessage({
      accountId,
      body: { text, type: 'text', ...(attachments?.length ? { attachments: storedScriptAttachments(attachments) } : {}), ...(inputScope ? { inputScope } : {}) },
      id: createId('script_message'),
      kind: 'user_note',
      role: 'user',
      sessionId,
      timestamp: nowIso(),
    })
  }

  private reopenCursor(input: {
    definition: PlaybookStage
    episodeNumber?: number
    needsRebase: boolean
    totalEpisodes?: number
  }): Pick<ScriptStageMachineState, 'cursorFrom' | 'cursorTo'> {
    if (!input.definition.episodic) return {}
    if (!input.totalEpisodes) {
      throw new HttpError(409, 'SCRIPT_STAGE_TOTAL_EPISODES_REQUIRED', {
        fallbackMessage: 'The stage cannot reopen without a total episode count.',
      })
    }
    // Reopening returns to exactly the episode asked for; its neighbours keep their adopted text.
    const requested = Math.min(input.needsRebase ? 1 : input.episodeNumber ?? 1, input.totalEpisodes)
    return { cursorFrom: requested, cursorTo: requested }
  }

  private async restoreStageDocument(input: {
    dryRun?: boolean
    accountId: string
    definition: PlaybookStage
    documentId: string
    script: ScriptRecord
    state: ScriptStageMachineState
    version: number
    expectedDocumentVersion?: number
    userId?: string
  }) {
    const document = await this.repository.findDocument(input.accountId, input.documentId)
    const owner = input.definition.steps.find(step => step.id === document?.ownerStepId)
    if (!document || document.scriptId !== input.script.id || document.ownerStage !== input.definition.stage || owner?.no !== input.state.step) {
      throw new HttpError(409, 'SCRIPT_STAGE_REOPEN_TARGET_INVALID', {
        fallbackMessage: 'The selected document does not belong to this stage.',
        params: { documentId: input.documentId },
      })
    }
    if (input.expectedDocumentVersion !== undefined && document.version !== input.expectedDocumentVersion) throw new HttpError(409, 'SCRIPT_DOCUMENT_VERSION_CONFLICT', {
      fallbackMessage: 'The document changed. Review its current version before restoring.',
    })
    if (document.episodeId) {
      const episode = (await this.repository.listEpisodes(input.accountId, input.script.id))
        .find((item) => item.id === document.episodeId)
      if (!episode || !input.state.cursorFrom || !input.state.cursorTo
        || episode.number < input.state.cursorFrom || episode.number > input.state.cursorTo) {
        throw new HttpError(409, 'SCRIPT_STAGE_REOPEN_TARGET_INVALID', {
          fallbackMessage: 'The selected document is outside the reopened episode range.',
          params: { documentId: input.documentId },
        })
      }
    }
    const source = await this.repository.findDocumentVersion(input.accountId, document.id, input.version)
    if (!source) {
      throw new HttpError(409, 'SCRIPT_STAGE_REOPEN_TARGET_INVALID', {
        fallbackMessage: 'The selected document version does not exist.',
        params: { documentId: document.id, version: input.version },
      })
    }
    if (source.sourceStepRunId) {
      const producer = await this.runtime.findStepRun(input.accountId, input.script.id, source.sourceStepRunId)
      const outputs = producer ? await this.runtime.listStepOutputs(input.accountId, producer.id) : []
      if (!producer || producer.stage !== input.definition.stage || producer.cursorFrom !== (input.state.cursorFrom ?? 0)
        || producer.cursorTo !== (input.state.cursorTo ?? 0) || !outputs.some((output) => output.documentId === document.id && output.appliedVersion === source.version)) {
        throw new HttpError(409, 'SCRIPT_STAGE_REOPEN_TARGET_INVALID', { fallbackMessage: 'This generated version is not a recorded output of the selected stage and episode range. Reopen its original stage or choose another version.' })
      }
    }
    if (input.dryRun) return { document, source }
    await this.documents.restore({
      accountId: input.accountId,
      documentId: document.id,
      expectedCurrentVersion: document.version,
      sourceVersion: input.version,
      ...(input.userId ? { userId: input.userId } : {}),
    })
    return { document, source }
  }

  private async finalizeDocumentIds(
    accountId: string,
    script: ScriptRecord,
    run: ScriptStageRun,
    definition: PlaybookStage,
    machine: ScriptStageMachineState,
  ): Promise<string[]> {
    if (run.step !== definition.steps.at(-1)?.no) return []
    const writes = definition.steps.flatMap(step => step.writes).filter(write =>
      definition.deliverable.some(section => section.docType === write.docType && section.id === write.sectionId)
      && (write.scope === 'cursor_each' || machine.status === 'stage_done'))
    const uniqueWrites = [...new Map(writes.map(write => [`${write.docType}:${write.sectionId}:${write.scope}`, write])).values()]
    // Finalization follows the same document identity/scope rules as generation, including missing-slot checks.
    // Legacy unused documents remain untouched instead of becoming mandatory at the last episode.
    return [...new Set((await this.resolveTargets(accountId, script, run, uniqueWrites)).map(target => target.documentId))]
  }


  /** Whether the work's delivery stage has an adopted result for the whole work, or for every episode. */
  private async deliveryComplete(accountId: string, scriptId: string, definition: PlaybookStage): Promise<boolean> {
    const types = new Set(definition.deliverable.map(item => item.docType))
    const [episodes, documents] = await Promise.all([
      this.repository.listEpisodes(accountId, scriptId),
      this.repository.listDocumentSummaries({ accountId, scriptId }),
    ])
    const adopted = (episodeId?: string) => [...types].every(type => documents.some(document => document.docType === type
      && document.episodeId === episodeId && document.finalizedVersion === document.version))
    if (!definition.episodic) return adopted()
    return episodes.length > 0 && episodes.every(episode => adopted(episode.id))
  }

  /** The results an episode starts from: the deliverable of the work's first episodic stage. */
  async episodeRootTypes(accountId: string, scriptId: string): Promise<string[]> {
    const script = await this.scripts.get(accountId, scriptId)
    const playbook = await this.playbooks.resolve(accountId, script)
    return playbook.stages.find(stage => stage.episodic)?.deliverable.map(item => item.docType) ?? []
  }

  private persist(accountId: string, scriptId: string, state: ScriptStageMachineState): Promise<ScriptStageRun> {
    return this.persistUpdate(this.stageUpdate(accountId, scriptId, state, nowIso()))
  }

  private stageUpdate(accountId: string, scriptId: string, state: ScriptStageMachineState, timestamp: string) {
    return {
      accountId,
      attempt: state.attempt,
      completedAt: state.status === 'stage_done' ? timestamp : null,
      ...(state.cursorFrom ? { cursorFrom: state.cursorFrom } : {}),
      ...(state.cursorTo ? { cursorTo: state.cursorTo } : {}),
      pendingStepRunId: state.pendingStepRunId ?? null,
      generationRoundId: null,
      pauseReason: state.pauseReason ?? null,
      reopenedFromVersion: state.reopenedFromVersion ?? null,
      scriptId,
      stage: state.stage,
      status: state.status,
      step: state.step,
      timestamp,
    }
  }

  private persistUpdate(input: Parameters<ScreenwritingRuntimeRepository['updateStageRun']>[0]): Promise<ScriptStageRun> {
    return this.runtime.updateStageRun({ ...input, includePlaybookSnapshot: false }).then((run) => {
      if (!run) throw new Error('SCRIPT_STAGE_RUN_LOST')
      return run
    })
  }


  private requireRun(accountId: string, scriptId: string, stage: number): Promise<ScriptStageRun> {
    return this.runtime.findStageRun(accountId, scriptId, stage).then((run) => {
      if (!run) throw new HttpError(404, 'SCRIPT_STAGE_RUN_NOT_FOUND', { fallbackMessage: 'Script stage run not found.' })
      return run
    })
  }

  /** Adds episodes after the last one (docs/design/script-revision-sync §2.4).
   * Written episodes stay as they are; the first episode stage, if complete,
   * resumes at the first new episode and later ones follow through `extendStage`. */
  async appendEpisodes(input: { accountId: string; scriptId: string; count: number }) {
    const script = await this.scripts.get(input.accountId, input.scriptId)
    if (!script.totalEpisodes) throw new HttpError(409, 'SCRIPT_TOTAL_EPISODES_REQUIRED', { fallbackMessage: 'Set the episode count before adding episodes.' })
    const runs = await this.runtime.listStageRuns(input.accountId, input.scriptId)
    if (runs.some(run => ['running', 'awaiting_checkpoint', 'blocked'].includes(run.status) && run.pendingStepRunId)) {
      throw new HttpError(409, 'SCRIPT_REVISION_BUSY', { fallbackMessage: 'Writing is in progress. Add episodes once it finishes.', messageKey: 'api_error_script_revision_busy' })
    }
    const playbook = await this.playbooks.resolve(input.accountId, script)
    const totalEpisodes = script.totalEpisodes + input.count
    if (totalEpisodes > SCRIPT_EPISODES_MAX) throw new HttpError(409, 'SCRIPT_EPISODE_LIMIT', { fallbackMessage: `A work has at most ${SCRIPT_EPISODES_MAX} episodes.`, params: { max: SCRIPT_EPISODES_MAX } })
    await this.repository.updateScript({ accountId: input.accountId, scriptId: input.scriptId, totalEpisodes, timestamp: nowIso() })
    await this.scripts.materializeEpisodes(input.accountId, input.scriptId)
    const first = playbook.stages.find(stage => stage.episodic && runs.find(run => run.stage === stage.stage)?.status === 'stage_done')
    const extended = first ? await this.extendStage({ accountId: input.accountId, scriptId: input.scriptId, stage: first.stage }) : undefined
    return { script: await this.scripts.get(input.accountId, input.scriptId), ...(extended ? { extended } : {}) }
  }

  /** Resumes a completed episode stage at its first episode without an adopted
   * manuscript: progress follows adoption, so written episodes are never redone. */
  async extendStage(input: { accountId: string; scriptId: string; stage: number; expectedStateRevision?: number }) {
    const [script, run] = await Promise.all([this.scripts.get(input.accountId, input.scriptId), this.requireRun(input.accountId, input.scriptId, input.stage)])
    if (input.expectedStateRevision !== undefined && run.stateRevision !== input.expectedStateRevision) throw this.mapMachineError(new Error('SCRIPT_STAGE_STATE_CONFLICT'))
    const playbook = await this.playbookForRun(input.accountId, script, run)
    const definition = this.definition(playbook, input.stage)
    if (run.status !== 'stage_done' || !definition.episodic || !script.totalEpisodes) throw this.mapMachineError(new Error('SCRIPT_STAGE_STATE_CONFLICT'))
    // Stages advance side by side; an episode that waits on the stage it follows is held at its first step, not here.
    const next = (await this.pendingEpisodes(input.accountId, script, definition))[0]
    if (!next) throw this.mapMachineError(new Error('SCRIPT_STAGE_STATE_CONFLICT'))
    const machine: ScriptStageMachineState = { ...machineFromRun(run, script.totalEpisodes), status: 'running', step: 1, attempt: 0,
      cursorFrom: next, cursorTo: next, violations: [] }
    delete machine.pendingStepRunId; delete machine.reopenedFromVersion
    await this.ensureDocuments(input.accountId, script, definition, machine)
    await this.repository.updateScript({ accountId: input.accountId, scriptId: input.scriptId, status: 'drafting', timestamp: nowIso() })
    return this.persistUpdate({ ...this.stageUpdate(input.accountId, input.scriptId, machine, nowIso()), expectedStateRevision: run.stateRevision ?? 1 })
  }

  /** Episode numbers of a batched stage that have no adopted manuscript yet. */
  async pendingEpisodes(accountId: string, script: ScriptRecord, definition: PlaybookStage) {
    if (!definition.episodic || !script.totalEpisodes) return []
    const types = new Set(definition.deliverable.map(item => item.docType))
    const [episodes, documents] = await Promise.all([this.repository.listEpisodes(accountId, script.id), this.repository.listDocumentSummaries({ accountId, scriptId: script.id })])
    return episodes.filter(episode => episode.number <= script.totalEpisodes! && !documents.some(document => document.episodeId === episode.id
      && types.has(document.docType) && document.finalizedVersion)).map(episode => episode.number).sort((a, b) => a - b)
  }

  /** What an AI revision of one manuscript reads: the writing standards of the
   * step that writes it and the same upstream its stage generates from. */
  async revisionContext(accountId: string, scriptId: string, documentId: string) {
    const document = await this.documents.get(accountId, documentId)
    const script = await this.scripts.get(accountId, scriptId)
    if (document.scriptId !== script.id) throw new HttpError(404, 'SCRIPT_DOCUMENT_NOT_FOUND', { fallbackMessage: 'Script document not found.' })
    for (const run of await this.runtime.listStageRuns(accountId, scriptId)) {
      const playbook = await this.playbookForRun(accountId, script, run)
      const definition = playbook.stages.find(item => item.stage === run.stage)
      if (!definition || !inCheckpointScope(definition, run.stage)(document)) continue
      const step = definition.steps.findLast(item => item.writes.some(write => write.docType === document.docType
        && (document.docType !== 'step_result' || write.ownerStepId === document.ownerStepId))) ?? definition.steps.at(-1)!
      const episode = document.episodeId ? (await this.repository.listEpisodes(accountId, scriptId)).find(item => item.id === document.episodeId) : undefined
      const target: ScriptStepTarget = { documentId: document.id, docType: document.docType, content: document.content, sectionId: document.bodySectionId ?? 'sec_body',
        contentFormat: document.contentFormat, ownerStage: document.ownerStage, ownerStepId: document.ownerStepId,
        ...(episode ? { episodeId: episode.id, episodeNumber: episode.number } : {}) }
      const context = await this.resolveStepContext({ accountId, script, playbook, definition, step, targets: [target],
        run: episode ? { ...run, cursorFrom: episode.number, cursorTo: episode.number } : run })
      return { script, document, run, definition, step, ...(episode ? { episodeNumber: episode.number } : {}),
        upstream: context.upstream, references: context.readSections, basis: context.basisRefs[document.id] ?? {} }
    }
    throw new HttpError(409, 'SCRIPT_REVISION_STAGE_MISSING', { fallbackMessage: 'This manuscript does not belong to a started stage.', messageKey: 'api_error_script_revision_stage_missing' })
  }

  private definition(playbook: ResolvedScriptPlaybook, stage: number) {
    const definition = playbook.stages.find((item) => item.stage === stage)
    if (!definition) throw new HttpError(404, 'SCRIPT_STAGE_NOT_FOUND', { fallbackMessage: 'Script stage not found.' })
    return definition
  }

  private async playbookForRun(accountId: string, script: ScriptRecord, run: ScriptStageRunRecord) {
    // Status-only stage writes omit the method body. Re-read the pinned version
    // rather than letting the author's current method replace a running stage.
    const pinned = run.playbookSnapshot ?? (await this.runtime.findStageRun(accountId, run.scriptId, run.stage))?.playbookSnapshot
    return pinned ?? await this.playbooks.resolve(accountId, script)
  }

  /** What one step reads and the basis each of its targets is written from.
   * Generation, revision and sync resolve context here alike. */
  private async resolveStepContext(input: { accountId: string; script: ScriptRecord; playbook: ResolvedScriptPlaybook; definition: PlaybookStage
    step: PlaybookStep; run: ScriptStageRun; targets: ScriptStepTarget[] }) {
    const { accountId, script } = input
    const policy = scriptStepContext(input.step)
    const [documents, episodes] = await Promise.all([
      this.repository.listDocuments({ accountId, scriptId: script.id }),
      this.repository.listEpisodes(accountId, script.id),
    ])
    const context = await resolveExplicitScriptContext({
      request: { includeInitialInput: policy.includeInitialInput,
        sources: policy.sources ?? scriptTimelineSources(input.playbook.stages, input.definition, input.step) },
      stages: input.playbook.stages, run: input.run, initialInput: script.initialInput ?? '', targets: input.targets, documents, episodes,
    }, { history: async stage => this.checkpointCommitter && await this.runtime.findStageRun(accountId, script.id, stage)
        ? this.checkpointCommitter.chain(accountId, script.id, stage) : { headId: null, items: [] },
      checkpoint: async id => this.checkpointCommitter?.detail(accountId, script.id, id),
      version: (id, version) => this.documents.version(accountId, id, version),
      stepNumber: async id => (await this.runtime.findStepRun(accountId, script.id, id))?.step,
    })
    const basisRefs = scriptBasisByTarget({ stage: { stage: input.definition.stage, continuity: input.definition.episodic?.continuity ?? 0 },
      episodeNumbers: new Map(episodes.map(episode => [episode.id, episode.number])), targets: context.targets, documents,
      readSections: context.readSections, upstream: Object.fromEntries(context.inputRefs.map(ref => [ref.id, ref.revision])) })
    return { ...context, basisRefs }
  }

  private documentMissing(docType: ScriptDocument['docType']) {
    return new HttpError(409, 'SCRIPT_DOCUMENT_SLOT_MISSING', {
      fallbackMessage: `The ${docType} document slot is missing.`, params: { docType },
    })
  }

  private machine<T>(operation: () => T): T {
    try {
      return operation()
    } catch (error) {
      throw this.mapMachineError(error)
    }
  }

  private mapMachineError(error: unknown): unknown {
    if (error instanceof HttpError) return error
    const modelFailure = knownModelFailure(error)
    if (modelFailure) return new HttpError(502, modelFailure.code, {
      fallbackMessage: 'The AI request could not complete. Saved work is retained.', params: modelFailure.details,
    })
    if (error instanceof ScriptStageMachineError) {
      return new HttpError(409, error.code, { fallbackMessage: error.message })
    }
    const message = error instanceof Error ? error.message : String(error)
    const runtimeConflict = ['SCRIPT_REQUEST_CONFLICT', 'SCRIPT_GENERATION_INPUT_CHANGED', 'SCRIPT_GENERATION_ROUND_STALE', 'SCRIPT_GENERATION_ROUND_PAUSED', 'SCRIPT_GENERATION_BUDGET_EXHAUSTED',
      'SCRIPT_STAGE_STATE_CONFLICT', 'SCRIPT_VALIDATION_STALE'].find((code) => message.startsWith(code))
    if (runtimeConflict) return new HttpError(409, runtimeConflict, { fallbackMessage: message })
    if (message.includes('SCRIPT_AI_NOT_CONFIGURED')) {
      return new HttpError(503, 'SCRIPT_AI_NOT_CONFIGURED', {
        fallbackMessage: 'The script-writing model is not configured.',
      })
    }
    if (message.includes('SCRIPT_STEP_ALREADY_RUNNING')) {
      return new HttpError(409, 'SCRIPT_STEP_ALREADY_RUNNING', {
        fallbackMessage: 'This script step is already running.',
      })
    }
    // A step can fail because the model answered badly rather than because the
    // model is unreachable, and calling both "the model is not configured" cost
    // this feature weeks: the real cause was in the payload every time.
    const contractCode = scriptStepContractCodes.find((code) => message.startsWith(code))
    if (contractCode) {
      appLogger.warn({ err: error, module: 'screenwriting' }, 'Script step output broke its contract.')
      return new HttpError(422, contractCode, { fallbackMessage: contractCode === 'SCRIPT_EPISODE_OUTPUT_MISMATCH'
        ? 'AI 返回了其他集的内容，本次结果未写入正式稿件。请核对本集范围后重试；已采用稿件保持不变。' : message })
    }
    appLogger.error({ err: error, module: 'screenwriting' }, 'Script step failed.')
    return new HttpError(502, 'SCRIPT_AI_STEP_FAILED', {
      fallbackMessage: 'The script-writing model could not complete this step.',
    })
  }
}

