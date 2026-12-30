import { upstreamFailureDetail, withUpstreamDetail } from '../../lib/ai/upstream-failure'
import type { LanguageModelRole } from '@mina/contracts/modules/language-models'
import { HttpError } from '../../lib/http/http-error'
import type { SystemProviderSource } from '../system-settings/system-settings.repository'
import { createHash } from 'node:crypto'
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { rewriteVideoParts } from '../../lib/ai/video-parts'
import { TranscriptionError, type Transcript } from '../../lib/ai/transcription'
import type { MediaProbeResult } from '@mina/contracts/modules/language-models'
import { probeToolCalling, type ProbeToolSpec } from '../../lib/ai/tool-calling'
import type { LanguageModel } from 'ai'
import type { CredentialSource } from '@mina/contracts/modules/ai-credentials'

import type { AiCredentialResolver, ResolvedUserCredential } from '../ai-credentials/credential-resolver'
import { accountLlmPool, accountStructuredOutputMode, languageModelNames, LlmPoolModels, platformLlmPool, platformOffers, type LanguageModelDirectory } from '../ai-routing/llm-pool'
import type { PlatformChannelDirectory } from '../ai-routing/platform-channel-directory'
import type { ProtocolStep } from '../ai-routing/model-capabilities'
import { standaloneRoutingRuntime, type RoutingRuntime } from '../ai-routing/routing-runtime'
import { languageCallLimits, transportTimeoutMs } from '../ai-routing/llm-limits'
import { credentialError, reportConnectionRejection, sanitizedCredentialProviderError } from '../ai-credentials/credential-errors'
import { createCredentialFetch, MAX_MODEL_REQUEST_BYTES, type CredentialHttpTransport } from '../ai-credentials/credential-http-transport'
import type { CredentialUsageObserver } from '../tasks/routing/provider-router'
import type { ModelExecutionLimits } from '../../lib/ai/call-policy'
import { isStructuredOutputRejection, type StructuredOutputMode } from '../../lib/ai/structured-output'
import { endpointInvalidFailure, isWebPageResponse, rejectWebPageResponses } from '../../lib/ai/model-errors'
import { APICallError } from 'ai'
import { modelProviderQueue, modelProviderQueueKey, type AdmissionSlots, type ModelProviderAdmission } from '../../lib/ai/provider-queue'
import { withTokenQuota, type TokenQuotaGate } from '../../lib/ai/quota-admission'
import type { ModelRequestLimits } from '@mina/contracts/schemas/model-call'
import { unavailableLanguageModel, type ModelPreferencesService } from '../language-models/model-preferences.service'

export interface AiChatProviderConfig {
  apiKey: string | undefined
  baseUrl: string | undefined
  model: string | undefined
  providerName: string
  timeoutMs?: number
  fetch?: typeof fetch
  supportsStructuredOutputs?: boolean
  supportsToolCalling?: boolean
  structuredOutputMode?: StructuredOutputMode
  executionLimits?: ModelExecutionLimits
  requestLimits?: ModelRequestLimits
  admission?: ModelProviderAdmission
}

