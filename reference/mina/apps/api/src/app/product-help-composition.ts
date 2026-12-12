/**
 * Fills the help assistant's ports from the paths every other AI feature
 * uses: credential resolution (platform or own keys, platform off means own
 * keys only), routed models and admission, the account guard, pricing and
 * credits, the membership token quota, media. The help module itself imports
 * none of these.
 */
import { createOpenAICompatible } from '@ai-sdk/openai-compatible'
import { embedMany } from 'ai'

import type { MinaDbClient } from '../db/client'
import { rejectWebPageResponses } from '../lib/ai/model-errors'
import { modelProviderQueue } from '../lib/ai/provider-queue'
import { HttpError } from '../lib/http/http-error'
import type { AccountsService } from '../modules/accounts/accounts.service'
import type { AiCredentialResolver } from '../modules/ai-credentials/credential-resolver'
import type { PlatformSettingsService } from '../modules/ai-credentials/platform-settings.service'
import { channelServes, type PlatformChannelDirectory } from '../modules/ai-routing/platform-channel-directory'
import { languageModelNames, platformLlmModelName } from '../modules/ai-routing/llm-pool'
import type { BillingService } from '../modules/billing/billing.service'
import type { AiChatModelBindingResolver, AiChatModelFactory } from '../modules/chat/ai-chat-provider'
import { attributeToConnection, classifyChatAssistantError } from '../modules/chat/chat-error-classifier'
import type { QuotaService } from '../modules/growth/quota.service'
import type { LanguageModelsService } from '../modules/language-models/language-models.service'
import type { MediaObjectService } from '../modules/media/media-object.service'
import { estimateTokenCharge } from '../modules/pricing/token-charge'
import type { PricingService } from '../modules/pricing/pricing.service'
import { HelpContentService } from '../modules/product-help/content/content.service'
import { HelpContentStore } from '../modules/product-help/content/snapshot'
import { HelpRepository } from '../modules/product-help/help.repository'
import { createAdminHelpRoutes, createHelpRoutes } from '../modules/product-help/help.routes'
import { HelpService } from '../modules/product-help/help.service'
import {
  HelpEmbeddingRefusedError, HelpModelUnavailableError, type HelpAccessGuard, type HelpAnswerModel, type HelpEmbedding, type HelpMedia, type HelpModelAccess,
} from '../modules/product-help/ports'
import { HelpIndexService } from '../modules/product-help/retrieval/index.service'
import { HelpRetriever } from '../modules/product-help/retrieval/retriever'
import type { OperationGuard } from '../modules/security/operation-guard'
import type { SystemProviderSource } from '../modules/system-settings/system-settings.repository'

export interface ProductHelpDependencies {
  db: MinaDbClient
  accounts: AccountsService
  credentials: AiCredentialResolver
  bindings: AiChatModelBindingResolver
  platformSettings: PlatformSettingsService
  systemSettings: SystemProviderSource
  channels: PlatformChannelDirectory
  languageModels: LanguageModelsService
  pricing: PricingService
  billing: BillingService
  quota: QuotaService
  guard: OperationGuard
  media: MediaObjectService
}

const describe = (error: unknown, source?: 'system' | 'user') => {
  const classified = classifyChatAssistantError(error)
  const attributed = source ? attributeToConnection(classified, source) : classified
  return {
    code: attributed.code,
    messageKey: attributed.messageKey,
    message: attributed.message,
    ...(attributed.params ? { params: attributed.params } : {}),
  }
}

const insufficientCredits = (error: unknown) => error instanceof HttpError && error.code === 'INSUFFICIENT_CREDITS'
const pricingMissing = (error: unknown) => error instanceof HttpError && error.code === 'PRICING_RULE_NOT_FOUND'

