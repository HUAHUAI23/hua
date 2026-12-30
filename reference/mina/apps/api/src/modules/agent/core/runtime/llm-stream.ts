import { Output, jsonSchema, streamText, tool, type LanguageModel, type ModelMessage } from 'ai'
import { NATIVE_TOOLS_SUSPECT_FAILURES, NativeToolCallingRejectedError, isToolCallingRejection } from '../../../../lib/ai/tool-calling'
import { createHash } from 'node:crypto'
import type { ZodType } from 'zod'
import type { LlmCallPurpose } from '@mina/contracts/modules/agent/llm-trace'
import { InsufficientCreditsError } from '../../../billing/billing.repository'
import { AiFailureDetailsSchema, modelCallProgressData, type ModelCallDiagnostics, type ModelCallProgress, type ModelExecutionLimits } from '@mina/contracts/schemas/model-call'
import { withMandatoryOutputLanguage } from '../../../../lib/ai/output-language'

import type { AiChatModelFactory } from '../../../chat/ai-chat-provider'
import { CREDENTIAL_PROVIDER_FAILURE_MESSAGE } from '../../../ai-credentials/credential-errors'
import { describeUpstreamFailure, streamFailure, taggedUpstreamDetailOnChain, upstreamFailureDetail, upstreamFailureParams } from '../../../../lib/ai/upstream-failure'
import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import {
  ClassifiedChatAssistantError,
  classifyChatAssistantError,
  toClassification,
  type ChatAssistantErrorClassification,
} from '../../../chat/chat-error-classifier'
import type { ChainRuntimeDeps } from '../chain-module'
import { serializeModelMessages } from './llm-trace'
import { withAbort } from '../../../chat/run-control'
import { SupersededAssistantRunError } from '../../../chat/superseded-assistant-run'
import { chainRunId, publishStep, type StepData } from './step-events'
import { createModelCallControl, waitForModelRetry, ModelCallBudget, type ModelCallKind } from '../../../../lib/ai/call-policy'
import { assertCompleteModelOutput, assertModelOutputSize, inheritModelFailureEvidence, isLocalRequestError, ModelCallError } from '../../../../lib/ai/model-errors'
import { modelFailureDiagnostics, modelResponseDiagnostics, promptCacheDiagnostics } from '../../../../lib/ai/call-diagnostics'
import { isStructuredOutputRejection, portableOutputSchema, supportsNativeShape } from '../../../../lib/ai/structured-output'
import { modelProviderQueue, type ModelProviderLease } from '../../../../lib/ai/provider-queue'
import { lastRouteOf, routeDiagnostics, RoutedLanguageModel } from '../../../../lib/ai/routed-language-model'
import { prepareModelRequest } from '../../../../lib/ai/prepared-model-request'
export { requestComposition } from '../../../../lib/ai/prepared-model-request'
import { retryModelResultSave } from '../../../../lib/ai/persist-retry'
import { observeModelCall } from '../../../../lib/ai/model-call-observer'


/** The capacity a queued call is waiting on, when the admission can say. */
const queueCapacityData = (factory: ChainRuntimeDeps['modelFactory']): { modelQueueCapacity?: number } => {
  const capacity = (factory.admission?.() ?? modelProviderQueue).capacity?.(factory.concurrencySlots?.() ?? 1)
  return capacity ? { modelQueueCapacity: capacity } : {}
}

export const MAX_ASSISTANT_TEXT_CHARS = 20_000
export const MAX_DOCUMENT_TEXT_CHARS = 500_000

const DEFAULT_STREAM_MAX_ATTEMPTS = 3
const streamRetryDelayMs = (attempt: number): number =>
  process.env.NODE_ENV === 'test' ? 0 : Math.min(2_000, 250 * 2 ** (attempt - 1))
/** An upstream that said it is busy gets a few seconds before the same request goes again. */
const busyRetryDelayMs = (attempt: number): number =>
  process.env.NODE_ENV === 'test' ? 0 : 5_000 * attempt

const STEP_PREVIEW_FLUSH_MS = 80
const STEP_PREVIEW_MAX_CHARS = 600

export const clampAssistantText = (text: string): string => {
  assertModelOutputSize(text, MAX_ASSISTANT_TEXT_CHARS)
  return text.trim()
}

export const requireChainModel = (modelFactory: AiChatModelFactory): LanguageModel => {
  const model = modelFactory.createModel()
  if (!model) {
    throw new ClassifiedChatAssistantError(toClassification(
      'AI_NOT_CONFIGURED',
      'AI is not configured for this Mina instance.',
    ))
  }
  return model
}