export interface AiChatModelFactory {
  timeoutMs?(): number | undefined
  executionLimits?(): ModelExecutionLimits | undefined
  configurationHash?(): string
  concurrencyKey?(): string
  /** Admission slots for the key; a pool gets one per channel that takes regular traffic, at that channel's own concurrency. */
  concurrencySlots?(): AdmissionSlots
  requestLimits?(): ModelRequestLimits | undefined
  contextWindowTokens?(): number | undefined
  admission?(): ModelProviderAdmission
  structuredOutputModes?(): StructuredOutputMode[]
  /** Whether this provider binding accepts native model tool calls. */
  toolCallingSupported?(): boolean
  /** Starts learning, in the background, whether routes not yet known accept native tool calls (with these tools, when given). */
  learnToolCalling?(tools?: readonly ProbeToolSpec[]): void
  /** The provider rejected native tools: that route (all of them when unknown) uses the text envelope for a while. */
  rejectToolCalling?(routeId?: string): void
  /** A native call failed in a way the tools may have caused; a probe of that route decides. */
  suspectToolCalling?(tools?: readonly ProbeToolSpec[], routeId?: string): void
  /** Counts one agent step against the route that served it, for the connection's protocol figures. */
  countProtocol?(routeId: string, step: ProtocolStep): void
  /** Whether this binding's upstream refused video input recently; absent or false means it may be tried. */
  videoInputRefused?(): boolean
  /** The upstream refused a video part: analyse from stills from now on. */
  rejectVideoInput?(): void
  /** Whether some route of this binding was seen reading video. */
  videoInputConfirmed?(): boolean
  /** Sends each route a short known clip and records which read it (docs/design/agent-plaza/19 §B). */
  probeMedia?(kind: 'video' | 'audio', signal?: AbortSignal): Promise<Array<{ routeId: string; result: MediaProbeResult }>>
  /** Whether every route refused audio recently. */
  audioInputRefused?(): boolean
  audioInputConfirmed?(): boolean
  /** Speech to text for one clip, by the first route that takes audio. */
  transcribe?(audio: { bytes: Uint8Array; mime: string; format: string; name: string }, signal?: AbortSignal): Promise<Transcript>
  /** The canonical model this binding calls, when it is a single named model. */
  modelId?(): string | undefined
  isConfigured(): boolean
  providerName(): string
  createModel(): LanguageModel | undefined
}

export class OpenAiCompatibleChatModelFactory implements AiChatModelFactory {
  constructor(private readonly config: AiChatProviderConfig) {}

  timeoutMs() { return this.config.timeoutMs }
  executionLimits() { return this.config.executionLimits }
  concurrencyKey() { return modelProviderQueueKey(this.config.baseUrl, this.config.apiKey) }
  requestLimits() { return this.config.requestLimits }
  admission(): ModelProviderAdmission { return this.config.admission ?? modelProviderQueue }
  configurationHash() {
    const generationLimits = this.config.requestLimits ?? {}
    return createHash('sha256').update(JSON.stringify([this.config.baseUrl, this.config.model, this.config.providerName,
    this.config.apiKey, this.structuredOutputModes(), this.toolCallingSupported(), generationLimits])).digest('hex')
  }
  structuredOutputModes(): StructuredOutputMode[] {
    const mode = this.config.structuredOutputMode ?? (this.config.supportsStructuredOutputs === true ? 'schema'
      : this.config.supportsStructuredOutputs === false ? 'json' : 'text')
    return mode === 'schema' ? ['schema', 'json', 'text'] : mode === 'json' ? ['json', 'text'] : ['text']
  }

  toolCallingSupported(): boolean { return this.config.supportsToolCalling === true }
  modelId(): string | undefined { return this.config.model || undefined }

  isConfigured(): boolean {
    return Boolean(this.config.apiKey && this.config.baseUrl && this.config.model)
  }

  providerName(): string {
    return this.config.providerName
  }

  createModel(): LanguageModel | undefined {
    const { apiKey, baseUrl, model } = this.config
    if (!apiKey || !baseUrl || !model) {
      return undefined
    }
    const provider = createOpenAICompatible({
      apiKey,
      baseURL: baseUrl,
      includeUsage: true,
      name: this.config.providerName,
      fetch: rejectWebPageResponses(this.config.fetch ?? globalThis.fetch, [apiKey]),
      supportsStructuredOutputs: this.structuredOutputModes()[0] === 'schema',
      transformRequestBody: rewriteVideoParts,
    })
    return provider(model)
  }
}

export interface AiChatRunCredentialBinding {
  credentialSource: CredentialSource
  modelFactory: AiChatModelFactory
}

/**
 * The chat model over a channel pool: one logical model, routed per call. Admission is keyed to
 * the pool and grows with each channel that takes regular traffic.
 */
export class PooledChatModelFactory implements AiChatModelFactory {
  constructor(private readonly models: LlmPoolModels, private readonly config: {
    logicalModel: string | undefined
    timeoutMs?: number
    executionLimits?: ModelExecutionLimits
    requestLimits?: ModelRequestLimits
    admission?: ModelProviderAdmission
    structuredOutputMode: StructuredOutputMode
  }) {}

