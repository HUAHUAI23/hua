import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { embed, generateText } from 'ai'
import type { KnowledgeModelProfileVersion } from '@mina/contracts/modules/knowledge'
import type { SecretBox } from '../../../lib/crypto/secret-box'
import { HttpError } from '../../../lib/http/http-error'
import { rejectWebPageResponses } from '../../../lib/ai/model-errors'
import { modelProviderQueueKey, type ModelProviderAdmission, type ModelProviderLease } from '../../../lib/ai/provider-queue'
import { createCredentialFetch, type CredentialHttpTransport } from '../../ai-credentials/credential-http-transport'
import { contentFingerprint } from '../domain/content-fingerprint'
import { invalidDatabaseJsonPath } from '../domain/database-json'
import { knowledgeError } from '../knowledge-error'
import { knowledgeSecretAad } from '../knowledge-model-profiles.service'
import type { KnowledgeModelProfilesRepository } from '../repositories/knowledge-model-profiles.repository'
import type { KnowledgeLease } from '../repositories/knowledge-jobs.repository'
import type { KnowledgeCallOwner, KnowledgeCallReceipt, KnowledgeCallResult, KnowledgeModelPurpose, KnowledgePlatformCallsRepository } from '../repositories/knowledge-platform-calls.repository'
import { OpenAiCompatibleChatModelFactory, type AiChatModelFactory } from '../../chat/ai-chat-provider'

export const KNOWLEDGE_RETRIEVAL_PROVIDER = 'knowledge-platform'
export interface KnowledgeRunModelBinding { modelFactory: AiChatModelFactory; temperature: number }
export type KnowledgeRunModelResolver = (profileVersionId: string, purpose: 'planning' | 'reranking') => Promise<KnowledgeRunModelBinding>
export interface KnowledgeQueryEmbeddingBinding {
  modelId: string; dimensions: number; maxInputTokens: number; timeoutMs: number
  generate(value: string, signal: AbortSignal, onDispatch: () => void): Promise<{ vector: number[]; inputTokens: number | null }>
}
export type KnowledgeQueryEmbeddingResolver = (profileVersionId: string) => Promise<KnowledgeQueryEmbeddingBinding>

export interface KnowledgeModelRequest {
  profileVersionId: string
  requestKey: string
  lease?: KnowledgeLease
  retrievalId?: string
  signal: AbortSignal
}
export interface KnowledgePlatformModel {
  generate(input: KnowledgeModelRequest & { purpose: Exclude<KnowledgeModelPurpose, 'embedding'>; system: string; prompt: string }): Promise<string>
  embedding(input: KnowledgeModelRequest & { value: string }): Promise<number[]>
}
const tokens = (value: number | undefined) => value !== undefined && Number.isSafeInteger(value) && value >= 0 && value <= 2_147_483_647 ? value : null
const providerId = (value: string | undefined) => value && /^[\w.:-]{1,240}$/.test(value) ? value : null
const validVector = (value: number[], dimensions: number) => value.length === dimensions && value.every(Number.isFinite) && value.some(n => n !== 0)

/** Offline knowledge work and index embeddings use the platform cost ledger.
 * Production retrieval factories use the assistant run's metering and credit ledger.
 * The only transport is DNS-pinned HTTPS; each physical request is tracked by
 * either the offline cost ledger or the assistant's durable call receipt. */