export interface ChainTextRequest {
  onProgress?: (progress: ModelCallProgress) => void
  executionLimits?: ModelExecutionLimits
  /** Step event payload data (chain key, item index, ...). */
  data?: StepData
  messages: ModelMessage[]
  /**
   * Wire for final user-facing text: deltas go to the assistant
   * message stream instead of step previews when present.
   */
  onText?: (delta: string, text: string) => void | Promise<void>
  /**
   * How many times this call may be attempted. A retry only happens
   * when the provider error is classified retryable and nothing has
   * been forwarded to `onText` yet, so a caller that streams into a
   * user-visible message can never receive the same prose twice.
   * Callers with their own retry loop pass 1.
   */
  maxAttempts?: number
  kind?: ModelCallKind
  maxCharacters?: number
  maxOutputTokens?: number
  temperature?: number
  visibility?: 'platform_restricted'
  budget?: ModelCallBudget
  outputSchema?: ZodType
  /** Disable protocol fallback for callers whose own call budget must stay fixed. */
  allowStructuredOutputFallback?: boolean
  reuseCompleted?: (raw: string) => boolean
  resumeKey?: string
  /** What the finished call consumed, as the provider reported it (absent fields were not reported). */
  onUsage?: (usage: { inputTokens?: number | undefined; outputTokens?: number | undefined }) => void
  purpose: LlmCallPurpose
  stepId: string
  system: string
  /**
   * `free`: the conversation's own prompts decide the language (free chat). Every other call
   * carries the platform's mandatory output-language protocol.
   */
  outputLanguage?: 'mandatory' | 'free'
  /** Native tools for agent loops. The owner executes calls after this model step. */
  tools?: readonly { name: string; description: string; inputSchema: Record<string, unknown> }[]
  onToolCalls?: (calls: readonly { id: string; name: string; args: unknown }[]) => void
  /** `required`: the model must call one of the tools (a step asking for the call a reply left out). */
  toolChoice?: 'auto' | 'required'
  logicalStepId?: string
  /** Shared across compression, protocol switches, transport retries and completion for one offer. */
  nextStepAttempt?: () => number
  toolProtocol?: 'native' | 'envelope' | 'none'
  /** The pool route that served a completed call; not called for a reply replayed from the resume cache. */
  onRoute?: (routeId: string) => void
  /**
   * A stable key for calls that share a long prefix (one agent session): upstreams that support it
   * keep that prefix cached. A hint only; an upstream that refuses it gets the call without it.
   */
  promptCacheKey?: string
}

/**
 * A failure on the person's own connection: the raw text is dropped, and what their upstream said
 * is kept redacted (its key was already scrubbed from the body by the connection's fetch), so they
 * can take it to their provider.
 */
const userConnectionFailure = (classified: ClassifiedChatAssistantError, error: unknown, connection?: string): ClassifiedChatAssistantError => {
  const detail = taggedUpstreamDetailOnChain(error) ?? upstreamFailureDetail(error)
  // `provider` names whose words they are: the connection as the person named it.
  const params = { ...upstreamFailureParams(detail), ...(connection ? { provider: connection } : {}) }
  return new ClassifiedChatAssistantError({
    ...classified.classification,
    debugMessage: describeUpstreamFailure(CREDENTIAL_PROVIDER_FAILURE_MESSAGE.replace(/\.$/, ''), detail),
    ...(Object.keys(params).length ? { params: { ...classified.classification.params, ...params } } : {}),
  })
}

type StreamDeps = Pick<ChainRuntimeDeps, 'credentialBinding' | 'llmTrace' | 'modelFactory' | 'knowledgeContext' | 'knowledgeRuntime' | 'knowledgeBinding' | 'reasoningEffort'>

/**
 * The one place every model call in the agent goes through. Streams
 * tokens (to the message for text chains via `onText`, otherwise as
 * throttled step preview events), emits the step lifecycle, and
 * records the full call — request, response, usage, timing — to the
 * LLM trace, success or failure.
 */
/**
 * Token usage on a step, for everyone who can see the conversation: what a turn cost is the
 * author's to know even when prompts and models stay hidden.
 */
const stepUsageData = (usage: { inputTokens?: number | undefined; outputTokens?: number | undefined; totalTokens?: number | undefined } | undefined) => {
  const total = usage?.totalTokens ?? (usage?.inputTokens !== undefined || usage?.outputTokens !== undefined ? (usage.inputTokens ?? 0) + (usage.outputTokens ?? 0) : undefined)
  return { ...(total !== undefined ? { totalTokens: total } : {}),
    ...(usage?.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
    ...(usage?.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}) }
}

