import { createHash } from 'node:crypto'
import { scriptFailureCode } from '../failure-code'
export { scriptFailureCode } from '../failure-code'

import { inlineScriptAttachments, storedScriptAttachments } from '../script-attachment-storage'
import {
ScriptStepOutcomeSchema,type PlaybookStepOutput,
type ScriptDocumentType,
type ScriptAttachment,
type ScriptStageRun,
type ScriptStepOutcome
} from '@mina/contracts/modules/screenwriting'

import {
assembleScriptStepContext,
promptModule,
serializeStableScriptContext,
serializeScriptStepText,
scriptUserMessage,
type ScriptCurrentSectionContext,
} from '../capability/context-assembler'
import type { ScriptModelGateway,ScriptStructuredModelInput } from '../capability/model-gateway'
import type { ScriptModelTier } from '@mina/contracts/modules/screenwriting'
import { scriptModelFailureUsage } from '../capability/model-failure-usage'
import { retryModelResultSave } from '../../../lib/ai/persist-retry'
import { modelFailureDetails } from '../../../lib/ai/model-errors'
import { PendingWork } from '../../../lib/process/pending-work'
import { settleWithConcurrency } from '../../../lib/process/settle-with-concurrency'
import { ScriptModuleRegistry } from '../capability/module-registry'
import type { ResolvedScriptPlaybook } from '../capability/playbook-resolution'
import type { ScreenwritingRuntimeRepository } from '../runtime.repository'
import type { ScriptRecord } from '../screenwriting.repository'
import type { ScriptDocumentsService } from '../services/script-documents.service'
import type { ScriptContextDocument } from '../capability/context-document'
import { SCRIPT_MODULE_ROUTER_PROTOCOL } from './prompting/protocols'
import { warmUpGate, WARM_UP_MAX_MS } from './warm-up-gate'
import { routedModulesFor, routerMaterial, routerUserMessage, routingDecisions, routingFingerprint, ScriptRouterAnswerSchema,
  type ScriptRouterMaterial, type ScriptRouterRequest } from './module-router'
import { priorNotesFor, type ScriptStepNote } from './step-notes'
import type { ScriptRoutingDecision, ScriptStepRouting } from '@mina/contracts/modules/screenwriting'
import type { ScriptStageMachineState } from './stage-machine'
import { materializeScriptCandidate,type ScriptCandidateMaterializer } from '../candidate-materializer'
import type { ActiveBinding, AiCredentialResolver } from '../../ai-credentials/credential-resolver'
import type { ScriptCredentialBinding } from '../capability/model-gateway'
import type { OperationGuard } from '../../security/operation-guard'
import { checkHash } from '../validation/core'
import { runScriptSystemContracts } from '../validation/system-contracts'
import { decideScriptValidation } from '../validation/policy'
import { scriptValidationContext,scriptValidationSnapshot,scriptValidationSnapshotDocuments } from '../validation/runtime'
import { defaultScriptValidationSettings } from '../validation/defaults'
import { keepScriptStepLease } from './execution-lease'
import { generateScriptReply, scriptReplyContext, SCRIPT_REPLY_CALL_PREFIX, SCRIPT_REPLY_MAX_OUTPUT_TOKENS } from './step-reply'
import { logScriptAuxiliaryFailure, scriptAuxiliaryFailure, type ScriptAuxiliaryFailure, type ScriptAuxiliaryPhase } from '../auxiliary-failure'
import { compactScriptReferences } from '../capability/reference-compaction'
import { assertSingleEpisodeOutput, episodeDeliveryContext, episodeReferences } from './episode-delivery'
import type { ScriptLiveTextPublisher } from '../services/script-live-text'