  timeoutMs() { return this.config.timeoutMs }
  executionLimits() { return this.config.executionLimits }
  requestLimits() { return this.config.requestLimits }
  contextWindowTokens() {
    const configured = this.config.requestLimits?.contextWindowTokens
    const routed = this.config.logicalModel ? this.models.contextWindowTokens(this.config.logicalModel) : undefined
    return configured === undefined ? routed : routed === undefined ? configured : Math.min(configured, routed)
  }
  admission(): ModelProviderAdmission { return this.config.admission ?? modelProviderQueue }
  concurrencyKey() { return this.models.pool.key }
  concurrencySlots() { return this.models.slots() }
  configurationHash() {
    const generationLimits = this.config.requestLimits ?? {}
    const logical = this.config.logicalModel
    return createHash('sha256').update(JSON.stringify([this.models.pool.key, logical,
      this.models.pool.members.map(member => logical ? member.upstreamModel(logical) : undefined), this.models.pool.providerName,
      this.structuredOutputModes(), generationLimits])).digest('hex')
  }
  structuredOutputModes(): StructuredOutputMode[] {
    const mode = this.config.structuredOutputMode
    return mode === 'schema' ? ['schema', 'json', 'text'] : mode === 'json' ? ['json', 'text'] : ['text']
  }
  toolCallingSupported(): boolean { return this.models.toolCallingSupported(this.config.logicalModel ?? '') }
  learnToolCalling(tools?: readonly ProbeToolSpec[]): void {
    if (this.config.logicalModel) this.models.learnToolCalling(this.config.logicalModel, model => probeToolCalling(model, tools?.length ? { tools } : {}))
  }
  rejectToolCalling(routeId?: string): void { if (this.config.logicalModel) this.models.rejectToolCalling(this.config.logicalModel, routeId) }
  suspectToolCalling(tools?: readonly ProbeToolSpec[], routeId?: string): void {
    if (this.config.logicalModel) this.models.suspectToolCalling(this.config.logicalModel, model => probeToolCalling(model, tools?.length ? { tools } : {}), routeId)
  }
  countProtocol(routeId: string, step: ProtocolStep): void { if (this.config.logicalModel) this.models.countProtocol(this.config.logicalModel, routeId, step) }
  videoInputRefused(): boolean { return this.config.logicalModel ? this.models.videoInputRefused(this.config.logicalModel) : false }
  rejectVideoInput(): void { if (this.config.logicalModel) this.models.rejectVideoInput(this.config.logicalModel) }
  videoInputConfirmed(): boolean { return this.config.logicalModel ? this.models.videoInputConfirmed(this.config.logicalModel) : false }
  async probeMedia(kind: 'video' | 'audio', signal?: AbortSignal): Promise<Array<{ routeId: string; result: MediaProbeResult }>> {
    const logical = this.config.logicalModel
    if (!logical) return []
    return kind === 'video' ? this.models.probeVideoInput(logical, signal) : this.models.probeAudioInput(logical, signal)
  }
  audioInputConfirmed(): boolean { return !!this.config.logicalModel && this.models.audioInputConfirmed(this.config.logicalModel) }
  audioInputRefused(): boolean { return this.config.logicalModel ? this.models.audioInputRefused(this.config.logicalModel) : true }
  async transcribe(audio: { bytes: Uint8Array; mime: string; format: string; name: string }, signal?: AbortSignal): Promise<Transcript> {
    if (!this.config.logicalModel) throw new TranscriptionError('No model is bound for transcription.', undefined, true)
    return this.models.transcribe(this.config.logicalModel, audio, signal)
  }
  modelId(): string | undefined { return this.config.logicalModel ? this.models.pool.displayModel(this.config.logicalModel) : undefined }
  isConfigured(): boolean { return Boolean(this.config.logicalModel && this.models.serving(this.config.logicalModel).length) }
  providerName(): string { return this.models.pool.providerName }
  createModel(): LanguageModel | undefined {
    return this.config.logicalModel ? this.models.create(this.config.logicalModel) : undefined
  }
}