const EDGE_NOISE = /^[\s\u200B\u200C\u200D\u2060\uFEFF]+|[\s\u200B\u200C\u200D\u2060\uFEFF]+$/g

export const streamChainText = async (
  deps: StreamDeps,
  input: GenerateAssistantMessageInput,
  request: ChainTextRequest,
): Promise<string> => {
  const knowledge = deps.knowledgeContext, restricted = Boolean(knowledge?.text) || request.visibility === 'platform_restricted'
  if (restricted && deps.knowledgeBinding) await deps.knowledgeRuntime?.assertUsable?.(deps.knowledgeBinding)
  if (restricted) request = { ...request, data: { ...request.data, visibility: 'platform_restricted' }, system: knowledge?.text ? `${request.system}\n\n${knowledge.text}` : request.system }
  // Also covers auxiliary calls and repairs that bypass prompt-pack assembly.
  let wireSchema: ReturnType<typeof portableOutputSchema> | undefined
  if (request.outputSchema) {
    try { wireSchema = portableOutputSchema(request.outputSchema) }
    catch { /* Custom local validators can use the text protocol without a provider schema. */ }
  }
  const requestedSystem = request.system + (wireSchema
    ? `\nReturn exactly one JSON object matching this shape. Do not include prose or Markdown fences.\n${JSON.stringify(wireSchema.jsonSchema)}` : '')
  const system = request.outputLanguage === 'free' ? requestedSystem : withMandatoryOutputLanguage(requestedSystem, input.locale ?? 'en')
  const specs = request.tools?.length && (request.toolProtocol === 'native' || deps.modelFactory.toolCallingSupported?.() !== false)
    ? request.tools : undefined
  const model = requireChainModel(deps.modelFactory)
  const providerName = deps.modelFactory.providerName()
  const configuredModelId = typeof model === 'string' ? model : model.modelId
  const limits = deps.modelFactory.requestLimits?.() ?? {}
  const window = deps.modelFactory.contextWindowTokens?.()
  const effectiveLimits = { ...limits, ...(window && Number.isFinite(window)
    ? { contextWindowTokens: Math.min(window, limits.contextWindowTokens ?? Infinity) } : {}) }
  const prepared = prepareModelRequest({
    system, messages: request.messages, provider: providerName, model: configuredModelId, limits: effectiveLimits,
    ...(specs ? { tools: specs, toolChoice: request.toolChoice ?? 'auto' } : {}),
    ...(request.maxOutputTokens !== undefined ? { maxOutputTokens: request.maxOutputTokens } : {}),
  })
  type NativeToolSet = NonNullable<Parameters<typeof streamText>[0]['tools']>
  const nativeTools: NativeToolSet | undefined = prepared.tools
    ? Object.fromEntries(prepared.tools.map(spec => [spec.name, tool({ description: spec.description, inputSchema: jsonSchema(spec.inputSchema) })])) as unknown as NativeToolSet
    : undefined
  const traceMessages = serializeModelMessages(prepared.messages)
  const limitKey = Object.keys(effectiveLimits).length
    ? [[effectiveLimits.contextWindowTokens, effectiveLimits.maxInputCharacters, effectiveLimits.maxOutputTokens]] : []
  const requestHash = createHash('sha256').update(JSON.stringify([prepared.fingerprint,
    deps.modelFactory.configurationHash?.(), prepared.model, prepared.provider, request.stepId,
    deps.credentialBinding?.source, deps.credentialBinding?.versionId, request.maxOutputTokens, request.temperature, ...limitKey, ...(knowledge?.text ? [knowledge.id, knowledge.hash] : [])])).digest('hex')
  const resumeHash = request.resumeKey ? createHash('sha256').update(JSON.stringify([system, request.resumeKey,
    deps.modelFactory.configurationHash?.(), configuredModelId, providerName,
    deps.credentialBinding?.source, deps.credentialBinding?.versionId, request.maxOutputTokens, request.temperature, ...limitKey, ...(knowledge?.text ? [knowledge.id, knowledge.hash] : [])])).digest('hex') : requestHash
  if (request.reuseCompleted && input.run && deps.llmTrace.findCompleted && request.messages.every(message =>
    typeof message.content === 'string' || message.content.every(part => part.type === 'text'))) {
    await input.control?.assertActive()
    // Opt-in metadata extraction can resume when the studio queue creates a new run.
    // Full input/configuration fingerprints and account/thread scope prevent stale or cross-project reuse.
    const recover = deps.llmTrace.findCompleted({ accountId: input.accountId, runId: input.run.id,
      ...(input.thread ? { threadId: input.thread.id } : {}), requestHash: resumeHash })
    const cached = await (input.control ? withAbort(recover, input.control.signal) : recover)
    if (cached !== undefined && request.reuseCompleted(cached)) {
      await input.control?.assertActive()
      publishStep(input, request.stepId, 'llm', 'complete', { data: { ...request.data, reused: true } })
      return cached
    }
  }
  // Optional hints go only through routed pools, which drop a hint their upstream refuses and send
  // the call again; a direct connection gets the request exactly as before.
  const routed = typeof model !== 'string' && model instanceof RoutedLanguageModel
  // Calls of one chain in one conversation share their long prefix (the prompt pack, the episode's
  // documents, its assets); one key keeps them on the upstream's cache instead of scattering them.
  const cacheKey = request.promptCacheKey ?? (input.thread?.id
    ? `mina-${createHash('sha256').update(`${input.run?.chainKey ?? 'chain'}:${input.thread.id}`).digest('hex').slice(0, 32)}` : undefined)
  const hints = routed ? {
    ...(cacheKey ? { prompt_cache_key: cacheKey.slice(0, 64) } : {}),
  } : {}
  const hintOptions = routed && (Object.keys(hints).length || deps.reasoningEffort) ? {
    ...(deps.reasoningEffort ? { openaiCompatible: { reasoningEffort: deps.reasoningEffort } } : {}),
    ...(Object.keys(hints).length ? { [providerName]: hints } : {}),
  } : undefined
  const maxAttempts = Math.max(1, request.maxAttempts ?? DEFAULT_STREAM_MAX_ATTEMPTS)
  const modes = wireSchema ? (deps.modelFactory.structuredOutputModes?.() ?? ['text' as const])
    .filter(mode => mode !== 'schema' || supportsNativeShape(wireSchema.jsonSchema)) : ['text' as const]
  const budget = request.budget ?? new ModelCallBudget(Math.max(maxAttempts, modes.length))
  let modeIndex = 0, callAttempt = 0
  // Counted across attempts, never reset: once a delta has reached the
  // consumer this call is no longer safe to restart.
  let forwarded = 0
  let lastError: unknown
  for (let attempt = 1; attempt <= maxAttempts; attempt += 1) {
  const mode = modes[modeIndex] ?? 'text'
  await input.control?.assertActive()
  const attemptData = request.data && attempt > 1
    ? { ...request.data, retryAttempt: attempt }
    : request.data
  const startedAt = new Date()
  const callId = `agent_llm_call_${crypto.randomUUID()}`
  publishStep(input, request.stepId, 'llm', 'start', { data: { ...attemptData,
    modelState: 'queued', modelCallStartedAt: startedAt.getTime(), modelObservedAt: startedAt.getTime(),
    ...queueCapacityData(deps.modelFactory),
    modelTextCharacters: 0, modelReasoningEvents: 0, modelProgressEvents: 0,
    requestCharacters: prepared.requestCharacters,
    model: configuredModelId, attempt: input.run?.attempt ?? 1,
    ...(input.control ? { deadlineAt: new Date(input.control.deadlineAt).toISOString() } : {}),
  } })
  let text = ''
  let finishReason: string | undefined
  let generationCompleted = false
  let knownUsage: { inputTokens?: number | undefined; outputTokens?: number | undefined; totalTokens?: number | undefined; reasoningTokens?: number | undefined } | undefined
  let diagnostics: ModelCallDiagnostics = { protocolMode: mode, callAttempt: request.nextStepAttempt?.() ?? ++callAttempt,
    providerRequestStarted: false,
    requestHash,
    ...(request.resumeKey ? { resumeHash } : {}),
    callKind: request.kind ?? (request.purpose === 'compact' ? 'auxiliary' : 'creative'),
    requestCharacters: prepared.requestCharacters,
    requestComposition: prepared.composition, estimatedInputTokens: prepared.estimatedInputTokens,
    ...(request.logicalStepId ? { logicalStepId: request.logicalStepId } : {}),
    toolProtocol: nativeTools ? 'native' : request.toolProtocol === 'envelope' ? 'envelope' : 'none',
    ...(hintOptions && 'prompt_cache_key' in hints ? { promptCacheKeySent: true } : {}),
    ...(hintOptions && deps.reasoningEffort ? { reasoningEffort: deps.reasoningEffort } : {}) }
  let phase: NonNullable<ModelCallDiagnostics['failurePhase']> = 'transport'
  let callControl: ReturnType<typeof createModelCallControl> | undefined
  let capacity: ModelProviderLease | undefined
  let lastPreviewAt = 0
  const emitPreview = () => {
    if (request.onText) {
      return
    }
    const now = Date.now()
    if (now - lastPreviewAt < STEP_PREVIEW_FLUSH_MS) {
      return
    }
    lastPreviewAt = now
    publishStep(input, request.stepId, 'llm', 'delta', {
      data: { ...attemptData, ...modelCallProgressData(callControl?.progress()) },
      preview: text.slice(-STEP_PREVIEW_MAX_CHARS),
    })
  }
  const recordCall = async (outcome: {
    pending?: boolean
    error?: ChatAssistantErrorClassification
    finishReason?: string
    inputTokens?: number
    modelId?: string
    outputTokens?: number
    totalTokens?: number
  }): Promise<void> => {
    const messageId = input.run?.assistantMessageId
    const threadId = input.thread?.id
    if (!input.run || !messageId || !threadId) {
      return
    }
    const finishedAt = new Date()
    const recordedReason = outcome.finishReason ?? finishReason
    const usage = { ...knownUsage, ...outcome }
    const record = outcome.pending ? deps.llmTrace.begin?.bind(deps.llmTrace) : deps.llmTrace.record.bind(deps.llmTrace)
    // A pool picks its channel per call; the binding only knows the pool.
    const route = outcome.pending ? undefined : lastRouteOf(model)
    const credentialVersionId = route?.credentialVersionId ?? deps.credentialBinding?.versionId
    await record?.({
      callId,
      ...(input.run.budgetDelegation
        ? { origin: { kind: 'delegated' as const, delegation: input.run.budgetDelegation } }
        : input.run.chainKey === 'agent.turn' ? { origin: { kind: 'session' as const } }
        : input.run.callerContext ? { origin: { kind: 'unresolved' as const } } : {}),
      promptSource: input.run.promptSource ?? 'system',
      ...(restricted ? { visibility: 'platform_restricted' as const, ...(knowledge?.id ? { knowledgeContextSnapshotId: knowledge.id } : {}) } : {}),
      accountId: input.accountId,
      attempt: input.run.attempt ?? 1,
      ...(input.run.chainKey ? { chainKey: input.run.chainKey } : {}),
      credentialSource: deps.credentialBinding?.source ?? 'system',
      ...(credentialVersionId ? { credentialVersionId } : {}),
      durationMs: finishedAt.getTime() - startedAt.getTime(),
      diagnostics: { ...diagnostics, ...callControl?.diagnostics(), receivedCharacters: diagnostics.receivedCharacters ?? text.length,
        ...(knownUsage?.reasoningTokens !== undefined ? { reasoningTokens: knownUsage.reasoningTokens } : {}),
        ...(route ? { route: routeDiagnostics(route) } : {}),
        usageKnown: usage.inputTokens !== undefined && usage.outputTokens !== undefined,
        ...(outcome.error ? { failurePhase: phase } : {}) },
      ...(outcome.error ? { errorCode: outcome.error.code, errorMessage: outcome.error.debugMessage,
        ...(outcome.error.origin === 'application' ? { errorOrigin: 'application' as const } : {}) } : {}),
      ...(recordedReason ? { finishReason: recordedReason } : {}),
      finishedAt,
      ...(usage.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
      messageId,
      modelId: request.purpose.startsWith('knowledge_') ? configuredModelId : outcome.modelId ?? configuredModelId,
      ...(usage.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
      providerName,
      purpose: request.purpose,
      requestMessages: traceMessages,
      requestSystem: prepared.system,
      responseText: text,
      runId: chainRunId(input),
      startedAt,
      stepId: request.stepId,
      threadId,
      ...(usage.totalTokens !== undefined ? { totalTokens: usage.totalTokens } : {}),
    })
  }
  try {
    const requestBudget = prepared.budget()
    diagnostics = { ...diagnostics, ...requestBudget }
    phase = 'persist'
    await retryModelResultSave(() => recordCall({ pending: true, finishReason: 'pending' }), input.control?.signal)
    // streamText forwards stream errors to onError instead of
    // throwing from the async iterator; capture and rethrow so a
    // provider failure fails the run instead of ending it silently.
    let streamError: unknown
    phase = 'queue'
    capacity = await (deps.modelFactory.admission?.() ?? modelProviderQueue).acquire(deps.modelFactory.concurrencyKey?.() ?? `${providerName}:${configuredModelId}`, {
      ...(input.control ? { signal: input.control.signal, deadlineAt: input.control.deadlineAt } : {}),
      ...(deps.modelFactory.concurrencySlots ? { slots: deps.modelFactory.concurrencySlots() } : {}),
    })
    diagnostics.queueWaitMs = capacity.waitMs
    if (capacity.activeAtAdmission) diagnostics.activeAtAdmission = capacity.activeAtAdmission
    if (capacity.admissionCapacity) diagnostics.admissionCapacity = capacity.admissionCapacity
    const admissionSignal = AbortSignal.any([...(input.control ? [input.control.signal] : []), ...(capacity.signal ? [capacity.signal] : [])])
    if (input.control) await withAbort(input.control.assertActive(), admissionSignal)
    phase = 'transport'
    budget.consume()
    // Every agent call streams, so liveness judges it whatever it is for; a caller with a fallback
    // (knowledge retrieval, advisory review) bounds itself through its own run deadline.
    callControl = createModelCallControl({
      streaming: true,
      limits: request.executionLimits ?? deps.modelFactory.executionLimits?.(),
      signal: admissionSignal,
      onProgress: progress => {
        request.onProgress?.(progress)
        publishStep(input, request.stepId, 'llm', 'delta', { data: { ...attemptData, ...modelCallProgressData(progress) } })
      },
      ...(input.control ? { deadlineAt: input.control.deadlineAt } : {}),
    })
    const { signal } = callControl
    signal.throwIfAborted()
    if (restricted && deps.knowledgeBinding) await deps.knowledgeRuntime?.assertUsable?.(deps.knowledgeBinding)
    diagnostics.providerRequestStarted = true
    callControl.notify()
    const result = streamText({
      model: observeModelCall(model, callControl),
      ...(hintOptions ? { providerOptions: hintOptions } : {}),
      abortSignal: signal,
      maxRetries: 0,
      maxOutputTokens: requestBudget.maxOutputTokens,
      ...(request.temperature !== undefined ? { temperature: request.temperature } : {}),
      ...(wireSchema ? { output: { ...Output.text(), responseFormat: mode === 'schema'
        ? Output.object({ schema: wireSchema }).responseFormat
        : Promise.resolve(mode === 'json' ? { type: 'json' as const } : { type: 'text' as const }) } } : {}),
      ...(nativeTools ? { tools: nativeTools, toolChoice: prepared.toolChoice! } : {}),
      onChunk: ({ chunk }) => {
        callControl?.activity(chunk)
        if (callControl) request.onProgress?.(callControl.progress())
      },
      onStepFinish: event => {
        knownUsage = event.usage
        finishReason = event.finishReason
        diagnostics = { ...diagnostics, ...modelResponseDiagnostics(event.response, event.rawFinishReason), ...promptCacheDiagnostics(event.usage) }
      },
      messages: prepared.messages,
      onError: ({ error }) => {
        streamError = error
      },
      system: prepared.system,
      timeout: callControl.totalMs,
    })
    const [usage, completedReason, response, nativeToolCalls] = await withAbort((async () => {
    for await (const delta of result.textStream) {
      signal.throwIfAborted()
      if (!delta) {
        continue
      }
      text += delta
      phase = 'completion'
      assertModelOutputSize(text, request.maxCharacters ?? MAX_DOCUMENT_TEXT_CHARS)
      if (request.onText) {
        forwarded += delta.length
        phase = 'persist'
        await request.onText(delta, text)
      } else {
        emitPreview()
      }
      phase = 'transport'
    }
    if (streamError !== undefined) {
      throw streamFailure(streamError)
    }
    return Promise.all([
      Promise.resolve(result.usage).catch(() => undefined),
      Promise.resolve(result.finishReason).catch(() => undefined),
      Promise.resolve(result.response).catch(() => undefined),
      nativeTools ? Promise.resolve(result.toolCalls).catch(() => []) : Promise.resolve([]),
    ])
    })(), signal)
    signal.throwIfAborted()
    finishReason = completedReason
    diagnostics = { ...diagnostics, ...promptCacheDiagnostics(usage) }
    if (nativeToolCalls.length) request.onToolCalls?.(nativeToolCalls.map(call => ({ id: call.toolCallId, name: call.toolName, args: call.input })))
    const served = lastRouteOf(model)?.channel
    if (served) request.onRoute?.(served)
    await input.control?.assertActive()
    phase = 'completion'
    // With native tools offered, a reply that ended for tool calls is complete even when no call
    // survived the provider's encoding: the step reads as one that called nothing, which the
    // caller answers, instead of a broken stream that fails the run.
    assertCompleteModelOutput(text, finishReason, request.maxCharacters ?? MAX_DOCUMENT_TEXT_CHARS, Boolean(nativeToolCalls.length) || Boolean(nativeTools) && finishReason === 'tool-calls')
    generationCompleted = true
    capacity.release()
    phase = 'persist'
    callControl.dispose()
    await retryModelResultSave(() => recordCall({
      ...(finishReason ? { finishReason } : {}),
      ...(usage?.inputTokens !== undefined ? { inputTokens: usage.inputTokens } : {}),
      ...(response?.modelId ? { modelId: response.modelId } : {}),
      ...(usage?.outputTokens !== undefined ? { outputTokens: usage.outputTokens } : {}),
      ...(usage?.totalTokens !== undefined ? { totalTokens: usage.totalTokens } : {}),
    }), input.control?.signal)
    publishStep(input, request.stepId, 'llm', 'complete', { data: { ...attemptData, ...stepUsageData(usage) } })
    request.onUsage?.({ inputTokens: usage?.inputTokens, outputTokens: usage?.outputTokens })
    // Invisible marks at the edges are transport noise; a parser must never see them as content.
    return text.replace(EDGE_NOISE, '')
  } catch (error) {
    callControl?.abort(error)
    callControl?.dispose()
    capacity?.release()
    if (error instanceof InsufficientCreditsError) {
      await recordCall({ error: toClassification('AI_BILLING_FAILED', 'Insufficient credits before provider dispatch.') })
      publishStep(input, request.stepId, 'llm', 'failed', { ...(attemptData ? { data: attemptData } : {}) })
      throw error
    }
    diagnostics.receivedCharacters = text.length
    // The SDK refused to build the request (a tool call without its result, a malformed message):
    // nothing left this process, so it is Mina's failure, not the upstream's.
    const localRequest = isLocalRequestError(error)
    if (localRequest) {
      diagnostics.providerRequestStarted = false
      phase = 'preflight'
      error = new ClassifiedChatAssistantError({ ...toClassification('CHAT_ASSISTANT_RESPONSE_FAILED',
        error instanceof Error ? `${error.name}: ${error.message}` : 'The request was refused before it was sent.', { requestOutcome: 'not_sent' }), origin: 'application' })
    }
    diagnostics = { ...diagnostics, ...modelFailureDiagnostics(error) }
    if (error instanceof SupersededAssistantRunError) {
      await recordCall({ error: toClassification('CHAT_RUN_CANCELLED', 'Execution superseded.') })
      throw error
    }
    if (error instanceof ModelCallError && error.details.phase === 'queue') phase = 'queue'
    if (phase === 'persist' && !(error instanceof ModelCallError) && !(error instanceof ClassifiedChatAssistantError)
      && !input.control?.signal.aborted) error = new ModelCallError('AI_RESPONSE_PERSIST_FAILED', { phase: 'persist' })
    const unsafeClassified = error instanceof ClassifiedChatAssistantError
      ? error
      : new ClassifiedChatAssistantError(classifyChatAssistantError(error,
        phase === 'transport' && diagnostics.providerRequestStarted ? 'AI_PROVIDER_REQUEST_FAILED' : 'CHAT_ASSISTANT_RESPONSE_FAILED'))
    if (unsafeClassified.classification.code === 'AI_PROVIDER_REQUEST_FAILED') {
      unsafeClassified.classification.params = { failureSource: 'upstream', requestOutcome: 'unknown', ...unsafeClassified.classification.params }
    }
    const evidence = callControl?.diagnostics()
    if (phase === 'transport' && diagnostics.providerRequestStarted && unsafeClassified.classification.params?.requestOutcome !== 'rejected'
      && unsafeClassified.classification.params?.requestOutcome !== 'not_sent') {
      unsafeClassified.classification.params = { ...unsafeClassified.classification.params, requestOutcome: 'unknown' }
      unsafeClassified.classification.automaticRetryable = false
    }
    // The upstream said it was too busy to take the request: nothing was generated (a relay may
    // send a blank before saying so), so the same request may go again after a pause.
    const declined = unsafeClassified.classification.code === 'AI_PROVIDER_UNAVAILABLE'
      && unsafeClassified.classification.params?.requestOutcome === 'rejected'
      && !text.replace(EDGE_NOISE, '') && !evidence?.reasoningEvents
    // Even reasoning-only progress proves a generation started; do not repeat it on a later error.
    if (evidence?.progressEvents && !declined) {
      unsafeClassified.classification.automaticRetryable = false
      if (phase === 'transport') unsafeClassified.classification.params = { ...unsafeClassified.classification.params, requestOutcome: 'unknown' }
    }
    if (unsafeClassified.classification.code === 'AI_OUTPUT_INTERRUPTED') unsafeClassified.classification.params = { ...unsafeClassified.classification.params, requestOutcome: 'unknown' }
    const safeDetails = AiFailureDetailsSchema.safeParse(unsafeClassified.classification.params)
    if (safeDetails.success) {
      const { phase: _phase, ...failure } = safeDetails.data
      diagnostics = { ...diagnostics, ...failure }
    }
    // Restricted references stay private; allowlisted timing and failure evidence belongs to the author.
    const classified = inheritModelFailureEvidence(unsafeClassified, restricted ? new ClassifiedChatAssistantError({ ...unsafeClassified.classification, debugMessage: 'Generation failed while applying platform task references.', message: 'Generation failed while applying platform task references.',
      params: safeDetails.success ? Object.fromEntries(Object.entries(safeDetails.data).filter((entry): entry is [string, string | number] => entry[1] !== undefined)) : {} }) : deps.credentialBinding?.source === 'user' && unsafeClassified.classification.origin !== 'application'
      ? userConnectionFailure(unsafeClassified, error, lastRouteOf(model)?.label)
      : unsafeClassified)
    if (deps.credentialBinding?.source === 'user') text = ''
    // A post-generation receipt/billing error must not overwrite an already durable complete call.
    if (!generationCompleted) await recordCall({ error: classified.classification })
    // A failed call still spent what the provider reported; the author sees that too.
    publishStep(input, request.stepId, 'llm', 'failed', { data: { ...attemptData, ...stepUsageData(knownUsage) } })
    lastError = classified
    callControl?.dispose()
    // Nothing said yet (a relay may send a blank before failing): the step can be repeated in the
    // text envelope. The failed call is already in the trace.
    if (nativeTools && !text.trim() && !generationCompleted && !input.control?.signal.aborted) {
      // The route that answered, so what is learned applies to it and not to the rest of a pool.
      const routeId = lastRouteOf(model)?.channel
      // Refused before sending: the step goes again in the envelope, and no route is suspected.
      if (localRequest) throw new NativeToolCallingRejectedError(classified, false, undefined, true)
      // A call that insists on a tool says nothing about whether the route takes tools at all:
      // the caller only loses that insistence.
      if (request.toolChoice === 'required') throw new NativeToolCallingRejectedError(classified, false, routeId)
      if (isToolCallingRejection(error)) {
        // A definitive rejection of `tools`: this route speaks the text envelope for a while.
        deps.modelFactory.rejectToolCalling?.(routeId)
        throw new NativeToolCallingRejectedError(classified, true, routeId)
      }
      // A busy upstream said why it refused: that is not the tools, and the step is repeated as it
      // was below. Once a blank reached the message it cannot be, and the envelope takes the step.
      const repeated = declined && forwarded === 0 && attempt < maxAttempts
      if (NATIVE_TOOLS_SUSPECT_FAILURES.has(classified.classification.code) && !repeated) throw new NativeToolCallingRejectedError(classified, false, routeId)
    }
    if (request.allowStructuredOutputFallback !== false && wireSchema && !evidence?.progressEvents && isStructuredOutputRejection(error) && modeIndex < modes.length - 1 && forwarded === 0 && !input.control?.signal.aborted) {
      modeIndex++
      // A format rejection spends call budget but is distinct from a transient retry.
      attempt--
      continue
    }
    const retryDelay = Math.max(streamRetryDelayMs(attempt), classified.classification.retryAfterMs ?? 0, declined ? busyRetryDelayMs(attempt) : 0)
    if (!generationCompleted && !input.control?.signal.aborted && attempt < maxAttempts && (classified.classification.automaticRetryable ?? classified.classification.retryable) && forwarded === 0
      && (!input.control || Date.now() + retryDelay < input.control.deadlineAt)) {
      await waitForModelRetry(retryDelay, input.control?.signal)
      continue
    }
    // Local recovery owns this call. The durable run must not multiply it by
    // repeating all preceding completed generations after exhaustion.
    if (maxAttempts > 1 || forwarded > 0 || generationCompleted) classified.classification.automaticRetryable = false
    throw classified
  } finally {
    capacity?.release()
    callControl?.dispose()
  }
  }
  throw lastError
}