type ScriptStepPatch = ScriptStepOutcome['patches'][number]
const nowIso = (): string => new Date().toISOString()
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`
const sha = (value: string): string => createHash('sha256').update(value).digest('hex')
/** How long the optional module router may hold a step before the step goes on without it. */
const SCRIPT_ROUTER_BUDGET_MS = 2 * 60_000

export interface ScriptStepTarget {
  contentFormat?: 'freeform' | undefined
  content: string
  docType: ScriptDocumentType
  documentId: string
  ownerStage?: number | undefined
  ownerStepId?: string | undefined
  episodeId?: string
  episodeNumber?: number
  sectionId: string
  /** Passages the author wrote or changed by hand in the current draft; kept through every revision. */
  authorEdits?: string[]
}

export interface ScriptStepRunnerInput {
  generationKey?: string
  attachments?: ScriptAttachment[]
  images?: Array<{ name: string; data: Uint8Array; mediaType: string }>
  contextSources?: Array<NonNullable<ScriptCurrentSectionContext['source']>>
  onAttemptClaimed?(owner: { stepRunId: string; roundId: string }): void
  requestId?: string
  expectedStateRevision?: number
  documentVersions?: Record<string, number>
  inputRefs?: Array<{ kind: 'document'; id: string; revision: number; contentHash: string }>
  /** Per target document: the upstream versions it is written from (see `script_documents.basis_refs`). */
  basisRefs?: Record<string, Record<string, number>>
  accountId: string
  playbook: ResolvedScriptPlaybook
  proposalBaseContents?: ReadonlyMap<string, string>
  relatedDocuments?: ScriptContextDocument[]
  readSections?: ScriptCurrentSectionContext[]
  /** References the step asked for that had nothing adopted to read; shown in the run's process. */
  contextMisses?: Array<{ stage: number; step?: number; title: string; episodeNumber?: number }>
  script: ScriptRecord
  stageRun: ScriptStageRun
  targets: ScriptStepTarget[]
  upstream: string
  userNotes?: string
  /** The author's earlier requests to this step along the current version line, oldest first. */
  priorNotes?: ScriptStepNote[]
  /** Auto-write: no per-step author reply; the run ends with one summary instead. */
  quiet?: boolean
}

export interface ScriptStepRunnerResult {
  generation: ScriptStepOutcome
  stageRun: ScriptStageRun
}

/**
 * The engine's own rejections of a model answer. They are not outages: the call
 * succeeded and the payload did not fit the step's declared outputs, which the
 * caller must be able to tell apart from an unreachable provider.
 */
export const scriptStepContractCodes = [
  'SCRIPT_STEP_TARGET_COUNT',
  'SCRIPT_STEP_CURSOR_TARGETS_MISSING',
  'SCRIPT_STEP_OUTPUT_MISMATCH',
  'SCRIPT_EPISODE_OUTPUT_MISMATCH',
  'SCRIPT_STEP_TARGET_MISSING',
  'SCRIPT_DOCUMENT_SECTION_MISSING',
] as const

const targetKey = (target: {
  docType: ScriptDocumentType
  episodeNumber?: number | undefined
  sectionId: string
}): string =>
  `${target.docType}:${target.episodeNumber ?? 0}:${target.sectionId}`

const currentSectionBody = (target: ScriptStepTarget): string => target.content

const expectedTargets = (
  writes: PlaybookStepOutput[],
  targets: ScriptStepTarget[],
): Map<string, ScriptStepTarget> => {
  const expected = new Map<string, ScriptStepTarget>()
  for (const output of writes) {
    const matches = targets.filter((target) => target.docType === output.docType && target.sectionId === output.sectionId)
    if (output.scope === 'stage' && matches.length !== 1) {
      throw new Error(`SCRIPT_STEP_TARGET_COUNT:${output.docType}:${output.sectionId}:${matches.length}`)
    }
    if (output.scope === 'cursor_each' && (matches.length === 0 || matches.some((target) => !target.episodeNumber))) {
      throw new Error(`SCRIPT_STEP_CURSOR_TARGETS_MISSING:${output.docType}:${output.sectionId}`)
    }
    for (const target of matches) expected.set(targetKey(target), target)
  }
  return expected
}

const validateGenerationTargets = (
  generation: ScriptStepOutcome,
  expected: Map<string, ScriptStepTarget>,
) => {
  const actual = new Map(generation.patches.map((patch) => [targetKey(patch), patch]))
  const missing = [...expected.keys()].filter((key) => !actual.has(key))
  const extra = [...actual.keys()].filter((key) => !expected.has(key))
  if (missing.length || extra.length || actual.size !== generation.patches.length) {
    throw new Error(`SCRIPT_STEP_OUTPUT_MISMATCH:missing=${missing.join(',')}:extra=${extra.join(',')}`)
  }
}

/** Whole-work references first in their reading order, then episode references by episode: the
 * part every episode of a stage shares stays in front. */
const stableReferenceOrder = (references: ScriptCurrentSectionContext[] | undefined) => references
  && [...references.filter(reference => !reference.episodeNumber),
    ...references.filter(reference => reference.episodeNumber).sort((a, b) => a.episodeNumber! - b.episodeNumber!)]

async function settleInOrder<T, R>(items: readonly T[], work: (item: T) => Promise<R>, signal?: AbortSignal): Promise<PromiseSettledResult<R>[]> {
  const results: PromiseSettledResult<R>[] = []
  for (const item of items) {
    signal?.throwIfAborted()
    try { results.push({ status: 'fulfilled', value: await work(item) }) }
    catch (reason) { results.push({ status: 'rejected', reason }); break }
  }
  return results
}

const toMachineState = (run: ScriptStageRun, totalEpisodes?: number): ScriptStageMachineState => ({
  attempt: run.attempt,
  ...(run.cursorFrom ? { cursorFrom: run.cursorFrom } : {}),
  ...(run.cursorTo ? { cursorTo: run.cursorTo } : {}),
  ...(run.pendingStepRunId ? { pendingStepRunId: run.pendingStepRunId } : {}),
  ...(run.reopenedFromVersion ? { reopenedFromVersion: run.reopenedFromVersion } : {}),
  stage: run.stage as 1 | 2 | 3 | 4,
  status: run.status,
  step: run.step,
  ...(totalEpisodes ? { totalEpisodes } : {}),
  violations: [],
})

export class ScriptStepRunner {
  private readonly modules = new ScriptModuleRegistry()
  private readonly materializer: ScriptCandidateMaterializer
  /** Author replies still being written after their step delivered. */
  private readonly replies = new PendingWork()

  constructor(
    private readonly runtime: ScreenwritingRuntimeRepository,
    documents: ScriptDocumentsService,
    private readonly gateway: ScriptModelGateway,
    private readonly credentialResolver?: AiCredentialResolver,
    private readonly operationGuard?: OperationGuard,
    materializer?: ScriptCandidateMaterializer,
    /** Lets the author read a manuscript while it is written; generation is the same without it. */
    private readonly liveText?: ScriptLiveTextPublisher,
  ) {
    this.materializer = materializer ?? { materialize: (input) => materializeScriptCandidate(input, { runtime, documents }) }
  }

  async run(input: ScriptStepRunnerInput): Promise<ScriptStepRunnerResult> {
    const attachments = input.attachments ? inlineScriptAttachments(input.attachments) : undefined
    const resolved = this.modules.resolveStep(input.playbook, input.stageRun.stage, input.stageRun.step)
    if (input.targets.some(target =>
      target.ownerStage !== input.stageRun.stage || !resolved.step.writes.some(write =>
        write.ownerStepId === target.ownerStepId && write.docType === target.docType && write.sectionId === target.sectionId))) {
      throw new Error('SCRIPT_STEP_OUTPUT_MISMATCH:ownership')
    }
    const expected = expectedTargets(resolved.step.writes, input.targets)
    const baseValidationContext = scriptValidationContext(input)
    const requestedSnapshot = scriptValidationSnapshot(input.playbook)
    const session = await this.runtime.validation.begin({ accountId: input.accountId, stageRunId: input.stageRun.id,
      requestId: input.requestId ?? createId('generation_request'), requestHash: checkHash({ scriptId: input.script.id, stage: input.stageRun.stage, notes: input.userNotes, attachments, generationKey: input.generationKey }),
      ...(input.generationKey ? { generationKey: input.generationKey } : {}),
      ...(input.userNotes ? { userNotes: input.userNotes } : {}),
      ...(input.attachments?.length ? { attachments: storedScriptAttachments(input.attachments) } : {}),
      inputHash: checkHash({ context: { ...baseValidationContext,
        documents: [...baseValidationContext.documents].sort((a, b) => a.id.localeCompare(b.id)),
 },
        upstream: input.upstream, readSections: input.readSections, attachments }), snapshot: requestedSnapshot,
      settings: { ...defaultScriptValidationSettings }, timestamp: nowIso(),
      ...(input.expectedStateRevision !== undefined ? { expectedStateRevision: input.expectedStateRevision } : {}),
    })
    if (session.round?.status === 'paused') {
      if (session.round.lastGeneration) return { generation: session.round.lastGeneration,
        stageRun: session.round.candidate ? await this.materializer.materialize({ accountId: input.accountId, scriptId: input.script.id,
          stage: input.stageRun.stage, roundId: session.round.id, recover: true, timestamp: nowIso() }) : await this.requireRun(input) }
      throw new Error('SCRIPT_GENERATION_ROUND_PAUSED')
    }
    const credential = this.credentialResolver
      ? await this.credentialResolver.resolveActive({ accountId: input.accountId, capability: 'llm' })
      : undefined
    await this.operationGuard?.assertBillingAllowed({
      billableAccountId: input.accountId,
      billingModes: [credential?.billingMode ?? 'platform_credit'],
    })
    const credentialBinding = this.bindingFor(credential, input.script.llmModel)
    // Only the modules the step marks as on-demand are ever routed; the router may name nothing else.
    const candidates = this.modules.activateDynamic(input.playbook, resolved.step, resolved.step.mayActivate)
    let routing = session.round!.routing
    // Rounds routed before per-episode verdicts carried only the loaded keys.
    let decisions: ScriptRoutingDecision[] = routing?.decisions ?? (routing?.moduleKeys ?? []).flatMap(key => {
      const module = candidates.find(item => item.key === key)
      return module ? [{ key, name: module.name, activate: true, reason: '' }] : []
    })
    let stepRouting: ScriptStepRouting | undefined = routing?.status ? { status: routing.status, decisions,
      ...(routing.failureCode ? { failureCode: routing.failureCode } : {}) } : undefined
    const loadedKeys = () => new Set([...resolved.manifests.map(module => module.key),
      ...decisions.filter(decision => decision.activate).map(decision => decision.key)])
    const active = () => [...resolved.manifests, ...candidates.filter(module => loadedKeys().has(module.key))]
      .filter((module, index, all) => all.findIndex((item) => item.key === module.key) === index)
    const moduleNames = () => Object.fromEntries(active().map(module => [module.key, module.name]))
    const tier = resolved.step.modelTier ?? 'main'
    const authorizedTargets = new Map(expected)
    let machine = toMachineState(input.stageRun, input.script.totalEpisodes)
    let lastGeneration: ScriptStepOutcome = { patches: [], report: { sections: [], title: resolved.step.title } }
    while (machine.status === 'running') {
      let activeModules = active()
      const timestamp = nowIso()
      const claim = await this.runtime.createOrFindStepRun({
        promptSource: input.playbook.promptSource ?? 'system',
        generationRoundId: session.round!.id,
        accountId: input.accountId,
        attempt: machine.attempt,
        cursorFrom: machine.cursorFrom ?? 0,
        cursorTo: machine.cursorTo ?? 0,
        credentialSource: credentialBinding.source,
        id: createId('script_step_run'),
        moduleFingerprints: Object.fromEntries(activeModules.map((module) => [module.key, module.fingerprint ?? sha(module.body)])),
        moduleKeys: activeModules.map((module) => module.key),
        modelTier: tier,
        stage: machine.stage,
        stageInstructionHash: sha(resolved.stage.instruction),
        stageRunId: input.stageRun.id,
        step: machine.step,
        timestamp,
      }).catch(async (error) => {
        if (error instanceof Error && error.message === 'SCRIPT_GENERATION_BUDGET_EXHAUSTED') {
          await this.runtime.validation.pauseExhausted(input.accountId, input.stageRun.id, session.round!.id, nowIso())
        }
        throw error
      })
      if (!claim.created) throw new Error('SCRIPT_STEP_ALREADY_RUNNING')
      const stepRun = claim.stepRun
      input.onAttemptClaimed?.({ stepRunId: stepRun.id, roundId: session.round!.id })
      machine.attempt = stepRun.attempt
      const started = Date.now()
      const lease = keepScriptStepLease({ cancellationKey: `${input.accountId}:${stepRun.id}`, heartbeat: () => this.runtime.heartbeatStepRun({ accountId: input.accountId,
        stageRunId: input.stageRun.id, roundId: session.round!.id, stepRunId: stepRun.id, timestamp: nowIso() }) })
      // No wall clock over the step: every model call bounds itself by liveness (first chunk, idle),
      // and the lease ends a step whose worker is gone. A five-episode batch may take as long as it writes.
      const abortSignal = lease.signal
      try {
        const assertDeadline = () => {
          if (Date.now() >= new Date(session.round!.deadline).getTime()) throw new Error('SCRIPT_GENERATION_DEADLINE_EXCEEDED')
          abortSignal.throwIfAborted()
        }
        assertDeadline()
        if (!routing) {
          const usage = { promptTokens: 0, completionTokens: 0, cachedTokens: 0 }
          let fingerprint: string | undefined
          if (candidates.length) {
            const request = this.routerRequest(input, resolved.step, candidates, [...authorizedTargets.values()])
            fingerprint = routingFingerprint(request)
            await this.routingEvent(input, stepRun.id, resolved.step.title, 'routing_started', { candidates: candidates.map(module => module.name) })
            const previous = await this.runtime.findStepRouting?.({ accountId: input.accountId, stageRunId: input.stageRun.id, step: machine.step, fingerprint })
            if (previous) {
              decisions = previous.decisions
              stepRouting = { status: 'reused', decisions }
            } else {
              // On-demand modules only refine the step; a router that fails or overruns its budget
              // leaves the step on its fixed modules, and the author sees that it did.
              try {
                const answer = await this.routeModules(input, request, credentialBinding, { stepRunId: stepRun.id, attempt: machine.attempt, abortSignal })
                decisions = routingDecisions(request, answer.value)
                Object.assign(usage, answer.usage)
                stepRouting = { status: 'completed', decisions }
              } catch (error) {
                if (abortSignal.aborted) throw error
                decisions = routingDecisions(request, undefined)
                stepRouting = { status: 'failed', decisions, failureCode: scriptFailureCode(error, 'SCRIPT_ROUTER_FAILED') }
              }
            }
            await this.routingEvent(input, stepRun.id, resolved.step.title, stepRouting.status === 'failed' ? 'routing_failed' : 'routing_completed', {
              status: stepRouting.status, decisions: stepRouting.decisions, ...(stepRouting.failureCode ? { failureCode: stepRouting.failureCode } : {}) })
          }
          routing = { moduleKeys: decisions.filter(decision => decision.activate).map(decision => decision.key)
            .filter((key, index, all) => all.indexOf(key) === index), stepRunId: stepRun.id, ...usage,
            ...(stepRouting ? { status: stepRouting.status, decisions: stepRouting.decisions,
              ...(stepRouting.failureCode ? { failureCode: stepRouting.failureCode } : {}) } : {}),
            ...(fingerprint ? { fingerprint } : {}) }
        }
        activeModules = active()
        await this.runtime.prepareStepRun({ accountId: input.accountId, stageRunId: input.stageRun.id, roundId: session.round!.id,
          stepRunId: stepRun.id, timestamp: nowIso(), routing, moduleKeys: activeModules.map((module) => module.key), modelTier: tier,
          moduleNames: moduleNames(), ...(stepRouting ? { stepRouting: { ...stepRouting, ...(routing.fingerprint ? { fingerprint: routing.fingerprint } : {}) } } : {}),
          moduleFingerprints: Object.fromEntries(activeModules.map((module) => [module.key, module.fingerprint ?? sha(module.body)])) })
        assertDeadline()
        const attemptTargets = new Map(authorizedTargets)
        const readSections = input.readSections ?? []
        const outputDescriptors = [...attemptTargets.values()].map((target) => ({
          docType: target.docType,
          ...(target.episodeNumber ? { episodeNumber: target.episodeNumber } : {}),
          sectionId: target.sectionId,
          title: resolved.stage.deliverable.find((item) =>
            item.docType === target.docType && item.id === target.sectionId)?.title ?? resolved.step.title,
        }))
        const packet = assembleScriptStepContext({
          currentSections: [...attemptTargets.values()].map((target) => ({
            content: currentSectionBody(target),
            docType: target.docType,
            documentId: target.documentId,
            ...(target.episodeNumber ? { episodeNumber: target.episodeNumber } : {}),
            sectionId: target.sectionId,
          })),
          ...(machine.cursorFrom && machine.cursorTo ? { cursor: {
            from: machine.cursorFrom,
            to: machine.cursorTo,
            ...(input.script.totalEpisodes ? { totalEpisodes: input.script.totalEpisodes } : {}),
          } } : {}),
          modules: resolved.manifests,
          outputLocale: input.script.locale,
          outputs: [...attemptTargets.values()].map((target) => ({
            docType: target.docType,
            ...(target.episodeNumber ? { episodeNumber: target.episodeNumber } : {}),
            sectionId: target.sectionId,
          })),
          ...(readSections.length ? { readSections } : {}),
          stage: resolved.stage,
          step: resolved.step,
          upstream: input.upstream,
          ...(input.userNotes ? { userNotes: input.userNotes } : {}),
          ...(input.script.creativeNotes?.trim() ? { creativeNotes: input.script.creativeNotes } : {}),
          work: { title: input.script.title, ...(input.script.totalEpisodes ? { totalEpisodes: input.script.totalEpisodes } : {}) },
        })
        await this.runtime.appendEvent({
          accountId: input.accountId,
          id: createId('script_event'),
          payload: {
            attempt: machine.attempt,
            checkpoint: resolved.step.checkpoint,
            modelTier: tier,
            moduleKeys: activeModules.map((module) => module.key),
            moduleNames: moduleNames(),
            outputs: outputDescriptors,
            ...(input.contextSources ? { contextSources: input.contextSources } : {}),
            ...(input.contextMisses?.length ? { contextMisses: input.contextMisses } : {}),
            readSections: readSections.map((section) => ({
              docType: section.docType,
              ...(section.episodeNumber ? { episodeNumber: section.episodeNumber } : {}),
              sectionId: section.sectionId,
            })),
            stage: machine.stage,
            step: machine.step,
            stepRunId: stepRun.id,
            stepTitle: resolved.step.title,
          },
          scriptId: input.script.id,
          timestamp,
          type: 'step.started',
        })
        await this.runtime.appendEvent({
          accountId: input.accountId,
          id: createId('script_event'),
          payload: {
            moduleKeys: activeModules.map((module) => module.key),
            moduleNames: moduleNames(),
            outputs: outputDescriptors,
            phase: 'generating',
            stepRunId: stepRun.id,
            stepTitle: resolved.step.title,
          },
          scriptId: input.script.id,
          timestamp: nowIso(),
          type: 'step.delta',
        })
        assertDeadline()
        const model = await this.gateway.describe?.(input.accountId, credentialBinding, tier)
        const response = { usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0 }, modelId: model?.modelId }
        lastGeneration = { patches: [], report: { title: resolved.step.title, sections: [] } }
        const orderedTargets = [...attemptTargets.values()].sort((a, b) => (a.episodeNumber ?? 0) - (b.episodeNumber ?? 0))
        const compactReadSections = packet.volatile.readSections ? compactScriptReferences(packet.volatile.readSections) : undefined
        let completedTargets = 0
        // Episodes of a batch that read their predecessors are written in order, each one reading the
        // drafts this step just wrote for the earlier ones (within the stage's continuity window).
        const continuity = resolved.stage.episodic?.continuity ?? 0
        const serial = continuity > 0 && orderedTargets.filter(target => target.episodeNumber).length > 1
        const written = new Map<number, string>()
        const final = resolved.step.no === resolved.stage.steps.at(-1)?.no
        // Episodes written in parallel share the stage's system message and the material ahead of
        // the step text: the first goes alone until the model has its prompt, the rest then find it cached.
        const leader = orderedTargets[0]
        const promptCacheKey = `mina-script-${sha(`${input.script.id}:${resolved.stage.stage}`).slice(0, 32)}`
        const warmUp = !serial && orderedTargets.length > 1 ? warmUpGate(WARM_UP_MAX_MS) : undefined
        // Each target is persisted on its own, so a retry reuses whatever already finished.
        const writeTarget = async (target: ScriptStepTarget): Promise<ScriptStepPatch> => {
          assertDeadline()
          // The system message is the stage's; episodes of one batch may load different on-demand
          // modules, which only change the step text that follows the shared material.
          const stableSystem = serializeStableScriptContext(packet)
          const stepText = serializeScriptStepText(packet,
            routedModulesFor(decisions, candidates, target.episodeNumber).filter(module => !resolved.manifests.some(fixed => fixed.key === module.key)).map(promptModule))
          const targetReferences = stableReferenceOrder(episodeReferences(compactReadSections, target.episodeNumber))
          const priorNotes = priorNotesFor(input.priorNotes ?? [], target.episodeNumber)
          const siblingDrafts = serial && target.episodeNumber
            ? [...written].filter(([episode]) => episode < target.episodeNumber! && episode >= target.episodeNumber! - continuity)
              .sort(([a], [b]) => a - b).map(([episodeNumber, content]) => ({ episodeNumber, content }))
            : []
          const delivery = episodeDeliveryContext(packet, target.episodeNumber, targetReferences, final, siblingDrafts)
          const volatile = packet.volatile
          const { work, ...execution } = volatile.execution
          // Shared material first: the work, the author's material, the references and the drafts
          // written before this one lead, so neighbouring steps and episodes share a cacheable
          // prefix; the step's text follows, and this call's own text and requests close it.
          const user = scriptUserMessage({
            ...(work ? { work } : {}),
            upstream: volatile.upstream,
            ...(targetReferences ? { readSections: targetReferences } : {}),
            ...(siblingDrafts.length ? { siblingDrafts } : {}),
          }, stepText, {
            execution,
            ...(volatile.creativeNotes ? { creativeNotes: volatile.creativeNotes } : {}),
            ...('cursor' in delivery ? { cursor: delivery.cursor } : volatile.cursor ? { cursor: volatile.cursor } : {}),
            ...('delivery' in delivery ? { delivery: delivery.delivery } : {}),
            currentSections: volatile.currentSections?.filter(section => section.documentId === target.documentId),
            ...(target.authorEdits?.length ? { authorEdits: target.authorEdits } : {}),
            outputs: volatile.outputs.filter(output => targetKey({ ...output, episodeNumber: output.episodeNumber ?? undefined }) === targetKey(target)),
            ...(volatile.violations ? { violations: volatile.violations } : {}),
            ...(priorNotes.length ? { priorNotes } : {}),
            ...(volatile.userNotes ? { userNotes: volatile.userNotes } : {}),
            ...(attachments?.length ? { attachments } : {}),
          })
          const owner = { accountId: input.accountId, stageRunId: input.stageRun.id, roundId: session.round!.id, stepRunId: stepRun.id }
          const task = await this.runtime.validation.claimTarget({ ...owner, targetCount: orderedTargets.length, timestamp: nowIso(), task: {
            id: createId('generation_target'), documentId: target.documentId, docType: target.docType, sectionId: target.sectionId,
            ...(target.episodeId ? { episodeId: target.episodeId } : {}), ...(target.episodeNumber ? { episodeNumber: target.episodeNumber } : {}),
            ...(input.documentVersions?.[target.documentId] ? { sourceVersion: input.documentVersions[target.documentId] } : {}),
            inputHash: checkHash({ stableSystem, user, model, credentialBinding, inputRefs: input.inputRefs, generationKey: input.generationKey,
              documentVersion: input.documentVersions?.[target.documentId] }),
            stepRunId: stepRun.id, status: 'running', content: '', createdAt: nowIso(), updatedAt: nowIso(),
          } })
          const progressEvent = (phase: string) => this.runtime.appendEvent({ accountId: input.accountId, scriptId: input.script.id,
            id: createId('script_event'), timestamp: nowIso(), type: 'step.delta', payload: { phase, stepRunId: stepRun.id,
              stepTitle: resolved.step.title, documentId: target.documentId, episodeNumber: target.episodeNumber,
              completedTargets, totalTargets: orderedTargets.length, reused: Boolean(task.reusedFromId) } })
          let content = task.content, lastSaved = Date.now()
          let completionSaved = task.status === 'complete'
          const recordUsage = (usage: typeof response.usage) => this.runtime.validation.recordUsage({ accountId: input.accountId,
            stepRunId: stepRun.id, purpose: 'creative', callId: task.id, usage, timestamp: nowIso() })
          if (task.status !== 'complete') {
            const saveCompleted = async (generated: { value: string; modelId?: string }) => {
              content = generated.value
              assertDeadline()
              if (!content.trim()) throw new Error('SCRIPT_CREATIVE_OUTPUT_EMPTY')
              assertSingleEpisodeOutput(content, target.episodeNumber)
              await retryModelResultSave(() => this.runtime.validation.saveTarget({ ...owner, taskId: task.id, content, status: 'complete',
                ...(generated.modelId ? { modelId: generated.modelId } : {}), timestamp: nowIso() }), abortSignal)
              completionSaved = true
            }
            if (warmUp && target !== leader) await warmUp.opened
            await progressEvent('target_started')
            const reading = this.liveText?.open({ scriptId: input.script.id, stepRunId: stepRun.id, callId: task.id,
              documentId: target.documentId, episodeNumber: target.episodeNumber })
            try {
              const generated = await this.gateway.generateCreativeText({ stableSystem, user, tier, credentialBinding, abortSignal, promptCacheKey,
                batch: true,
                deadlineAt: new Date(session.round!.deadline).getTime(),
                ...(input.images?.length ? { images: input.images } : {}),
                onComplete: saveCompleted,
                outputLocale: input.script.locale,
                ...(model ? { expectedConfigurationHash: model.configurationHash } : {}),
                beforeCall: async () => {
                  assertDeadline()
                  if (!await this.runtime.heartbeatStepRun({ ...owner, timestamp: nowIso() })) throw new Error('SCRIPT_GENERATION_ROUND_STALE')
                },
                trace: { accountId: input.accountId, scriptId: input.script.id, stepRunId: stepRun.id, callId: task.id, purpose: 'creative', attempt: machine.attempt,
                  ...(target.episodeNumber ? { episodeNumber: target.episodeNumber } : {}) },
                onDelta: async delta => {
                  if (target === leader && delta.trim()) warmUp?.open()
                  content += delta
                  reading?.push(delta)
                  if (Date.now() - lastSaved >= 500) {
                    await this.runtime.validation.saveTarget({ ...owner, taskId: task.id, content, status: 'running', timestamp: nowIso() })
                    lastSaved = Date.now()
                  }
                },
              })
              content = generated.value
              await recordUsage(generated.usage)
              for (const key of ['promptTokens', 'completionTokens', 'cachedTokens'] as const) response.usage[key] += generated.usage[key]
              response.modelId = generated.modelId ?? response.modelId
              if (!completionSaved) await saveCompleted(generated)
            } catch (error) {
              const usage = scriptModelFailureUsage(error)
              if (usage) await recordUsage(usage)
              if (!completionSaved) await this.runtime.validation.saveTarget({ ...owner, taskId: task.id, content, status: 'failed',
                errorCode: scriptFailureCode(error), errorDetails: modelFailureDetails(error), timestamp: nowIso() }).catch(() => { /* 旧执行者失去所有权后不能改写。 */ })
              await progressEvent('target_failed')
              throw error
            } finally {
              reading?.close()
            }
          }
          assertSingleEpisodeOutput(content, target.episodeNumber)
          if (target.episodeNumber) written.set(target.episodeNumber, content)
          completedTargets += 1
          await progressEvent('target_completed')
          return { docType: target.docType, sectionId: target.sectionId, replacement: content,
            ...(target.episodeNumber ? { episodeNumber: target.episodeNumber } : {}) }
        }
        // Each target owns an independent text, so targets run in parallel. Dispatch only as many as
        // the paying pool can run; shared admission still arbitrates other batches.
        // A serial batch stops at its first failure: a later episode would otherwise be written without
        // the predecessor it reads. Finished targets are saved either way and reused on retry.
        const settled = serial ? await settleInOrder(orderedTargets, writeTarget, abortSignal)
          : await settleWithConcurrency(orderedTargets, await this.gateway.batchConcurrency?.(input.accountId, credentialBinding, tier) ?? (() => 1),
            target => target === leader && warmUp ? writeTarget(target).finally(warmUp.open) : writeTarget(target), abortSignal)
        const failed = settled.find((result): result is PromiseRejectedResult => result.status === 'rejected')
        if (failed) throw failed.reason
        lastGeneration.patches.push(...settled.map(result => (result as PromiseFulfilledResult<ScriptStepPatch>).value))
        lastGeneration = ScriptStepOutcomeSchema.parse(lastGeneration)
        await this.runtime.appendEvent({
          accountId: input.accountId,
          id: createId('script_event'),
          payload: { phase: 'validating', stepRunId: stepRun.id, stepTitle: resolved.step.title },
          scriptId: input.script.id,
          timestamp: nowIso(),
          type: 'step.delta',
        })
        validateGenerationTargets(lastGeneration, attemptTargets)
        const proposedByDocument = new Map<string, ScriptContextDocument>()
        for (const patch of lastGeneration.patches) {
          const target = attemptTargets.get(targetKey(patch))
          if (!target) throw new Error(`SCRIPT_STEP_TARGET_MISSING:${targetKey(patch)}`)
          const content = patch.replacement
          proposedByDocument.set(target.documentId, {
            contentFormat: target.contentFormat,
            content,
            docType: target.docType,
            ...(target.episodeNumber ? { episodeNumber: target.episodeNumber } : {}),
            id: target.documentId,
          })
        }
        // Delivery checks see complete platform-bound documents after every target finishes.
        const context = { ...baseValidationContext, documents: baseValidationContext.documents.map((document) => ({
          ...document, content: proposedByDocument.get(document.id)?.content ?? document.content,
        })) }
        const results = runScriptSystemContracts({ context, targets: [...attemptTargets.values()] })
        const tokens = response.usage.promptTokens + response.usage.completionTokens
        const state = await this.runtime.validation.read(input.accountId, input.stageRun.id)
        const round = state.round!
        const decision = decideScriptValidation({ results })
        const validationRunId = createId('validation_run')
        await this.runtime.validation.record({ roundId: round.id, generation: lastGeneration, tokens, generationAttempt: true,
          candidate: { comparisonBases: Object.fromEntries([...attemptTargets.values()].map(target => [target.documentId, target.content])), validationRunId, checkpoint: resolved.step.checkpoint, status: 'pending', latencyMs: Date.now() - started,
            ...(input.stageRun.pendingStepRunId ? { revisionBaseStepRunId: input.stageRun.pendingStepRunId } : {}),
            ...(response.modelId ? { modelId: response.modelId } : {}), inputRefs: input.inputRefs ?? [],
            ...(input.basisRefs && Object.keys(input.basisRefs).length ? { basisRefs: input.basisRefs } : {}),
            targets: [...attemptTargets.values()].map(({ documentId, docType, sectionId, episodeId, episodeNumber }) => ({ documentId, docType, sectionId,
              ...(episodeId ? { episodeId } : {}), ...(episodeNumber ? { episodeNumber } : {}),
              mode: resolved.step.writes.find((write) => write.docType === docType && write.sectionId === sectionId)?.mode ?? 'transform' })),
          }, run: {
          id: validationRunId, accountId: input.accountId, stageRunId: input.stageRun.id, stepRunId: stepRun.id,
          configId: round.configId, mode: 'active', inputSnapshot: { documents: scriptValidationSnapshotDocuments(context.documents),
            facts: context.facts, step: context.step, when: context.when,
            targets: [...attemptTargets.values()].map(({ documentId, docType, sectionId }) => ({ documentId, docType, sectionId })) },
          inputHash: checkHash({ context, configId: round.configId }), results, decision, createdAt: nowIso(),
        } })
        const materialized = await this.materializer.materialize({ accountId: input.accountId, scriptId: input.script.id,
          stage: input.stageRun.stage, roundId: round.id, recover: false, timestamp: nowIso() })
        machine = toMachineState(materialized, input.script.totalEpisodes)
        const delivered = await this.requireRun(input)
        // The drafts are delivered; the author reply follows on its own and never holds them back.
        if (orderedTargets.length && !input.quiet) this.replies.track(this.deliverReply({ input, stepRunId: stepRun.id, attempt: machine.attempt, tier, credentialBinding,
          ...(model ? { configurationHash: model.configurationHash } : {}), sessionId: delivered.sessionId,
          stepTitle: resolved.step.title, instruction: resolved.step.instruction, methods: Object.values(moduleNames()),
          drafts: lastGeneration.patches.map(patch => ({ docType: patch.docType, episodeNumber: patch.episodeNumber,
            before: attemptTargets.get(targetKey(patch))?.content ?? '', after: patch.replacement })) }))
        return { generation: lastGeneration, stageRun: delivered }
      } catch (error) {
        await this.runtime.failStepRun({
          accountId: input.accountId, stageRunId: input.stageRun.id, roundId: session.round!.id, stepRunId: stepRun.id,
          errorCode: scriptFailureCode(error, 'SCRIPT_STEP_FAILED'),
          errorMessage: error instanceof Error ? error.message : String(error),
          timestamp: nowIso(), latencyMs: Date.now() - started,
        })
        throw error
      } finally {
        lease.stop()
      }
    }
    throw new Error(`SCRIPT_STEP_NOT_RUNNABLE:${machine.status}`)
  }

  /** Resolves once every author reply that is still being written has been delivered or given up. */
  drainReplies(): Promise<void> { return this.replies.settled() }

  /**
   * The author reply for a delivered step. It runs after the drafts are proposed, so its latency or
   * failure never holds them back; it lands as its own message in the same turn.
   */
  private async deliverReply(input: {
    input: ScriptStepRunnerInput; stepRunId: string; attempt: number; tier: ScriptModelTier; credentialBinding: ScriptCredentialBinding
    configurationHash?: string; sessionId?: string | undefined; stepTitle: string; instruction?: string | undefined
    methods: string[]
    drafts: Array<{ docType: string; episodeNumber?: number | undefined; before: string; after: string }>
  }): Promise<void> {
    const { input: run, stepRunId } = input
    const callId = `${SCRIPT_REPLY_CALL_PREFIX}${stepRunId}`
    const failures: ScriptAuxiliaryFailure[] = []
    let failurePhase: ScriptAuxiliaryPhase = 'prepare'
    const reportFailure = (failure: ScriptAuxiliaryFailure) => {
      failures.push(failure)
      logScriptAuxiliaryFailure({ accountId: run.accountId, scriptId: run.script.id, stepRunId, purpose: 'author_reply' }, failure)
    }
    const event = (phase: 'reply_started' | 'reply_completed' | 'reply_failed') => this.runtime.appendEvent({ accountId: run.accountId,
      scriptId: run.script.id, id: createId('script_event'), type: 'step.delta', timestamp: nowIso(),
      payload: { phase, stepRunId, stepTitle: input.stepTitle,
        ...(phase === 'reply_failed' && failures.length ? { failure: failures[0], ...(failures.length > 1 ? { secondaryFailures: failures.slice(1) } : {}) } : {}) } }).catch(() => undefined)
    try {
      await event('reply_started')
      // The author's request is this turn's note. Only the script's very first step answers the
      // premise it was created with; later steps that the author merely continued have no request.
      const firstStep = run.stageRun.stage === 1 && run.stageRun.step === 1
      const context = scriptReplyContext({ locale: run.script.locale, stepTitle: input.stepTitle, instruction: input.instruction,
        userNotes: run.userNotes ?? (firstStep ? run.script.initialInput : undefined), drafts: input.drafts,
        priorNotes: priorNotesFor(run.priorNotes ?? []), methods: input.methods,
        ...(run.script.creativeNotes?.trim() ? { creativeNotes: run.script.creativeNotes } : {}) })
      failurePhase = 'generation'
      const reply = await generateScriptReply(this.gateway, { ...context, tier: input.tier, credentialBinding: input.credentialBinding,
        maxOutputTokens: SCRIPT_REPLY_MAX_OUTPUT_TOKENS,
        ...(input.configurationHash ? { expectedConfigurationHash: input.configurationHash } : {}),
        trace: { accountId: run.accountId, scriptId: run.script.id, stepRunId, callId, purpose: 'author_reply', attempt: input.attempt },
      }, usage => this.runtime.validation.recordUsage({ accountId: run.accountId, stepRunId, purpose: 'author_reply', callId, usage, timestamp: nowIso() }), reportFailure)
      failurePhase = 'persist'
      if (reply && input.sessionId) {
        await this.runtime.appendMessage({ accountId: run.accountId, sessionId: input.sessionId, stepRunId, role: 'agent', kind: 'step_report',
          id: createId('script_message'), timestamp: nowIso(), body: { type: 'step_report', title: input.stepTitle, moduleKeys: [], status: 'succeeded',
            sections: [{ id: 'assistant_reply', title: run.script.locale === 'zh-Hans' ? '回复' : 'Reply', content: reply }] } })
      }
      await event(reply ? 'reply_completed' : 'reply_failed')
    } catch (error) {
      // The drafts are already delivered; a reply that cannot be saved is simply absent.
      if (failures.at(-1)?.failurePhase !== 'usage') reportFailure(scriptAuxiliaryFailure(error, failurePhase, callId))
      await event('reply_failed')
    }
  }

  private async structuredForStep<T>(input: ScriptStructuredModelInput<T>) {
    const recordUsage = (usage: { promptTokens: number; completionTokens: number; cachedTokens: number }) =>
      this.runtime.validation.recordUsage({ accountId: input.trace.accountId, stepRunId: input.trace.stepRunId!,
        purpose: input.trace.purpose === 'router' ? 'router' : 'creative', ...(input.trace.callId ? { callId: input.trace.callId } : {}), usage, timestamp: nowIso() })
    let response
    try {
      response = await this.gateway.extractStructuredData(input)
    } catch (error) {
      const usage = scriptModelFailureUsage(error)
      if (usage) await recordUsage(usage)
      throw error
    }
    await recordUsage(response.usage)
    return response
  }

  /** What the router reads: the step's own material, whole. */
  private routerRequest(input: ScriptStepRunnerInput, step: ScriptStepRunnerInput['playbook']['stages'][number]['steps'][number],
    candidates: ScriptStepRunnerInput['playbook']['modules'], targets: ScriptStepTarget[]): ScriptRouterRequest {
    const zh = input.script.locale === 'zh-Hans'
    const pieces: ScriptRouterMaterial[] = [
      ...(input.upstream.trim() ? [{ title: zh ? '初始素材' : 'Initial material', source: 'initial_input', text: input.upstream }] : []),
      ...(input.readSections ?? []).map(section => ({
        title: section.source?.title ?? section.docType,
        source: section.source ? `stage ${section.source.stage}${section.source.step ? ` · step ${section.source.step}` : ''}` : 'reference',
        text: section.content,
        ...(section.episodeNumber ? { episodeNumber: section.episodeNumber } : {}),
      })),
      ...targets.map(target => ({ title: step.title, source: 'current_draft', text: target.content,
        ...(target.episodeNumber ? { episodeNumber: target.episodeNumber } : {}) })),
    ]
    const episodes = [...new Set(targets.flatMap(target => target.episodeNumber ? [target.episodeNumber] : []))].sort((a, b) => a - b)
    return {
      candidates: candidates.map(module => ({ key: module.key, name: module.name, activateWhen: module.activateWhen })),
      step: { title: step.title, instruction: step.instruction },
      userNotes: input.userNotes,
      priorNotes: priorNotesFor(input.priorNotes ?? []),
      creativeNotes: input.script.creativeNotes ?? undefined,
      material: routerMaterial(pieces),
      episodes: episodes.length > 1 || targets.some(target => target.episodeNumber) ? episodes : [],
    }
  }

  private async routingEvent(input: ScriptStepRunnerInput, stepRunId: string, stepTitle: string,
    phase: 'routing_started' | 'routing_completed' | 'routing_failed', payload: Record<string, unknown>) {
    await this.runtime.appendEvent({ accountId: input.accountId, scriptId: input.script.id, id: createId('script_event'),
      timestamp: nowIso(), type: 'step.delta', payload: { phase, stepRunId, stepTitle, ...payload } }).catch(() => undefined)
  }

  private async routeModules(
    input: ScriptStepRunnerInput,
    request: ScriptRouterRequest,
    credentialBinding: ScriptCredentialBinding,
    owner: { stepRunId: string; attempt: number; abortSignal: AbortSignal },
  ) {
    return this.structuredForStep({
      outputLocale: input.script.locale,
      abortSignal: owner.abortSignal,
      deadlineAt: Date.now() + SCRIPT_ROUTER_BUDGET_MS,
      credentialBinding,
      schema: ScriptRouterAnswerSchema,
      stableSystem: SCRIPT_MODULE_ROUTER_PROTOCOL,
      tier: 'fast',
      trace: { accountId: input.accountId, attempt: owner.attempt, purpose: 'router', scriptId: input.script.id, stepRunId: owner.stepRunId, callId: `router_${owner.stepRunId}` },
      user: routerUserMessage(request),
    })
  }

  async recoverCandidate(input: { accountId: string; scriptId: string; stage: number; expectedStateRevision?: number }) {
    const stage = await this.runtime.findStageRun(input.accountId, input.scriptId, input.stage)
    if (!stage?.generationRoundId || stage.status !== 'awaiting_checkpoint' || stage.pendingStepRunId) return null
    const state = await this.runtime.validation.read(input.accountId, stage.id)
    if (!state.round?.candidate || !state.round.lastGeneration || state.round.candidate.status === 'proposed') return null
    return this.materializer.materialize({ ...input, roundId: state.round.id, recover: true, timestamp: nowIso() })
  }

  private async requireRun(input: ScriptStepRunnerInput) {
    const run = await this.runtime.findStageRun(input.accountId, input.script.id, input.stageRun.stage)
    if (!run) throw new Error('SCRIPT_STAGE_RUN_LOST')
    return run
  }

  /** A step pins the paying pool; the gateway picks a channel from it for every call. */
  private bindingFor(credential?: ActiveBinding, model?: string): ScriptCredentialBinding {
    return { source: credential?.source ?? 'system', ...(model ? { model } : {}) }
  }
}
