import { unavailableLanguageModel, type ModelPreferencesService } from '../../language-models/model-preferences.service'
import type { SystemProviderSource } from '../../system-settings/system-settings.repository'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { withMandatoryOutputLanguage } from '../../../lib/ai/output-language'
import { checkHash } from '../validation/core'
import { scriptFailureCode } from '../failure-code'
import { createModelCallControl, defaultModelExecutionLimits, type ModelExecutionLimits } from '../../../lib/ai/call-policy'
import { assertCompleteModelOutput, assertModelOutputSize, attributeModelFailure, endpointInvalidFailure, finalModelFailure, isApplicationRefusal, isWebPageResponse, ModelCallError, knownModelFailure, providerFailureDetails, rejectWebPageResponses } from '../../../lib/ai/model-errors'
import { withAbort } from '../../chat/run-control'
import { modelProviderQueue, modelProviderQueueKey, type AdmissionSlots, type ModelProviderAdmission, type ModelProviderLease } from '../../../lib/ai/provider-queue'
import { withTokenQuota, type TokenQuotaGate } from '../../../lib/ai/quota-admission'
import { modelRequestBudget } from '../../../lib/ai/request-budget'
import type { ModelRequestLimits } from '@mina/contracts/schemas/model-call'
import { waitForModelResultSave } from '../../../lib/ai/persist-retry'
import {
generateText,
NoObjectGeneratedError,
Output,
streamText,
type LanguageModel,
} from 'ai'

import type { CredentialSource } from '@mina/contracts/modules/ai-credentials'
import { SCRIPT_TEXT_MAX_CHARS, type ScriptModelTier } from '@mina/contracts/modules/screenwriting'
import type { ModelCallDiagnostics, ModelCallProgress } from '@mina/contracts/schemas/model-call'
import { modelFailureDiagnostics, modelResponseDiagnostics, promptCacheDiagnostics, promptCacheReadTokens, providerRequestDiagnostics } from '../../../lib/ai/call-diagnostics'
import { observeModelCall } from '../../../lib/ai/model-call-observer'
import { createModelProgressPublisher } from '../../../lib/ai/model-progress-publisher'

import type {
ScriptCredentialBinding,
ScriptModelGateway,
ScriptModelResult,
ScriptModelTraceRef,
ScriptModelUsage,
ScriptStreamingModelInput,
ScriptStructuredModelInput,
} from './model-gateway'
import type { AiCredentialResolver, ResolvedUserCredential } from '../../ai-credentials/credential-resolver'
import { accountLlmPool, accountStructuredOutputMode, languageModelNames, LlmPoolModels, platformLlmPool, platformOffers, type LanguageModelDirectory } from '../../ai-routing/llm-pool'
import type { PlatformChannelDirectory } from '../../ai-routing/platform-channel-directory'
import { standaloneRoutingRuntime, type RoutingRuntime } from '../../ai-routing/routing-runtime'
import { languageCallLimits, transportTimeoutMs } from '../../ai-routing/llm-limits'
import { lastRouteOf, routeDiagnostics, RoutedLanguageModel } from '../../../lib/ai/routed-language-model'
import {
credentialError,
reportConnectionRejection,
sanitizedCredentialProviderError,
} from '../../ai-credentials/credential-errors'
import { createCredentialFetch, MAX_MODEL_REQUEST_BYTES, type CredentialHttpTransport } from '../../ai-credentials/credential-http-transport'
import type { CredentialUsageObserver } from '../../tasks/routing/provider-router'
import { withScriptModelFailureUsage } from './model-failure-usage'
import { isStructuredOutputRejection,portableOutputSchema,supportsNativeShape,STRUCTURED_OUTPUT_DIALECT,unwrapJsonFence,type StructuredOutputMode } from './structured-output'


/** The capacity a queued call is waiting on, when the admission can say. */
const queueCapacity = (factory: { admission(): ModelProviderAdmission; concurrencySlots?(): AdmissionSlots }): { modelQueueCapacity?: number } => {
  const capacity = factory.admission().capacity?.(factory.concurrencySlots?.() ?? 1)
  return capacity ? { modelQueueCapacity: capacity } : {}
}

export interface ScriptAiModelConfig {
  apiKey?: string
  baseUrl?: string
  fastModel?: string
  judgeModel?: string
  mainModel?: string
  providerName: string
  fetch?: typeof fetch
  supportsStructuredOutputs?: boolean
  structuredOutputMode?: StructuredOutputMode
  timeoutMs: number
  executionLimits?: ModelExecutionLimits
  requestLimits?: ModelRequestLimits
  admission?: ModelProviderAdmission
}

export interface ScriptLlmTraceSink {
  record(input: {
    credentialSource?: CredentialSource
    credentialVersionId?: string
    durationMs: number
    errorCode?: string
    errorMessage?: string
    /** The failure's text is Mina's own (a quota, a missing setup), not an upstream's, so it is kept as written. */
    errorOrigin?: 'application'
    finishReason?: string
    diagnostics?: ModelCallDiagnostics
    finishedAt: Date
    modelId?: string
    modelTier: ScriptModelTier
    providerName: string
    requestSystem: string
    requestUser: string
    responseText: string
    startedAt: Date
    trace: ScriptModelTraceRef
    usage: ScriptModelUsage
  }): Promise<void>
}

const emptyUsage = (): ScriptModelUsage => ({ cachedTokens: 0, completionTokens: 0, promptTokens: 0 })