/**
 * Rebuilds a run's model binding from its paying pool at call time: the platform's language
 * channels, or the account's connections as they are now. A run pins the pool, not a key, so a
 * connection added, paused or failing mid-run is honoured by its next call.
 */
export class AiChatModelBindingResolver {
  constructor(
    private readonly credentials: AiCredentialResolver,
    private readonly systemFactory: AiChatModelFactory,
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

  /** Use exactly the account's model selection, aliases and current serving pool, without I/O to a provider. */
  async contextWindowTokens(accountId: string, model?: string, credentialSource?: CredentialSource): Promise<number | undefined> {
    const source = credentialSource ?? (await this.credentials.resolveActive({ accountId, capability: 'llm' })).source
    const binding = await this.resolve({ accountId, credentialSource: source, ...(model ? { model } : {}) })
    return binding.modelFactory.contextWindowTokens?.() ?? binding.modelFactory.requestLimits?.()?.contextWindowTokens
  }

  /**
   * Sends the known probe clip through every route the account would use for this model as its
   * video or speech model, so the person learns whether the analysis can use it before relying on
   * it (docs/design/agent-plaza/19 §B). One small model call per route.
   */
  async probeMedia(accountId: string, model: string, kind: 'video' | 'audio', signal?: AbortSignal): Promise<{ result: MediaProbeResult; routes: Array<{ result: MediaProbeResult }> }> {
    const source = (await this.credentials.resolveActive({ accountId, capability: 'llm' })).source
    const binding = await this.resolve({ accountId, credentialSource: source, model, role: kind })
    const routes = await binding.modelFactory.probeMedia?.(kind, signal) ?? []
    const rank: MediaProbeResult[] = ['supported', 'dropped', 'refused', 'unknown']
    const result = rank.find(candidate => routes.some(route => route.result === candidate)) ?? 'unknown'
    return { result, routes: routes.map(route => ({ result: route.result })) }
  }

  async resolve(input: {
    accountId: string
    credentialSource: CredentialSource
    /** The conversation's canonical override; absence inherits, unavailability is reported. */
    model?: string | undefined
    workflowId?: string | undefined
    projectId?: string | undefined
    role?: LanguageModelRole
  }): Promise<AiChatRunCredentialBinding> {
    const role = input.role ?? 'assistant'
    const defaults = await this.routing?.preferences?.defaults(input.accountId, {
      ...(input.workflowId ? { workflowId: input.workflowId } : {}), ...(input.projectId ? { projectId: input.projectId } : {}),
    })
    const selected = input.model ?? defaults?.effective[role].model
    const scope = input.model ? 'thread' : defaults?.effective[role].source ?? 'account'
    if (defaults) {
      if (!selected) throw unavailableLanguageModel(undefined, role, scope, input)
      await this.routing!.preferences!.assertSelectable(input.accountId, selected, role).catch((error: unknown) => {
        if (error instanceof HttpError && error.code === 'LANGUAGE_MODEL_UNAVAILABLE') throw unavailableLanguageModel(selected, role, scope, input)
        throw error
      })
    }
    if (input.credentialSource === 'system') {
      await this.credentials.resolveSystem({ capability: 'llm' })
      const config = await this.systemSettings?.resolve('llm')
      if (!config || !this.routing) return { credentialSource: 'system', modelFactory: this.systemFactory }
      const pool = await platformLlmPool(this.routing.directory, config, await languageModelNames(this.routing.languageModels))
      const models = await new LlmPoolModels(pool, this.routing.runtime, { structuredOutputs: config.structuredOutputMode === 'schema' }).prepare()
      // A chosen model runs only while the platform still offers it and a channel serves it.
      const chosen = selected && await platformOffers(this.routing.languageModels, config, selected) && models.serving(selected).length ? selected : undefined
      if (selected && !chosen) throw unavailableLanguageModel(selected, role, scope, input)
      const limits = languageCallLimits(config, config.timeoutMs, 'platform', models)
      return { credentialSource: 'system', modelFactory: new PooledChatModelFactory(models, {
        ...(this.systemFactory.admission ? { admission: this.systemFactory.admission() } : {}),
        logicalModel: chosen ?? pool.logical('chat'),
        timeoutMs: limits.timeoutMs,
        structuredOutputMode: config.structuredOutputMode,
        executionLimits: limits.executionLimits,
        requestLimits: limits.requestLimits,
      }) }
    }
    const active = await this.credentials.resolveActive({ accountId: input.accountId, capability: 'llm', provider: 'openai_compatible' })
    // The account moved this capability back to the platform after the run started: the run still
    // bills to the account's keys, so it needs one of them.
    if (active.source !== 'user') throw credentialError.missing()
    const platform = await this.systemSettings?.resolve('llm').catch(() => undefined)
    const base = languageCallLimits(platform, this.timeoutMs, 'account')
    const connections = active.members.map(member => {
      const credential = member.open()
      return { credential, weight: member.weight, fetch: this.observedFetch(credential, transportTimeoutMs(base.executionLimits)),
        ...(member.limits ? { limits: member.limits } : {}), ...(member.label ? { label: member.label } : {}) }
    })
    const pool = accountLlmPool(input.accountId, connections, await languageModelNames(this.routing?.languageModels))
    const mode = accountStructuredOutputMode(connections.map(connection => connection.credential))
    const runtime = this.routing?.runtime ?? standaloneRoutingRuntime()
    const models = await new LlmPoolModels(pool, runtime, { structuredOutputs: mode === 'schema' }).prepare()
    const limits = languageCallLimits(platform, this.timeoutMs, 'account', models)
    // A chosen model on the account's own keys: any of its connections whose relay carries it.
    const chosen = selected && models.serving(pool.logicalFor(selected)).length ? pool.logicalFor(selected) : undefined
    if (selected && !chosen) throw unavailableLanguageModel(selected, role, scope, input)
    return {
      credentialSource: 'user',
      modelFactory: new PooledChatModelFactory(models, {
        // Bound once per run: with growth off the run keeps exactly the admission it always had.
        ...(this.tokenQuota?.enabled()
          ? { admission: withTokenQuota(this.userAdmission ?? this.systemFactory.admission?.() ?? modelProviderQueue, input.accountId, this.tokenQuota) }
          : this.userAdmission ? { admission: this.userAdmission }
            : this.systemFactory.admission ? { admission: this.systemFactory.admission() } : {}),
        logicalModel: chosen ?? pool.logical('chat'),
        timeoutMs: limits.timeoutMs,
        executionLimits: limits.executionLimits,
        requestLimits: limits.requestLimits,
        structuredOutputMode: mode,
      }),
    }
  }

  /**
   * Every request on an account key goes through the pinned transport; a 401 marks that key
   * invalid, and other upstream errors are reduced to their status before they leave.
   */
  private observedFetch(credential: ResolvedUserCredential, timeoutMs: number): typeof fetch {
    const safeFetch = createCredentialFetch(this.transport, {
      // Attachments travel inside the request body, so this ceiling is what decides whether a
      // conversation about an image reaches a user-named endpoint at all.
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
      } else if (isWebPageResponse(response)) {
        // A web page is not an answer: count it against the connection, never as its success.
        await this.observer?.reportFailure?.(credential.credentialVersionId, 'AI_PROVIDER_ENDPOINT_INVALID').catch(() => undefined)
        throw await endpointInvalidFailure(response)
      } else if (response.ok) {
        await this.observer?.reportSuccess(credential.credentialVersionId).catch(() => undefined)
      } else {
        await reportConnectionRejection(this.observer, credential.credentialVersionId, response)
        const responseBody = await response.text()
        const formatRejected = isStructuredOutputRejection(new APICallError({ message: '', url: '', requestBodyValues: {},
          statusCode: response.status, responseBody }))
        const answer = { statusCode: response.status, responseBody, responseHeaders: response.headers }
        // Only the redacted words travel on: the raw body stops here.
        throw withUpstreamDetail(Object.assign(sanitizedCredentialProviderError(response.status, answer),
          formatRejected ? { structuredOutputRejected: true } : {}), upstreamFailureDetail(answer, [credential.apiKey]))
      }
      return response
    }) as typeof fetch
  }
}
