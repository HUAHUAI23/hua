/** Google GenAI 图片和视频的 Host 注册与 BYOK 来源检查。 */
import type { Context } from '@deepseek-ai/cordis'
import { GenerationError, type ModelCaller, type ProviderCallContext } from '@hua/generation'
import { GOOGLE_GENAI_MODEL_SPECS } from '@hua/model-catalog'
import { createGoogleGenaiImageCallers, GoogleVeoCaller } from '@hua/provider-callers'
import { mockContext } from './mock.ts'

export const name = 'hua-generation-google-genai'
export const inject = ['generation']

/** 在当前插件生命周期内注册图片和 Veo caller。 */
export function apply(ctx: Context): void {
  const real = process.env.HUA_MODEL_MODE === 'real'
  function route(context: ProviderCallContext): ProviderCallContext {
    context.signal?.throwIfAborted()
    if (context.source !== 'byok') {
      throw new GenerationError('Google GenAI requires BYOK', 'HUA_GEN_CONNECTION_MISSING')
    }
    return real ? context : mockContext(context)
  }

  const callers: readonly ModelCaller[] = [
    ...createGoogleGenaiImageCallers(),
    ...GOOGLE_GENAI_MODEL_SPECS.filter(spec => spec.kind === 'video').map(spec => new GoogleVeoCaller(spec.key)),
  ]
  for (const caller of callers) {
    const { format, key, poll, cancelRelay } = caller
    const adapter: ModelCaller = {
      format,
      key,
      async start(task, context) {
        return caller.start(task, route(context))
      },
      ...(real && cancelRelay && {
        async cancelRelay(task, context) {
          await cancelRelay.call(caller, task, route(context))
        },
      }),
      ...(poll && {
        async poll(task, context) {
          return poll.call(caller, task, route(context))
        },
      }),
    }
    ctx.effect(() => ctx.generation.registerCaller(format, key, adapter), `google-genai.${key}`)
  }
}