class ScriptTraceSinkError extends Error {
  constructor(readonly original: unknown) {
    super(original instanceof Error ? original.message : String(original))
    this.name = 'ScriptTraceSinkError'
  }
}
const usageFrom = (usage: Parameters<typeof promptCacheReadTokens>[0] & {
  inputTokens?: number | undefined
  outputTokens?: number | undefined
} | undefined): ScriptModelUsage => ({
  cachedTokens: promptCacheReadTokens(usage) ?? 0,
  completionTokens: usage?.outputTokens ?? 0,
  promptTokens: usage?.inputTokens ?? 0,
})

/** What the script gateway needs from a model source: tiers, limits, admission and identity. */
export interface ScriptModelFactory {
  identity(tier: ScriptModelTier): { modelId: string; configurationHash: string }
  timeoutMs(): number
  executionLimits(): ModelExecutionLimits | undefined
  concurrencyKey(): string
  /** Admission slots for the key; a pool gets one per channel that takes regular traffic, at that channel's own concurrency. */
  concurrencySlots?(): AdmissionSlots
  requestLimits(): ModelRequestLimits | undefined
  admission(): ModelProviderAdmission
  modelId(tier: ScriptModelTier): string | undefined
  create(tier: ScriptModelTier): LanguageModel | undefined
  providerName(): string
  structuredOutputModes(): StructuredOutputMode[]
}

export class OpenAiCompatibleScriptModelFactory implements ScriptModelFactory {
  private readonly provider

  identity(tier: ScriptModelTier) {
    const generationLimits = this.config.requestLimits ?? {}
    return { modelId: this.modelId(tier) ?? '', configurationHash: checkHash({
      modelId: this.modelId(tier), provider: this.config.providerName, baseUrl: this.config.baseUrl,
      outputMode: this.structuredOutputModes()[0],
      outputSchemaDialect: STRUCTURED_OUTPUT_DIALECT,
      requestLimits: generationLimits,
    }) }
  }

  constructor(private readonly config: ScriptAiModelConfig) {
    // Creative calls always use text. Structured extraction opts into verified
    // provider capabilities and still validates the result locally.
    this.provider = config.apiKey && config.baseUrl
      ? createOpenAICompatible({
          apiKey: config.apiKey,
          baseURL: config.baseUrl,
          includeUsage: true,
          name: config.providerName,
          fetch: rejectWebPageResponses(config.fetch ?? globalThis.fetch, [config.apiKey]),
          supportsStructuredOutputs: this.structuredOutputModes()[0] === 'schema',
        })
      : undefined
  }

  timeoutMs(): number { return this.config.timeoutMs }
  executionLimits() { return this.config.executionLimits }
  concurrencyKey() { return modelProviderQueueKey(this.config.baseUrl, this.config.apiKey) }
  requestLimits() { return this.config.requestLimits }
  admission(): ModelProviderAdmission { return this.config.admission ?? modelProviderQueue }

  modelId(tier: ScriptModelTier): string | undefined {
    const main = this.config.mainModel
    return tier === 'fast'
      ? this.config.fastModel ?? main
      : tier === 'judge' ? this.config.judgeModel ?? main : main
  }

  create(tier: ScriptModelTier): LanguageModel | undefined {
    const modelId = this.modelId(tier)
    return this.provider && modelId ? this.provider(modelId) : undefined
  }

  providerName(): string {
    return this.config.providerName
  }

  structuredOutputModes(): StructuredOutputMode[] {
    const mode = this.config.structuredOutputMode ?? (this.config.supportsStructuredOutputs === true ? 'schema'
      : this.config.supportsStructuredOutputs === false ? 'json' : 'text')
    return mode === 'schema' ? ['schema', 'json', 'text'] : mode === 'json' ? ['json', 'text'] : ['text']
  }
}

/** The script model over a channel pool: each tier is one logical model, routed per call. */
export class PooledScriptModelFactory implements ScriptModelFactory {
  constructor(private readonly models: LlmPoolModels, private readonly config: {
    timeoutMs: number
    executionLimits?: ModelExecutionLimits
    requestLimits?: ModelRequestLimits
    admission: ModelProviderAdmission
    structuredOutputMode: StructuredOutputMode
    /** The script's chosen model, as this pool's logical model: it takes the main tier's place. */
    main?: string | undefined
    models?: Partial<Record<ScriptModelTier, string>> | undefined
    mainOverride?: boolean
    requireSelection?: boolean
    selectable?: ReadonlySet<string>
  }) {}

  /** The logical model a tier runs: the script's chosen one for writing, else the tier's own. */
  private logical(tier: ScriptModelTier): string | undefined {
    return this.config.models?.[tier] ?? (tier === 'main' && this.config.main ? this.config.main : this.models.pool.logical(tier))
  }

  identity(tier: ScriptModelTier) {
    const generationLimits = this.config.requestLimits ?? {}
    const logical = this.logical(tier)
    return { modelId: this.modelId(tier) ?? '', configurationHash: checkHash({
      modelId: this.modelId(tier), provider: this.models.pool.providerName, pool: this.models.pool.key,
      upstreamModels: this.models.pool.members.map(member => logical ? member.upstreamModel(logical) ?? null : null),
      outputMode: this.structuredOutputModes()[0],
      outputSchemaDialect: STRUCTURED_OUTPUT_DIALECT,
      requestLimits: generationLimits,
    }) }
  }