function modelAccess(deps: ProductHelpDependencies): HelpModelAccess {
  const vision = async (model: string | undefined) => {
    if (!model) return false
    const entry = (await deps.languageModels.catalog()).find(item => item.id === model)
    return entry?.vision === true
  }
  const answerModel = async (factory: AiChatModelFactory, source: 'system' | 'user'): Promise<HelpAnswerModel> => {
    const modelId = factory.modelId?.()
    const admission = factory.admission?.() ?? modelProviderQueue
    return {
      credentialSource: source,
      modelId,
      providerName: factory.providerName(),
      create: () => {
        const model = factory.createModel()
        if (!model) throw new HelpModelUnavailableError(describe(new HttpError(503, 'AI_PROVIDER_NOT_CONFIGURED', { fallbackMessage: 'No language model is configured.' }), source))
        return model
      },
      toolCalling: () => factory.toolCallingSupported?.() ?? false,
      learnToolCalling: tools => factory.learnToolCalling?.(tools),
      rejectToolCalling: () => factory.rejectToolCalling?.(),
      readsImages: await vision(modelId),
      contextWindowTokens: factory.contextWindowTokens?.() ?? factory.requestLimits?.()?.contextWindowTokens,
      maxOutputTokens: factory.requestLimits?.()?.maxOutputTokens,
      admit: async (signal, run) => {
        const lease = await admission.acquire(factory.concurrencyKey?.() ?? 'help', { signal, ...(factory.concurrencySlots ? { slots: factory.concurrencySlots() } : {}) })
        try { return await run(signal) }
        finally { lease.release() }
      },
    }
  }
  const platformModels = async () => (await deps.languageModels.catalog()).filter(model => model.enabled && model.platform).map(model => model.id)
  return {
    async resolve({ accountId, model, recommendedModel }) {
      try {
        const active = await deps.credentials.resolveActive({ accountId, capability: 'llm' })
        // The administrator's recommended model is the default on platform AI while the platform still offers it.
        const chosen = model ?? (active.source === 'system' && recommendedModel && (await platformModels()).includes(recommendedModel) ? recommendedModel : undefined)
        const binding = await deps.bindings.resolve({ accountId, credentialSource: active.source, role: 'assistant', ...(chosen ? { model: chosen } : {}) })
        if (!binding.modelFactory.isConfigured()) {
          throw new HttpError(503, 'AI_PROVIDER_NOT_CONFIGURED', { fallbackMessage: 'No language model is configured.' })
        }
        return answerModel(binding.modelFactory, binding.credentialSource)
      } catch (error) {
        if (error instanceof HelpModelUnavailableError) throw error
        throw new HelpModelUnavailableError(describe(error))
      }
    },
    async settle({ accountId, callId, model, inputTokens, outputTokens }) {
      const totalTokens = inputTokens + outputTokens
      if (model.credentialSource === 'user') {
        if (deps.quota.enabled()) await deps.quota.recordTokens(accountId, totalTokens, callId)
        return {}
      }
      if (totalTokens <= 0) return {}
      const charge = await estimateTokenCharge(deps.pricing, { provider: model.providerName, model: model.modelId ?? 'default', inputTokens, outputTokens, totalTokens })
      if (charge.amount <= 0) return { chargedCredits: 0 }
      await deps.billing.chargeUsage({
        accountId, amount: charge.amount, currency: charge.currency, billingMetric: 'token', taskKind: 'ai_chat',
        provider: model.providerName, model: model.modelId ?? 'default', description: 'Help assistant token usage',
        idempotencyKey: `help_call:${callId}:charge`, sourceId: callId, sourceType: 'ai_call',
        metadata: { purpose: 'help_answer', inputTokens, outputTokens, totalTokens, inputUnitPrice: charge.inputUnitPrice, outputUnitPrice: charge.outputUnitPrice },
      })
      return { chargedCredits: charge.amount }
    },
    describe: (error, model) => describe(error, model?.credentialSource),
    platformModels,
  }
}

