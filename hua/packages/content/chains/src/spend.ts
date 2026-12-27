/** 解析当前对话模型的价格、上限与视觉采样参数。显式 routes 优先覆盖，其余走统一模型价格与上限解析。 */
import { isDeepStrictEqual } from 'node:util'
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import type { LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import type { SessionId } from '@deepseek-ai/dsh-session'
import {
  formatChatModelKey,
  LlmModelPricingError,
  resolveChatModelRuntime,
  resolveLiveChatModelPrice,
} from '@hua/connections'
import type { CanvasId } from '@hua/ids'
import type {} from '@hua/media-store'
import { recordUsage } from '@hua/usage'
import { z } from 'zod'
import type { ChainSpend } from './host.ts'
import { ChainError } from './errors.ts'
import { extractionSourceHash, resolveContext, type ChainInputServices } from './input.ts'
import { localChains } from './local.ts'
import { createWatchMediaReader } from './production/watch/preflight.ts'
import { prepareChainQuote, prepareConversation, type ChainLimits, type ChainPrice, type ChainPricing } from './quote.ts'
import type { ChainRequest } from './requests.ts'
import type { ChainCallUsage, ChainModelBinding } from './stream.ts'
import { fingerprint, requestHash } from './stored-input.ts'

const count = z.int().positive()
const rate = z.number().nonnegative()
export const routesSchema = z.object({
  routes: z.array(z.strictObject({
    provider: z.string().min(1), model: z.string().min(1),
    price: z.strictObject({ currency: z.enum(['CNY', 'USD']), input: rate, output: rate, cacheRead: rate, cacheWrite: rate }),
    limits: z.strictObject({ maxRepairs: z.int().nonnegative(), maxInputTokens: count, maxTokens: count }),
    messageOverheadTokens: count,
    vision: z.strictObject({ tokensPerImage: count, maxFramesPerSegment: count, frameIntervalMs: count }).optional(),
  })).default([]),
  maxRepairs: z.int().nonnegative().default(1),
  maxInputTokens: count.default(64_000),
  maxTokens: count.default(4_096),
  messageOverheadTokens: count.default(16),
  vision: z.strictObject({
    tokensPerImage: count.default(1_024),
    maxFramesPerSegment: count.default(8),
    frameIntervalMs: count.default(1_000),
  }).prefault({}),
})

export type ChainSpendConfig = z.infer<typeof routesSchema>
export type Routes = ChainSpendConfig['routes']

/** 兼容直接传显式路由数组或完整校验配置。 */
export function normalizeChainSpendConfig(input: Routes | ChainSpendConfig = []): ChainSpendConfig {
  return Array.isArray(input) ? routesSchema.parse({ routes: input }) : routesSchema.parse(input)
}

/** 创作工具直接运行会话模型，保留显式报价入口供已有 Host 调用方使用。 */
export function createSpendHandler(
  ctx: Context,
  routesOrConfig: Routes | ChainSpendConfig,
  services: Omit<ChainInputServices, 'readMedia' | 'promptPacks'>,
  compilerVersion: string,
  authorize: (request: ChainRequest, sessionId: SessionId) => CanvasId,
): ChainSpend {
  const spendConfig = normalizeChainSpendConfig(routesOrConfig)
  async function prepare(...[request, owner, toolCall, signal]: Parameters<ChainSpend['run']>) {
    const { session } = owner
    const canvasId = authorize(request, session.id)
    const current = () => session.requestHeader()?.config ?? owner.model.current()
    const selected = current()
    const explicit = spendConfig.routes.find(row => row.provider === selected?.provider && row.model === selected.model)

    let provider: string
    let model: string
    let info: LlmResolvedModelInfo
    let livePrice: () => ChainPrice | undefined
    let limits: ChainLimits
    let vision: { readonly tokensPerImage: number; readonly maxFramesPerSegment: number; readonly frameIntervalMs: number } | undefined
    let messageOverheadTokens: number

    if (explicit) {
      provider = explicit.provider
      model = explicit.model
      const llm = ctx.get('llm')
      if (!llm) {
        throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE', { model: formatChatModelKey(provider, model) })
      }
      info = await llm.resolveModelInfo(provider, model, signal)
      livePrice = () => explicit.price
      limits = explicit.limits
      vision = explicit.vision
      messageOverheadTokens = explicit.messageOverheadTokens
    } else {
      let resolved
      try {
        resolved = await resolveChatModelRuntime(
          ctx,
          selected,
          { maxInputTokens: spendConfig.maxInputTokens, maxOutputTokens: spendConfig.maxTokens },
          signal,
        )
      } catch (error) {
        if (signal.aborted) throw error
        if (error instanceof LlmModelPricingError) {
          throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE', {
            ...(error.modelKey ? { model: error.modelKey } : {}),
            priceMissing: error.code === 'HUA_LLM_PRICE_UNAVAILABLE',
            cause: error,
          })
        }
        throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE', { cause: error })
      }
      provider = resolved.provider
      model = resolved.model
      info = resolved.info
      limits = {
        maxRepairs: spendConfig.maxRepairs,
        maxInputTokens: resolved.limits.maxInputTokens,
        maxTokens: resolved.limits.maxOutputTokens,
      }
      vision = resolved.vision ? spendConfig.vision : undefined
      messageOverheadTokens = spendConfig.messageOverheadTokens
      livePrice = () => resolveLiveChatModelPrice(ctx, provider, model, limits.maxInputTokens)?.price
    }

    const modelKey = formatChatModelKey(provider, model)
    authorize(request, session.id)
    const connections = ctx.get('connections')
    const promptPacks = ctx.get('promptPacks')
    if (!connections || !promptPacks) {
      throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE', { model: modelKey })
    }
    const source = connections.sourceFor('llm')
    const pricing: ChainPricing = {
      price: item => item.provider === provider && item.id === model ? livePrice() : undefined,
      inputTokens(input) {
        const images = input.messages.reduce((sum, message) =>
          sum + message.content.filter(block => block.type === 'image').length, 0)
        if (images && !vision) throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE', { model: modelKey })
        return Buffer.byteLength(JSON.stringify(input)) + (input.messages.length + 1) * messageOverheadTokens
          + images * (vision?.tokensPerImage ?? 0)
      },
    }
    const readMedia: ChainInputServices['readMedia'] = (scope, media, modalities, stop) => {
      if (!vision) throw new ChainError('HUA_CHAIN_MODEL_UNAVAILABLE', { model: modelKey })
      const mediaStore = ctx.get('mediaStore')
      const mediaDerive = ctx.get('mediaDerive')
      const attachments = ctx.get('attachments')
      if (!mediaStore || !mediaDerive || !attachments) {
        throw new ChainError('HUA_CHAIN_MEDIA_UNAVAILABLE')
      }
      return createWatchMediaReader({
        config: vision, mediaStore, mediaDerive, attachments,
        authorizeMedia(_scope, id) {
          const canvases = scope.kind === 'canvas' ? [ctx.canvas.get(scope.id)] : ctx.canvas.list({ projectId: scope.id })
          return canvases.some(canvas => ctx.canvas.read(canvas.id).nodes.some(({ data }) =>
            (data.nodeType === 'local_upload' && data.media?.mediaObjectId === id)
            || (data.nodeType === 'video_generation' && data.mediaView.versions.some(v => v.mediaIds.includes(id)))))
        },
      })(scope, media, modalities, stop)
    }
    const initiator = { author: 'agent', sessionId: session.id, callId: toolCall.callId } as const
    const { context } = resolveContext(request, services)
    const basis = {
      contextHash: fingerprint(context),
      ...(request.scope.kind === 'project' && { canvasId }),
      ...(context.assetFingerprints && {
        extraction: { sourceHash: extractionSourceHash(context), fingerprints: context.assetFingerprints },
      }),
      ...(request.chain === 'shots_compile' && { canvasFingerprint: ctx.canvas.fingerprint(request.intent.canvasId) }),
    }
    const input = { request, initiator, basis }
    const binding = {
      ...pricing, session, owner, signal, limits, model: info,
      protocols: localChains.resolve(request.chain, request.locale).protocols,
      services: { ...services, promptPacks, readMedia },
    }
    const checkRoute = () => {
      const active = current()
      if (active?.provider !== provider || active.model !== model || connections.sourceFor('llm') !== source) {
        throw new ChainError('HUA_CHAIN_MODEL_UNAVAILABLE', { model: modelKey })
      }
    }
    function dispatch(modelInput: ChainModelBinding) {
      signal.throwIfAborted()
      authorize(request, session.id)
      if (basis.contextHash !== fingerprint(resolveContext(request, services).context)
        || (request.chain === 'shots_compile' && basis.canvasFingerprint !== ctx.canvas.fingerprint(request.intent.canvasId))) {
        throw new ChainError('HUA_CHAIN_STALE_INPUT')
      }
      return ctx.chainJobs.run(modelInput.quote.input, {
        sessionId: session.id, owner, toolCall, registry: localChains, compilerVersion,
        currency: modelInput.quote.price?.currency ?? 'unknown', model: modelInput,
      })
    }
    function modelBinding() {
      const llm = ctx.get('llm')
      const sessions = ctx.get('sessions')
      if (!llm || !sessions || !ctx.get('huaUsage')) throw new ChainError('HUA_CHAIN_MODEL_UNAVAILABLE', { model: modelKey })
      return { ctx: { llm, sessions }, session, source, recordUsage: (usage: ChainCallUsage) => { recordUsage(ctx, usage) } }
    }
    return { input, binding, dispatch, modelBinding, livePrice, checkRoute, pricing, modelKey, source }
  }
  return {
    async run(request, owner, toolCall, signal) {
      signal.throwIfAborted()
      authorize(request, owner.session.id)
      // 已写入的风格可能改变当前上下文，重放必须先按原调用找回回执。
      const prior = ctx.chainStore.findByKey(request.scope, request.idempotencyKey)
      if (prior) {
        if (prior.sessionId !== owner.session.id || prior.initiator.author !== 'agent'
          || prior.initiator.callId !== toolCall.callId || prior.playbookRunId || prior.basis?.draft
          || requestHash(prior) !== requestHash({ ...prior, request })) {
          throw new ChainError('HUA_CHAIN_KEY_CONFLICT')
        }
        return prior.run
      }
      const { input, binding, dispatch, modelBinding, livePrice, checkRoute, pricing } =
        await prepare(request, owner, toolCall, signal)
      const materials = await prepareConversation(input, binding)
      const price = structuredClone(livePrice())
      return dispatch({
        ...modelBinding(), conversation: true, quote: { ...materials, ...(price && { price }) },
        policy: { ...pricing, checkRoute },
      })
    },
    async prepareSpend(...args) {
      const { input, binding, dispatch, modelBinding, livePrice, checkRoute, pricing, modelKey, source } = await prepare(...args)
      if (!livePrice()) throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE', { model: modelKey, priceMissing: true })
      const quote = await prepareChainQuote(input, binding)
      return {
        digest: quote.digest, estimate: quote.estimate, model: modelKey, source,
        dispatch(approvedDigest) {
          if (approvedDigest !== quote.digest || !isDeepStrictEqual(livePrice(), quote.price)) {
            throw new ChainError('HUA_CHAIN_APPROVAL_REQUIRED')
          }
          return dispatch({
            ...modelBinding(), quote,
            policy: {
              ...pricing,
              approval() {
                checkRoute()
                return { digest: approvedDigest, ...quote.estimate }
              },
            },
          })
        },
      }
    },
  }
}