  timeoutMs(): number { return this.config.timeoutMs }
  executionLimits() { return this.config.executionLimits }
  concurrencyKey() { return this.models.pool.key }
  concurrencySlots() { return this.models.slots() }
  requestLimits() { return this.config.requestLimits }
  admission(): ModelProviderAdmission { return this.config.admission }

  modelId(tier: ScriptModelTier): string | undefined {
    const logical = this.logical(tier)
    if (this.config.requireSelection && (!logical || !this.models.serving(logical).length
      || (this.config.selectable && !this.config.selectable.has(this.models.pool.displayModel(logical))))) {
      throw unavailableLanguageModel(logical ? this.models.pool.displayModel(logical) : undefined,
        tier === 'main' ? 'script' : tier === 'judge' ? 'review' : 'fast', tier === 'main' && this.config.mainOverride ? 'script' : 'account')
    }
    return logical && this.models.serving(logical).length ? this.models.pool.displayModel(logical) : undefined
  }

  create(tier: ScriptModelTier): LanguageModel | undefined {
    if (this.config.requireSelection) this.modelId(tier)
    const logical = this.logical(tier)
    return logical ? this.models.create(logical) : undefined
  }

  providerName(): string { return this.models.pool.providerName }

  structuredOutputModes(): StructuredOutputMode[] {
    const mode = this.config.structuredOutputMode
    return mode === 'schema' ? ['schema', 'json', 'text'] : mode === 'json' ? ['json', 'text'] : ['text']
  }
}

interface ResolvedScriptModelBinding {
  credentialSource: CredentialSource
  factory: ScriptModelFactory
}

/** Rebuilds a step's model source from its paying pool at call time, as the chat resolver does. */
export class ScriptModelBindingResolver {
  constructor(
    private readonly credentials: AiCredentialResolver,
    private readonly systemFactory: OpenAiCompatibleScriptModelFactory,
    private readonly transport: CredentialHttpTransport,
    private readonly observer?: CredentialUsageObserver,
    private readonly timeoutMs = 120_000,
    private readonly systemSettings?: SystemProviderSource,
    /** Admission for user (BYOK) keys; the platform admission when absent. */
    private readonly userAdmission?: ModelProviderAdmission,
    /** Membership token quota, checked before every BYOK call. */
    private readonly tokenQuota?: TokenQuotaGate,
    /** `languageModels` names each model the way a connection's relay knows it. */
    private readonly routing?: { directory: PlatformChannelDirectory; runtime: RoutingRuntime; languageModels?: LanguageModelDirectory; preferences?: ModelPreferencesService },
  ) {}

  async resolve(accountId: string, binding: ScriptCredentialBinding): Promise<ResolvedScriptModelBinding> {
    const defaults = await this.routing?.preferences?.view(accountId)
    const selected = binding.model ?? defaults?.effective.script.model
    const tierModels = defaults ? {
      main: selected ?? '', fast: defaults.effective.fast.model ?? '', judge: defaults.effective.review.model ?? '',
    } : undefined
    if (binding.source === 'system') {
      await this.credentials.resolveSystem({ capability: 'llm' })
      const config = await this.systemSettings?.resolve('llm')
      if (!config || !this.routing) return { credentialSource: 'system', factory: this.systemFactory }
      const pool = await platformLlmPool(this.routing.directory, config, await languageModelNames(this.routing.languageModels))
      const models = await new LlmPoolModels(pool, this.routing.runtime, { structuredOutputs: config.structuredOutputMode === 'schema' }).prepare()
      const limits = languageCallLimits(config, config.timeoutMs, 'platform', models)
      // The script's chosen model, while the platform still offers it and a channel serves it.
      const chosen = selected && await platformOffers(this.routing.languageModels, config, selected) && models.serving(selected).length ? selected : undefined
      if (selected && !chosen) throw unavailableLanguageModel(selected, 'script', binding.model ? 'script' : 'account')
      return { credentialSource: 'system', factory: new PooledScriptModelFactory(models, {
        ...(chosen ? { main: chosen } : {}),
        ...(tierModels ? { models: tierModels, mainOverride: Boolean(binding.model), requireSelection: true, selectable: new Set(defaults!.items.map(item => item.id)) } : {}),
        admission: this.systemFactory.admission(),
        structuredOutputMode: config.structuredOutputMode, timeoutMs: limits.timeoutMs,
        executionLimits: limits.executionLimits, requestLimits: limits.requestLimits,
      }) }
    }
    const active = await this.credentials.resolveActive({ accountId, capability: 'llm', provider: 'openai_compatible' })
    if (active.source !== 'user') throw credentialError.missing()
    const platform = await this.systemSettings?.resolve('llm').catch(() => undefined)
    const base = languageCallLimits(platform, this.timeoutMs, 'account')
    const connections = active.members.map(member => {
      const credential = member.open()
      return { credential, weight: member.weight, fetch: this.observedFetch(credential, transportTimeoutMs(base.executionLimits)),
        ...(member.limits ? { limits: member.limits } : {}), ...(member.label ? { label: member.label } : {}) }
    })
    const mode = accountStructuredOutputMode(connections.map(connection => connection.credential))
    const pool = accountLlmPool(accountId, connections, await languageModelNames(this.routing?.languageModels))
    const models = await new LlmPoolModels(pool, this.routing?.runtime ?? standaloneRoutingRuntime(), { structuredOutputs: mode === 'schema' }).prepare()
    const limits = languageCallLimits(platform, this.timeoutMs, 'account', models)
    const chosen = selected && models.serving(pool.logicalFor(selected)).length ? pool.logicalFor(selected) : undefined
    if (selected && !chosen) throw unavailableLanguageModel(selected, 'script', binding.model ? 'script' : 'account')
    return {
      credentialSource: 'user',
      factory: new PooledScriptModelFactory(models, {
        ...(chosen ? { main: chosen } : {}),
        ...(tierModels ? { models: Object.fromEntries(Object.entries(tierModels).map(([tier, model]) => [tier, model ? pool.logicalFor(model) : ''])), mainOverride: Boolean(binding.model), requireSelection: true,
          selectable: new Set(defaults!.items.map(item => item.id)) } : {}),
        // Bound once per binding: with growth off it keeps exactly the admission it always had.
        admission: this.tokenQuota?.enabled()
          ? withTokenQuota(this.userAdmission ?? this.systemFactory.admission(), accountId, this.tokenQuota)
          : this.userAdmission ?? this.systemFactory.admission(),
        timeoutMs: limits.timeoutMs,
        executionLimits: limits.executionLimits,
        requestLimits: limits.requestLimits,
        structuredOutputMode: mode,
      }),
    }
  }