function embedding(deps: ProductHelpDependencies): HelpEmbedding {
  const platformEnabled = async () => (await deps.platformSettings.getPublicSettings()).systemCredentialsEnabled
  const channels = async () => ((await deps.channels.snapshot()).channels.get('llm') ?? []).filter(channel => channel.enabled && channel.apiKey && channel.baseUrl)
  return {
    platformEnabled,
    async models() {
      return [...new Set((await channels()).flatMap(channel => channel.models))].sort()
    },
    async serves(model) {
      return (await channels()).some(channel => channelServes(channel, model))
    },
    async embed({ texts, model, dimensions, signal, payer }) {
      if (!await platformEnabled()) throw new HelpEmbeddingRefusedError('platform_off')
      const config = await deps.systemSettings.resolve('llm').catch(() => undefined)
      const providerName = config?.providerName ?? 'mina-ai'
      if (payer) {
        try { await deps.billing.requirePositiveBalance(payer.accountId) }
        catch (error) { throw insufficientCredits(error) ? new HelpEmbeddingRefusedError('insufficient_credits') : error }
        try { await estimateTokenCharge(deps.pricing, { provider: providerName, model, inputTokens: 1, outputTokens: 0, totalTokens: 1 }) }
        catch (error) { if (pricingMissing(error)) throw new HelpEmbeddingRefusedError('pricing_missing'); throw new HelpEmbeddingRefusedError('embedding_failed', error) }
      }
      const serving = (await channels()).filter(channel => channelServes(channel, model))
      if (!serving.length) throw new HelpEmbeddingRefusedError('not_configured')
      const names = await languageModelNames(deps.languageModels)
      // Heavier channels first, the rest as fallbacks: a channel that fails hands over to the next.
      const ordered = [...serving].sort((a, b) => b.weight * Math.random() - a.weight * Math.random())
      let failure: unknown
      for (const channel of ordered) {
        signal.throwIfAborted()
        try {
          const provider = createOpenAICompatible({ name: 'help-embedding', baseURL: channel.baseUrl, apiKey: channel.apiKey,
            fetch: rejectWebPageResponses(globalThis.fetch, [channel.apiKey]) })
          const result = await embedMany({
            model: provider.embeddingModel(platformLlmModelName(channel, model, names) ?? model),
            values: [...texts], providerOptions: { 'help-embedding': { dimensions } }, maxRetries: 0, abortSignal: signal,
          })
          const inputTokens = result.usage?.tokens
          let chargedCredits: number | undefined
          if (payer) {
            // A provider that reports no usage is charged on a conservative estimate, as knowledge retrieval is.
            const tokens = inputTokens ?? Math.ceil(texts.reduce((n, text) => n + new TextEncoder().encode(text).byteLength, 0) / 2)
            const charge = await estimateTokenCharge(deps.pricing, { provider: providerName, model, inputTokens: tokens, outputTokens: 0, totalTokens: tokens })
            if (charge.amount > 0) {
              await deps.billing.chargeUsage({
                accountId: payer.accountId, amount: charge.amount, currency: charge.currency, billingMetric: 'token', taskKind: 'ai_chat',
                provider: providerName, model, description: 'Help search embedding token usage',
                idempotencyKey: `help_call:${payer.callId}:charge`, sourceId: payer.callId, sourceType: 'ai_call',
                metadata: { purpose: 'help_query_embedding', inputTokens: tokens },
              })
            }
            chargedCredits = charge.amount
          }
          return { vectors: result.embeddings, inputTokens, ...(chargedCredits !== undefined ? { chargedCredits } : {}) }
        } catch (error) {
          if (signal.aborted) throw error
          failure = error
        }
      }
      throw new HelpEmbeddingRefusedError('embedding_failed', failure)
    },
  }
}

const media = (service: MediaObjectService): HelpMedia => ({
  async readImage(accountId, mediaObjectId) {
    const item = await service.getMediaObject(accountId, mediaObjectId)
    if (item.kind !== 'image' || item.status !== 'ready') throw new HttpError(422, 'HELP_IMAGE_INVALID', { fallbackMessage: 'Attach an uploaded image.', messageKey: 'api_error_validation_failed' })
    return { bytes: await service.readObject(accountId, mediaObjectId), mimeType: item.mimeType ?? 'image/png' }
  },
})

const guard = (operationGuard: OperationGuard): HelpAccessGuard => ({
  assertAllowed: (accountId, source) => operationGuard.assertAllowed({ accountId, action: 'chat_assistant', billingModes: [source === 'system' ? 'platform_credit' : 'byok'] }),
})

export function createProductHelp(deps: ProductHelpDependencies) {
  const repository = new HelpRepository(deps.db)
  const store = new HelpContentStore(repository)
  const models = modelAccess(deps)
  const vectors = embedding(deps)
  const index = new HelpIndexService(repository, store, vectors)
  const retriever = new HelpRetriever(repository, vectors, async call => {
    await repository.beginCall({ id: call.id, accountId: call.accountId, purpose: 'query_embedding', credentialSource: 'system',
      providerName: 'help-embedding', modelId: call.model, startedAt: call.startedAt })
    await repository.finishCall(call.id, {
      ...(call.inputTokens !== undefined ? { inputTokens: call.inputTokens } : {}),
      ...(call.chargedCredits !== undefined ? { chargedCredits: call.chargedCredits } : {}),
      ...(call.errorCode ? { errorCode: call.errorCode } : {}),
    })
  })
  const content = new HelpContentService(repository, store, index, models)
  const help = new HelpService(repository, store, retriever, models, guard(deps.guard), media(deps.media))
  return {
    routes: createHelpRoutes(help, deps.accounts),
    adminRoutes: createAdminHelpRoutes({ content, index, help }, deps.accounts),
    /** Scheduler phase: builds a due search index, if any. */
    maintenance: { advance: () => index.advance() },
    /** The configured embedding model, so the pricing console offers it. */
    embeddingModel: async () => (await repository.vectorSettings())?.embeddingModel ?? undefined,
  }
}

export type ProductHelpModule = ReturnType<typeof createProductHelp>