export class PlatformKnowledgeModel implements KnowledgePlatformModel {
  constructor(
    private readonly profiles: KnowledgeModelProfilesRepository,
    private readonly calls: KnowledgePlatformCallsRepository,
    private readonly box: SecretBox | undefined,
    private readonly outbound: { assertOutboundAllowed(): Promise<void> },
    private readonly transport: CredentialHttpTransport,
    private readonly admission: ModelProviderAdmission,
    private readonly offlineAdmission: ModelProviderAdmission,
    private readonly budgets: { dailyUsd: number; jobUsd: number },
  ) {}
  async listPriceableModels() {
    const profiles = (await this.profiles.list()).filter(profile => ['planning', 'reranking', 'embedding'].includes(profile.purpose) && !profile.retiredAt && !profile.version.credentialRevoked)
    return [...new Set(profiles.map(profile => profile.version.model))].sort().map(model => ({
      billingMetric: 'token' as const, displayName: `${model} · Knowledge retrieval`, model, pricingKeys: [], provider: KNOWLEDGE_RETRIEVAL_PROVIDER, taskKind: 'ai_chat' as const,
    }))
  }
  async resolveQueryEmbedding(profileVersionId: string): Promise<KnowledgeQueryEmbeddingBinding> {
    const fixed = await this.profiles.version(profileVersionId)
    if (!fixed || fixed.purpose !== 'embedding' || !fixed.version.dimensions) throw knowledgeError('KNOWLEDGE_CONFIG_MISSING', 'The published embedding profile is required.')
    const profile = fixed.version
    return { modelId: profile.model, dimensions: profile.dimensions!, maxInputTokens: profile.parameters.maxInputTokens, timeoutMs: profile.parameters.timeoutMs,
      generate: async (value, callerSignal, onDispatch) => {
        const signal = AbortSignal.any([callerSignal, AbortSignal.timeout(profile.parameters.timeoutMs)])
        signal.throwIfAborted()
        const bound = new TextEncoder().encode(value).byteLength + 256
        if (bound > profile.parameters.maxInputTokens || bound * profile.parameters.inputUsdPerMillion / 1e6 > profile.parameters.maxCallUsd) throw knowledgeError('KNOWLEDGE_BUDGET_EXCEEDED', 'Query embedding exceeds the configured input or cost limit.')
        await this.outbound.assertOutboundAllowed()
        const apiKey = await this.credential(profile)
        const lease = await this.admission.acquire(modelProviderQueueKey(profile.baseUrl, apiKey), { signal })
        try {
          const active = AbortSignal.any([signal, ...(lease.signal ? [lease.signal] : [])])
          const pinned = createCredentialFetch(this.transport, { timeoutMs: profile.parameters.timeoutMs, maxRequestBytes: 1_048_576, maxResponseBytes: 2_097_152 })
          const guarded = (async (url: Parameters<typeof fetch>[0], options?: Parameters<typeof fetch>[1]) => {
            await this.outbound.assertOutboundAllowed(); await this.credential(profile); active.throwIfAborted(); onDispatch()
            return pinned(url, { ...options, signal: active })
          }) as typeof fetch
          const provider = createOpenAICompatible({ name: KNOWLEDGE_RETRIEVAL_PROVIDER, baseURL: profile.baseUrl, apiKey, fetch: rejectWebPageResponses(guarded, [apiKey]) })
          const response = await embed({ model: provider.embeddingModel(profile.model), value, providerOptions: { [KNOWLEDGE_RETRIEVAL_PROVIDER]: { dimensions: profile.dimensions! } }, maxRetries: 0, abortSignal: active, experimental_telemetry: { isEnabled: false } })
          return { vector: response.embedding, inputTokens: tokens(response.usage.tokens) }
        } finally { lease.release() }
      },
    }
  }
  async resolveRunModel(profileVersionId: string, purpose: 'planning' | 'reranking'): Promise<KnowledgeRunModelBinding> {
    const fixed = await this.profiles.version(profileVersionId)
    if (!fixed || fixed.purpose !== purpose) throw knowledgeError('KNOWLEDGE_CONFIG_MISSING', 'A model profile for this exact purpose is required.')
    const profile = fixed.version, parameters = profile.parameters
    await this.outbound.assertOutboundAllowed()
    const apiKey = await this.credential(profile)
    const pinnedFetch = createCredentialFetch(this.transport, { timeoutMs: parameters.timeoutMs, maxRequestBytes: 1_048_576, maxResponseBytes: 2_097_152 })
    const guardedFetch = (async (url: Parameters<typeof fetch>[0], options?: Parameters<typeof fetch>[1]) => {
      await this.outbound.assertOutboundAllowed(); await this.credential(profile)
      const body = JSON.parse(String(options?.body)) as { messages: { content: string }[]; max_tokens?: number }
      const inputBound = body.messages.reduce((sum, message) => sum + new TextEncoder().encode(message.content).byteLength, 256)
      const cost = (inputBound * parameters.inputUsdPerMillion + (body.max_tokens ?? parameters.maxOutputTokens) * parameters.outputUsdPerMillion) / 1_000_000
      if (inputBound > parameters.maxInputTokens || cost > parameters.maxCallUsd) throw knowledgeError('KNOWLEDGE_BUDGET_EXCEEDED', 'The retrieval exceeds its configured input or supplier cost limit.')
      return pinnedFetch(url, options)
    }) as typeof fetch
    return { temperature: parameters.temperature, modelFactory: new OpenAiCompatibleChatModelFactory({
      apiKey, baseUrl: profile.baseUrl, model: profile.model, providerName: KNOWLEDGE_RETRIEVAL_PROVIDER,
      admission: this.admission, fetch: guardedFetch, timeoutMs: parameters.timeoutMs,
      requestLimits: { maxInputCharacters: parameters.maxInputTokens, maxOutputTokens: parameters.maxOutputTokens, contextWindowTokens: parameters.maxInputTokens + parameters.maxOutputTokens },
    }) }
  }
  async generate(input: KnowledgeModelRequest & { purpose: Exclude<KnowledgeModelPurpose, 'embedding'>; system: string; prompt: string }) {
    const result = await this.run(input, input.purpose, { system: input.system, prompt: input.prompt }, async (provider, profile, signal) => {
      const response = await generateText({ model: provider.chatModel(profile.model), system: input.system, prompt: input.prompt, maxOutputTokens: profile.parameters.maxOutputTokens, temperature: profile.parameters.temperature, maxRetries: 0, abortSignal: signal, experimental_telemetry: { isEnabled: false } })
      const result = invalidDatabaseJsonPath(response.text) === null ? { text: response.text } : { unusableTextJson: JSON.stringify(response.text) }
      return this.receipt(profile, result, tokens(response.usage.inputTokens), tokens(response.usage.outputTokens), response.response.headers?.['x-request-id'] ?? response.response.id)
    })
    if (!('text' in result)) throw knowledgeError('KNOWLEDGE_UNAVAILABLE', 'The stored model response is invalid.')
    return result.text
  }
  async embedding(input: KnowledgeModelRequest & { value: string }) {
    const result = await this.run(input, 'embedding', { value: input.value }, async (provider, profile, signal) => {
      const response = await embed({ model: provider.embeddingModel(profile.model), value: input.value, providerOptions: { 'knowledge-platform': { dimensions: profile.dimensions! } }, maxRetries: 0, abortSignal: signal, experimental_telemetry: { isEnabled: false } })
      return this.receipt(profile, { embedding: response.embedding }, tokens(response.usage.tokens), 0, response.response?.headers?.['x-request-id'])
    })
    const profile = await this.profiles.version(input.profileVersionId)
    // Invalid dimensions still incurred a call and stay in the cost ledger.
    if (!profile || !('embedding' in result) || !validVector(result.embedding, profile.version.dimensions!)) throw knowledgeError('KNOWLEDGE_UNAVAILABLE', 'The embedding response does not match its fixed embedding space.')
    return result.embedding
  }
  private receipt(profile: KnowledgeModelProfileVersion, result: KnowledgeCallResult, inputTokens: number | null, outputTokens: number | null, id?: string): KnowledgeCallReceipt {
    const known = inputTokens !== null && outputTokens !== null
    const cost = known ? (inputTokens * profile.parameters.inputUsdPerMillion + outputTokens * profile.parameters.outputUsdPerMillion) / 1_000_000 : profile.parameters.maxCallUsd
    return { result, inputTokens, outputTokens, costUsd: Math.ceil(cost * 1e9) / 1e9, usageSource: known ? 'provider' : 'estimate', providerRequestId: providerId(id) }
  }
  private async credential(profile: KnowledgeModelProfileVersion) {
    if (!this.box) throw knowledgeError('KNOWLEDGE_CONFIG_MISSING', 'Platform knowledge encryption is not configured.')
    const secret = await this.profiles.secret(profile.id)
    if (!secret || secret.revoked || secret.retired || secret.bindingVersionId !== profile.bindingVersionId) throw knowledgeError('KNOWLEDGE_CONFIG_MISSING', 'The pinned platform model credential is unavailable.')
    try { return this.box.open(secret.encryptedSecret, knowledgeSecretAad(secret.bindingId, secret.bindingVersionId)) }
    catch { throw knowledgeError('KNOWLEDGE_CONFIG_MISSING', 'The pinned platform model credential cannot be decrypted.') }
  }
  private async run(input: KnowledgeModelRequest, purpose: KnowledgeModelPurpose, content: Record<string, string>, invoke: (provider: ReturnType<typeof createOpenAICompatible>, profile: KnowledgeModelProfileVersion, signal: AbortSignal) => Promise<KnowledgeCallReceipt>): Promise<KnowledgeCallResult> {
    input.signal.throwIfAborted()
    const fixed = await this.profiles.version(input.profileVersionId)
    if (!fixed || fixed.purpose !== purpose) throw knowledgeError('KNOWLEDGE_CONFIG_MISSING', 'A model profile for this exact purpose is required.')
    const profile = fixed.version
    // UTF-8 bytes plus framing is a conservative bound for supported text input;
    // source text is never truncated merely to make it fit a model call.
    const inputBound = Object.values(content).reduce((n, value) => n + new TextEncoder().encode(value).byteLength, 256)
    const maxCost = (inputBound * profile.parameters.inputUsdPerMillion + (purpose === 'embedding' ? 0 : profile.parameters.maxOutputTokens * profile.parameters.outputUsdPerMillion)) / 1_000_000
    if (inputBound > profile.parameters.maxInputTokens || maxCost > profile.parameters.maxCallUsd) throw knowledgeError('KNOWLEDGE_BUDGET_EXCEEDED', 'The source unit exceeds this model profile input or cost limit.')
    const timeout = AbortSignal.timeout(profile.parameters.timeoutMs)
    let signal = AbortSignal.any([input.signal, timeout])
    let offline: ModelProviderLease | undefined, providerLease: ModelProviderLease | undefined, owner: KnowledgeCallOwner | undefined
    try {
      await this.outbound.assertOutboundAllowed()
      const apiKey = await this.credential(profile)
      if (input.lease || !input.retrievalId) offline = await this.offlineAdmission.acquire('knowledge-platform-offline', { signal })
      signal = AbortSignal.any([signal, ...(offline?.signal ? [offline.signal] : [])])
      providerLease = await this.admission.acquire(modelProviderQueueKey(profile.baseUrl, apiKey), { signal })
      signal = AbortSignal.any([signal, ...(providerLease.signal ? [providerLease.signal] : [])])
      signal.throwIfAborted()
      await this.outbound.assertOutboundAllowed(); await this.credential(profile)
      const reservation = await this.calls.reserve({ requestKey: input.requestKey, inputHash: contentFingerprint({ purpose, content }), profile, purpose, lease: input.lease, retrievalId: input.retrievalId, dailyBudgetUsd: this.budgets.dailyUsd, jobBudgetUsd: this.budgets.jobUsd })
      if (reservation.kind === 'cached') return reservation.result
      owner = reservation.owner
      const pinnedFetch = createCredentialFetch(this.transport, { timeoutMs: profile.parameters.timeoutMs, maxRequestBytes: 1_048_576, maxResponseBytes: 2_097_152 })
      const guardedFetch = (async (url: Parameters<typeof fetch>[0], options?: Parameters<typeof fetch>[1]) => {
        signal.throwIfAborted()
        await this.outbound.assertOutboundAllowed(); await this.credential(profile)
        await this.calls.dispatch(owner!, input.lease)
        signal.throwIfAborted()
        return pinnedFetch(url, { ...options, signal })
      }) as typeof fetch
      const provider = createOpenAICompatible({ name: 'knowledge-platform', baseURL: profile.baseUrl, apiKey, fetch: rejectWebPageResponses(guardedFetch, [apiKey]) })
      const receipt = await invoke(provider, profile, signal)
      await this.calls.succeed(owner, receipt)
      signal.throwIfAborted()
      return receipt.result
    } catch (error) {
      const code = signal.aborted ? 'KNOWLEDGE_CALL_ABORTED' : error instanceof HttpError ? error.code : 'KNOWLEDGE_PROVIDER_FAILED'
      if (owner) await this.calls.fail(owner, code)
      // Never attach a provider error/cause: it may contain prompts or secrets.
      if (error instanceof HttpError) throw error
      throw knowledgeError('KNOWLEDGE_UNAVAILABLE', signal.aborted ? 'The knowledge model call was canceled or timed out.' : 'The knowledge model provider did not return a valid response.')
    } finally { providerLease?.release(); offline?.release() }
  }
}