  private observedFetch(credential: ResolvedUserCredential, timeoutMs: number): typeof fetch {
    const safeFetch = createCredentialFetch(this.transport, {
      // Script steps carry reference images the same way the chat does; see MAX_MODEL_REQUEST_BYTES.
      maxRequestBytes: MAX_MODEL_REQUEST_BYTES,
      maxResponseBytes: 10 * 1024 * 1024,
      // Liveness is the call's job (first chunk, idle); this only keeps a stream from outliving it.
      timeoutMs,
    })
    return (async (request: string | URL | Request, init?: RequestInit) => {
      const response = await safeFetch(request, init)
      if (response.status === 401) {
        await this.observer?.reportAuthFailure(
          credential.credentialVersionId,
          'AI_PROVIDER_AUTH_FAILED',
        ).catch(() => undefined)
        throw credentialError.invalid()
      }
      // A web page is not an answer: count it against the connection, never as its success.
      if (isWebPageResponse(response)) {
        await this.observer?.reportFailure?.(credential.credentialVersionId, 'AI_PROVIDER_ENDPOINT_INVALID').catch(() => undefined)
        throw await endpointInvalidFailure(response)
      }
      if (response.ok) {
        await this.observer?.reportSuccess(credential.credentialVersionId).catch(() => undefined)
      } else {
        await reportConnectionRejection(this.observer, credential.credentialVersionId, response)
      }
      // Let the gateway inspect request-format failures before sanitizing the
      // final user-credential error. No raw provider error escapes that boundary.
      return response
    }) as typeof fetch
  }
}

/** The reason a step stopped its own call, as the step raised it (`SCRIPT_STEP_LEASE_LOST`, shutdown, ...). */
const stopReason = (signal: AbortSignal, error: unknown): unknown =>
  signal.reason instanceof Error ? signal.reason : error

export class AiSdkScriptModelGateway implements ScriptModelGateway {
  readonly #shutdown = new AbortController()

