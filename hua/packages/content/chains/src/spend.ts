/** 只接受 Host 配置的精确路由和单价。面板编译与本地工具不进入此模块。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import type { SessionId } from '@deepseek-ai/dsh-session'
import type {} from '@hua/connections'
import type {} from '@hua/media-store'
import { recordUsage } from '@hua/usage'
import { z } from 'zod'
import type { ChainSpend } from './host.ts'
import { ChainError } from './errors.ts'
import { extractionSourceHash, resolveContext, type ChainInputServices } from './input.ts'
import { localChains } from './local.ts'
import { createWatchMediaReader } from './production/watch/preflight.ts'
import { prepareChainQuote, type ChainPricing } from './quote.ts'
import type { ChainRequest } from './requests.ts'
import { fingerprint } from './stored-input.ts'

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
})

export type Routes = z.infer<typeof routesSchema>['routes']

/** 生成一次报价和对应的派发函数。只有 spend 审批通过后工具才调用派发函数。 */
export function createSpendHandler(
  ctx: Context, routes: Routes, services: Omit<ChainInputServices, 'readMedia' | 'promptPacks'>,
  compilerVersion: string, authorize: (request: ChainRequest, sessionId: SessionId) => void,
): ChainSpend['prepareSpend'] {
  return async (request, owner, toolCall, signal) => {
    const { session } = owner
    authorize(request, session.id)
    const current = () => session.requestHeader()?.config ?? owner.model.current()
    const selected = current()
    const route = routes.find(row => row.provider === selected?.provider && row.model === selected.model)
    if (!route) throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE')
    const { provider, model, vision, price, limits } = route
    const info = await ctx.llm.resolveModelInfo(provider, model, signal)
    authorize(request, session.id)
    const source = ctx.connections.sourceFor('llm')
    const pricing: ChainPricing = {
      price: item => item.provider === provider && item.id === model ? price : undefined,
      inputTokens(input) {
        const images = input.messages.reduce((sum, message) =>
          sum + message.content.filter(block => block.type === 'image').length, 0)
        if (images && !vision) throw new ChainError('HUA_CHAIN_ESTIMATE_UNAVAILABLE')
        return Buffer.byteLength(JSON.stringify(input)) + (input.messages.length + 1) * route.messageOverheadTokens
          + images * (vision?.tokensPerImage ?? 0)
      },
    }
    const readMedia: ChainInputServices['readMedia'] = (scope, media, modalities, stop) => {
      if (!vision) throw new ChainError('HUA_CHAIN_MODEL_UNAVAILABLE')
      return createWatchMediaReader({
        config: vision, mediaStore: ctx.mediaStore, mediaDerive: ctx.mediaDerive, attachments: ctx.attachments,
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
      ...(context.assetFingerprints && {
        extraction: { sourceHash: extractionSourceHash(context), fingerprints: context.assetFingerprints },
      }),
      ...(request.chain === 'shots_compile' && { canvasFingerprint: ctx.canvas.fingerprint(request.intent.canvasId) }),
    }
    const quote = await prepareChainQuote({ request, initiator, basis }, {
      ...pricing, session, owner, signal, limits, model: info,
      protocols: localChains.resolve(request.chain, request.locale).protocols,
      services: { ...services, promptPacks: ctx.promptPacks, readMedia },
    })
    return {
      digest: quote.digest, estimate: quote.estimate, model: provider + '/' + model, source,
      dispatch(approvedDigest) {
        authorize(request, session.id)
        if (approvedDigest !== quote.digest) throw new ChainError('HUA_CHAIN_APPROVAL_REQUIRED')
        if (basis.contextHash !== fingerprint(resolveContext(request, services).context)
          || (request.chain === 'shots_compile' && basis.canvasFingerprint !== ctx.canvas.fingerprint(request.intent.canvasId))) {
          throw new ChainError('HUA_CHAIN_STALE_INPUT')
        }
        return ctx.chainJobs.run(quote.input, {
          sessionId: session.id, owner, toolCall, registry: localChains, currency: price.currency, compilerVersion,
          model: {
            ctx, session, quote,
            recordUsage: usage => {
              recordUsage(ctx, { ...usage, source })
            },
            policy: {
              ...pricing,
              approval() {
                const active = current()
                if (active?.provider !== provider || active.model !== model || ctx.connections.sourceFor('llm') !== source) return
                return { digest: approvedDigest, ...quote.estimate }
              },
            },
          },
        })
      },
    }
  }
}