  abort(): void { this.#shutdown.abort(new Error('Server shutdown interrupted the script model call.')) }

  private signal(signal?: AbortSignal): AbortSignal {
    this.#shutdown.signal.throwIfAborted()
    return signal ? AbortSignal.any([signal, this.#shutdown.signal]) : this.#shutdown.signal
  }
  constructor(
    private readonly factory: ScriptModelFactory,
    private readonly traces?: ScriptLlmTraceSink,
    private readonly bindingResolver?: ScriptModelBindingResolver,
    private readonly progressSink?: (trace: ScriptModelTraceRef, progress: ModelCallProgress) => Promise<void>,
  ) {}

  private progressInput<T extends { trace: ScriptModelTraceRef; onProgress?: (progress: ModelCallProgress) => void | Promise<void> }>(input: T): T {
    const modelCallId = input.trace.callId ?? `model_progress_${crypto.randomUUID()}`
    return { ...input, onProgress: async (progress: ModelCallProgress) => {
      await input.onProgress?.(progress)
      if (input.trace.stepRunId) await this.progressSink?.(input.trace, { ...progress, modelCallId })
    } }
  }

  async describe(accountId: string, binding: ScriptCredentialBinding, tier: ScriptModelTier) {
    const runtime = await this.runtimeFor(accountId, binding)
    this.requireModel(runtime.factory, tier)
    return runtime.factory.identity(tier)
  }

  async batchConcurrency(accountId: string, binding: ScriptCredentialBinding, tier: ScriptModelTier): Promise<() => number> {
    const { factory } = await this.runtimeFor(accountId, binding)
    this.requireModel(factory, tier)
    return () => factory.admission().capacity?.(factory.concurrencySlots?.() ?? 1) ?? 1
  }

  private async acquire(
    runtime: ResolvedScriptModelBinding, input: ScriptStructuredModelInput<unknown> | ScriptStreamingModelInput,
    startedAt: Date, diagnostics: ModelCallDiagnostics, model: LanguageModel, maximumWaitMs?: number,
  ): Promise<ModelProviderLease> {
    const queuedAt = Date.now()
    try {
      return await runtime.factory.admission().acquire(runtime.factory.concurrencyKey(), {
        ...(input.abortSignal ? { signal: input.abortSignal } : {}),
        ...(input.deadlineAt !== undefined ? { deadlineAt: input.deadlineAt } : {}),
        ...(runtime.factory.concurrencySlots ? { slots: runtime.factory.concurrencySlots() } : {}),
        ...(maximumWaitMs !== undefined ? { maximumWaitMs } : {}),
      })
    } catch (error) {
      const safeError = input.abortSignal?.aborted ? stopReason(input.abortSignal, error) : error
      // Admission failed before provider I/O. Keep this observation even though no SDK call ran;
      // cancellation, quota and local waiting are not an upstream timeout or unknown paid call.
      await this.recordError(runtime, input, startedAt, safeError, '', emptyUsage(), undefined, {
        ...diagnostics, ...modelFailureDiagnostics(safeError), failurePhase: 'queue',
        queueWaitMs: Date.now() - queuedAt, providerRequestStarted: false, requestOutcome: 'not_sent', usageKnown: true,
      }, model)
      throw attributeModelFailure(safeError, runtime.credentialSource)
    }
  }

  async extractStructuredData<T>(input: ScriptStructuredModelInput<T>): Promise<ScriptModelResult<T>> {
    input = this.progressInput(input)
    const baseSystem = input.stableSystem
    input = { ...input, abortSignal: this.signal(input.abortSignal), stableSystem: withMandatoryOutputLanguage(input.stableSystem, input.outputLocale) }
    const runtime = await this.runtimeFor(input.trace.accountId, input.credentialBinding)
    if (input.expectedConfigurationHash && runtime.factory.identity(input.tier).configurationHash !== input.expectedConfigurationHash) {
      throw new Error('SCRIPT_REVIEW_MODEL_CONFIGURATION_CHANGED')
    }
    let knownUsage: ScriptModelUsage | undefined
    return this.withTraceBoundary(async () => {
      const model = this.requireModel(runtime.factory, input.tier)
      const startedAt = new Date()
      let requestSystem = input.stableSystem
      let finishReason: string | undefined
      let responseText = ''
      let preflight = true
      const formatFallbacks: NonNullable<ModelCallDiagnostics['formatFallbacks']> = []
      let diagnostics: ModelCallDiagnostics = { callKind: 'structured', requestCharacters: input.stableSystem.length + input.user.length }
      await withAbort(Promise.resolve(input.onProgress?.({ modelState: 'queued', modelCallStartedAt: startedAt.getTime(), modelObservedAt: Date.now(), modelTextCharacters: 0, modelReasoningEvents: 0, modelProgressEvents: 0, ...queueCapacity(runtime.factory) })),
        AbortSignal.any([input.abortSignal!, AbortSignal.timeout(Math.max(1, Math.min(30_000, (input.deadlineAt ?? Infinity) - Date.now())))]))
      const capacity = await this.acquire(runtime, input, startedAt, diagnostics, model)
      diagnostics.queueWaitMs = capacity.waitMs
      // The answer arrives in one piece: no liveness to judge, so the one-shot total is the rule.
      const progress = createModelProgressPublisher(input.onProgress, error => callControl.abort(error))
      const callControl = createModelCallControl({ streaming: false, limits: runtime.factory.executionLimits(), onProgress: progress.publish,
        ...(input.deadlineAt !== undefined ? { deadlineAt: input.deadlineAt } : {}),
        signal: AbortSignal.any([...(input.abortSignal ? [input.abortSignal] : []), ...(capacity.signal ? [capacity.signal] : [])]) })
      const callStartedAt = Date.now()
      try {
        const schema = portableOutputSchema(input.schema)
        const baseOutput = Output.object({ schema })
        const modes = runtime.factory.structuredOutputModes().filter(mode => mode !== 'schema' || supportsNativeShape(schema.jsonSchema))
        const generate = async (mode: StructuredOutputMode) => {
          preflight = true
          diagnostics.protocolMode = mode
          diagnostics.callAttempt = (diagnostics.callAttempt ?? 0) + 1
          callControl.signal.throwIfAborted()
          await withAbort(Promise.resolve(input.beforeCall?.()), callControl.signal)
          const remaining = callControl.totalMs - (Date.now() - callStartedAt)
          if (remaining <= 0) throw new ModelCallError('AI_PROVIDER_TIMEOUT', { phase: 'total' })
          requestSystem = mode === 'schema' ? input.stableSystem : withMandatoryOutputLanguage([baseSystem,
            'Return exactly one JSON object matching this schema. Do not include prose or Markdown fences.',
            JSON.stringify(schema.jsonSchema),
          ].join('\n'), input.outputLocale)
          const output: typeof baseOutput = mode === 'schema' ? baseOutput : { ...baseOutput,
            responseFormat: Promise.resolve(mode === 'json' ? { type: 'json' as const } : { type: 'text' as const }),
            parseCompleteOutput: (value, context) => baseOutput.parseCompleteOutput(
              { ...value, text: unwrapJsonFence(value.text) }, context),
          }
          const requestBudget = modelRequestBudget(requestSystem + input.user + (mode === 'schema' ? JSON.stringify(schema.jsonSchema) : ''), runtime.factory.requestLimits(), input.maxOutputTokens)
          diagnostics = { ...diagnostics, ...requestBudget }
          preflight = false
          callControl.notify()
          return withAbort(generateText({
            model: observeModelCall(model, callControl),
            maxRetries: 0,
            maxOutputTokens: requestBudget.maxOutputTokens,
            abortSignal: callControl.signal,
            output,
            prompt: input.user,
            system: requestSystem,
            timeout: remaining,
          }), callControl.signal)
        }
        let result: Awaited<ReturnType<typeof generate>> | undefined
        for (const [index, mode] of modes.entries()) {
          try { result = await generate(mode); break }
          catch (error) {
            if (preflight || knownModelFailure(error) || index === modes.length - 1 || !isStructuredOutputRejection(error)) throw error
            formatFallbacks.push({ callId: `model_attempt_${crypto.randomUUID()}`, mode, ...modelFailureDiagnostics(error) })
          }
        }
        if (!result) throw new Error('SCRIPT_MODEL_OUTPUT_MISSING')
        const usage = knownUsage = usageFrom(result.usage)
        finishReason = result.finishReason
        responseText = result.text
        diagnostics = { ...diagnostics, ...modelResponseDiagnostics(result.response, result.rawFinishReason), ...promptCacheDiagnostics(result.usage),
          ...(result.usage.reasoningTokens !== undefined ? { reasoningTokens: result.usage.reasoningTokens } : {}) }
        callControl.signal.throwIfAborted()
        assertCompleteModelOutput(responseText, finishReason, SCRIPT_TEXT_MAX_CHARS)
        await progress.flush(callControl.signal)
        callControl.dispose()
        // Resolving structured output can throw after a provider response.
        // Do this before recording success, so invalid output has one receipt.
        const value = result.output
        await this.record(runtime, {
          durationMs: Date.now() - startedAt.getTime(),
          finishedAt: new Date(),
          modelId: result.response.modelId,
          modelTier: input.tier,
          requestSystem,
          requestUser: input.user,
          responseText: result.text,
          finishReason,
          diagnostics: { ...diagnostics, ...callControl.diagnostics(), formatFallbacks, receivedCharacters: responseText.length,
            usageKnown: result.usage.inputTokens !== undefined && result.usage.outputTokens !== undefined },
          startedAt,
          trace: input.trace,
          usage,
        }, model)
        return {
          ...(result.response.modelId ? { modelId: result.response.modelId } : {}),
          usage,
          value,
        }
      } catch (error) {
        callControl.abort(error)
        callControl.dispose()
        capacity.release()
        if (error instanceof ScriptTraceSinkError) throw error
        const safeError = input.abortSignal?.aborted ? stopReason(input.abortSignal, error)
          : progress.error() !== undefined ? new ModelCallError('AI_RESPONSE_PERSIST_FAILED', { phase: 'persist' })
          : preflight ? error : this.providerError(runtime, error)
        const invalidOutput = NoObjectGeneratedError.isInstance(error) ? error : undefined
        if (invalidOutput?.usage) knownUsage = usageFrom(invalidOutput.usage)
        await this.recordError(runtime, { ...input, stableSystem: requestSystem }, startedAt, safeError,
          runtime.credentialSource === 'user' ? '' : invalidOutput?.text ?? responseText, knownUsage,
          invalidOutput?.finishReason ?? finishReason, { ...diagnostics, ...callControl.diagnostics(), ...providerRequestDiagnostics(error), ...modelFailureDiagnostics(safeError),
            formatFallbacks, receivedCharacters: (invalidOutput?.text ?? responseText).length, usageKnown: knownUsage !== undefined,
            failurePhase: progress.error() !== undefined ? 'persist' : preflight ? 'preflight' : invalidOutput ? 'validation' : finishReason ? 'completion' : 'transport' }, model)
        throw attributeModelFailure(safeError, runtime.credentialSource)
      } finally {
        capacity.release()
        progress.stop()
        callControl.dispose()
        try {
          await progress.flush(callControl.signal)
        } catch { /* Final observation must not replace a primary failure or a saved result. */ }
        if (!input.abortSignal?.aborted) try {
          await withAbort(Promise.resolve(input.onProgress?.({ ...callControl.progress(), modelCallFinished: true })), AbortSignal.timeout(1000))
        } catch { /* The terminal run event remains authoritative if this observation cannot be saved. */ }
      }
    }, () => knownUsage)
  }

  async generateCreativeText(input: ScriptStreamingModelInput): Promise<ScriptModelResult<string>> {
    input = this.progressInput(input)
    input = { ...input, abortSignal: this.signal(input.abortSignal), stableSystem: withMandatoryOutputLanguage(input.stableSystem, input.outputLocale) }
    const runtime = await this.runtimeFor(input.trace.accountId, input.credentialBinding)
    if (input.expectedConfigurationHash && runtime.factory.identity(input.tier).configurationHash !== input.expectedConfigurationHash) {
      throw new Error('SCRIPT_REVIEW_MODEL_CONFIGURATION_CHANGED')
    }
    let knownUsage: ScriptModelUsage | undefined
    return this.withTraceBoundary(async () => {
      const model = this.requireModel(runtime.factory, input.tier)
      const startedAt = new Date()
      let text = ''
      let finishReason: string | undefined
      let phase: NonNullable<ModelCallDiagnostics['failurePhase']> = 'preflight'
      let diagnostics: ModelCallDiagnostics = { protocolMode: 'text', callKind: 'creative', callAttempt: 1,
        requestCharacters: input.stableSystem.length + input.user.length, usageKnown: false }
      await withAbort(Promise.resolve(input.onProgress?.({ modelState: 'queued', modelCallStartedAt: startedAt.getTime(), modelObservedAt: Date.now(), modelTextCharacters: 0, modelReasoningEvents: 0, modelProgressEvents: 0, ...queueCapacity(runtime.factory) })),
        AbortSignal.any([input.abortSignal!, AbortSignal.timeout(Math.max(1, Math.min(30_000, (input.deadlineAt ?? Infinity) - Date.now())))]))
      // A batch can queue behind a sibling for as long as one normal stream can run. The queue
      // also clamps this explicit budget to the round's remaining deadline; it is never unbounded.
      const maximumWaitMs = input.batch
        ? (runtime.factory.executionLimits() ?? defaultModelExecutionLimits()).streamTimeoutMs : undefined
      const capacity = await this.acquire(runtime, input, startedAt, diagnostics, model, maximumWaitMs)
      diagnostics.queueWaitMs = capacity.waitMs
      // Drafts and author replies alike stream: alive while they write, however long that takes.
      const progress = createModelProgressPublisher(input.onProgress, error => callControl.abort(error))
      const callControl = createModelCallControl({ streaming: true, limits: runtime.factory.executionLimits(), onProgress: progress.publish,
        ...(input.deadlineAt !== undefined ? { deadlineAt: input.deadlineAt } : {}),
        signal: AbortSignal.any([...(input.abortSignal ? [input.abortSignal] : []), ...(capacity.signal ? [capacity.signal] : [])]) })
      try {
        callControl.signal.throwIfAborted()
        await withAbort(Promise.resolve(input.beforeCall?.()), callControl.signal)
        const requestBudget = modelRequestBudget(input.stableSystem + input.user, runtime.factory.requestLimits(), input.maxOutputTokens)
        diagnostics = { ...diagnostics, ...requestBudget }
        let streamError: unknown
        phase = 'transport'
        callControl.notify()
        const result = streamText({
          model: observeModelCall(model, callControl),
          maxRetries: 0,
          maxOutputTokens: requestBudget.maxOutputTokens,
          abortSignal: callControl.signal,
          onChunk: ({ chunk }) => callControl.activity(chunk),
          onError: ({ error }) => { streamError = error },
          onStepFinish: event => {
            knownUsage = usageFrom(event.usage)
            finishReason = event.finishReason
            diagnostics = { ...diagnostics, ...modelResponseDiagnostics(event.response, event.rawFinishReason), ...promptCacheDiagnostics(event.usage),
              ...(event.usage.reasoningTokens !== undefined ? { reasoningTokens: event.usage.reasoningTokens } : {}),
              usageKnown: event.usage.inputTokens !== undefined && event.usage.outputTokens !== undefined }
          },
          ...(input.images?.length ? { messages: [{ role: 'user' as const, content: [
            { type: 'text' as const, text: input.user },
            ...input.images.flatMap(image => [
              { type: 'text' as const, text: `Attached image: ${image.name}` },
              { type: 'image' as const, image: image.data, mediaType: image.mediaType },
            ]),
          ] }] } : { prompt: input.user }),
          system: input.stableSystem,
          ...(input.promptCacheKey && model instanceof RoutedLanguageModel
            ? { providerOptions: { [runtime.factory.providerName()]: { prompt_cache_key: input.promptCacheKey.slice(0, 64) } } } : {}),
          timeout: callControl.totalMs,
        })
        const [usageResult, response, completedReason] = await withAbort((async () => {
        for await (const delta of result.textStream) {
          callControl.signal.throwIfAborted()
          text += delta
          phase = 'completion'
          assertModelOutputSize(text, SCRIPT_TEXT_MAX_CHARS)
          phase = 'persist'
          await input.onDelta?.(delta)
          phase = 'transport'
        }
        if (streamError !== undefined) throw streamError
        return Promise.all([result.usage, result.response, result.finishReason])
        })(), callControl.signal)
        const usage = knownUsage = usageFrom(usageResult)
        finishReason = completedReason
        callControl.signal.throwIfAborted()
        phase = 'completion'
        assertCompleteModelOutput(text, finishReason, SCRIPT_TEXT_MAX_CHARS)
        await progress.flush(callControl.signal)
        callControl.dispose()
        capacity.release()
        phase = 'persist'
        if (input.onComplete) await waitForModelResultSave(input.onComplete({ ...(response.modelId ? { modelId: response.modelId } : {}), usage, value: text }), input.abortSignal)
        await this.record(runtime, {
          durationMs: Date.now() - startedAt.getTime(),
          finishedAt: new Date(),
          modelId: response.modelId,
          modelTier: input.tier,
          requestSystem: input.stableSystem,
          requestUser: input.user,
          responseText: text,
          finishReason,
          diagnostics: { ...diagnostics, ...callControl.diagnostics(), receivedCharacters: text.length },
          startedAt,
          trace: input.trace,
          usage,
        }, model)
        return { ...(response.modelId ? { modelId: response.modelId } : {}), usage, value: text }
      } catch (error) {
        callControl.abort(error)
        callControl.dispose()
        capacity.release()
        if (error instanceof ScriptTraceSinkError) throw error
        // Our own stop (lease lost, shutdown, a newer round) is not the provider's failure.
        const safeError = input.abortSignal?.aborted ? stopReason(input.abortSignal, error)
          : progress.error() !== undefined ? new ModelCallError('AI_RESPONSE_PERSIST_FAILED', { phase: 'persist' })
          : phase === 'persist' || phase === 'preflight' ? error : this.providerError(runtime, error)
        await this.recordError(runtime, input, startedAt, safeError, runtime.credentialSource === 'user' ? '' : text, knownUsage, finishReason,
          { ...diagnostics, ...callControl.diagnostics(), ...providerRequestDiagnostics(error), ...modelFailureDiagnostics(safeError), receivedCharacters: text.length,
            failurePhase: progress.error() !== undefined ? 'persist' : phase }, model)
        throw attributeModelFailure(safeError, runtime.credentialSource)
      } finally {
        capacity.release()
        progress.stop()
        callControl.dispose()
        try {
          await progress.flush(callControl.signal)
        } catch { /* Final observation must not replace a primary failure or a saved result. */ }
        if (!input.abortSignal?.aborted) try {
          await withAbort(Promise.resolve(input.onProgress?.({ ...callControl.progress(), modelCallFinished: true })), AbortSignal.timeout(1000))
        } catch { /* The terminal run event remains authoritative if this observation cannot be saved. */ }
      }
    }, () => knownUsage)
  }

  private requireModel(factory: ScriptModelFactory, tier: ScriptModelTier): LanguageModel {
    const model = factory.create(tier)
    if (!model) throw new Error('SCRIPT_AI_NOT_CONFIGURED')
    return model
  }

  // Completed/failed generation and trace persistence never trigger another
  // generation here. Only explicit request-format rejection permits fallback.
  private async withTraceBoundary<T>(action: () => Promise<T>, usage: () => ScriptModelUsage | undefined): Promise<T> {
    try {
      return await action()
    } catch (error) {
      throw withScriptModelFailureUsage(error instanceof ScriptTraceSinkError ? error.original : error, usage())
    }
  }

  private async record(
    runtime: ResolvedScriptModelBinding,
    input: Omit<Parameters<ScriptLlmTraceSink['record']>[0], 'credentialSource' | 'credentialVersionId' | 'providerName'>,
    model?: LanguageModel,
  ) {
    // The channel this call actually went to: a pool decides per call, not per binding.
    const route = lastRouteOf(model)
    try {
      await this.traces?.record({
        ...input,
        ...(route ? { diagnostics: { ...input.diagnostics, route: routeDiagnostics(route),
          ...(route.adaptedMaxOutputTokens ? { adaptedMaxOutputTokens: route.adaptedMaxOutputTokens } : {}) } } : {}),
        credentialSource: runtime.credentialSource,
        ...(route?.credentialVersionId ? { credentialVersionId: route.credentialVersionId } : {}),
        providerName: runtime.factory.providerName(),
      })
    } catch (error) {
      throw new ScriptTraceSinkError(error)
    }
  }

  private recordError(
    runtime: ResolvedScriptModelBinding,
    input: ScriptStructuredModelInput<unknown> | ScriptStreamingModelInput,
    startedAt: Date,
    error: unknown,
    responseText = '',
    usage: ScriptModelUsage = emptyUsage(),
    finishReason?: string,
    diagnostics?: ModelCallDiagnostics,
    model?: LanguageModel,
  ) {
    // The channel's model when the call reached one; a pool's tier name says nothing about what failed.
    const modelId = lastRouteOf(model)?.modelId ?? runtime.factory.modelId(input.tier)
    return this.record(runtime, {
      durationMs: Date.now() - startedAt.getTime(),
      errorCode: scriptFailureCode(error, 'AI_PROVIDER_REQUEST_FAILED'),
      errorMessage: error instanceof Error ? error.message : String(error),
      ...(isApplicationRefusal(error) ? { errorOrigin: 'application' as const } : {}),
      finishedAt: new Date(),
      ...(finishReason ? { finishReason } : {}),
      ...(diagnostics ? { diagnostics } : {}),
      ...(modelId ? { modelId } : {}),
      modelTier: input.tier,
      requestSystem: input.stableSystem,
      requestUser: input.user,
      responseText,
      startedAt,
      trace: input.trace,
      usage,
    }, model)
  }

  private providerError(runtime: ResolvedScriptModelBinding, error: unknown): unknown {
    if (NoObjectGeneratedError.isInstance(error)) return new Error('SCRIPT_MODEL_OUTPUT_INVALID')
    const classified = finalModelFailure(error)
    if (classified) return classified
    const code = error && typeof error === 'object' && 'code' in error && typeof error.code === 'string'
      ? error.code
      : undefined
    if (code?.startsWith('AI_CREDENTIAL_') || code === 'AI_SYSTEM_CREDENTIALS_DISABLED') return error
    if (scriptFailureCode(error, '').startsWith('SCRIPT_')) return error
    const status = providerFailureDetails(error).status ?? 0
    // Nothing classifiable is left once the body is gone: keep a stable code, never the raw message,
    // so the author still sees "the provider failed (HTTP n)" instead of an untranslated sentence.
    const sanitized = sanitizedCredentialProviderError(status, error)
    return Object.assign(new ModelCallError('AI_PROVIDER_REQUEST_FAILED', {
      failureSource: 'upstream', requestOutcome: 'unknown',
      ...(status ? { httpStatus: status } : {}),
      ...(sanitized.providerCode ? { providerCode: sanitized.providerCode } : {}),
    }), { cause: runtime.credentialSource === 'user' ? sanitized : error })
  }

  private runtimeFor(accountId: string, binding?: ScriptCredentialBinding): Promise<ResolvedScriptModelBinding> {
    if (binding && this.bindingResolver) return this.bindingResolver.resolve(accountId, binding)
    return Promise.resolve({ credentialSource: 'system', factory: this.factory })
  }
}
