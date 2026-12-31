/** Google GenAI 图片和视频的 Host 注册与 BYOK 来源检查。 */
import type {} from '@hua/connections'
import type { Context } from '@deepseek-ai/cordis'
import { GenerationError, type ModelCaller, type ProviderCallContext } from '@hua/generation'
import { googleImageSpecs } from './google/images.ts'
import { googleVideoSpecs } from './google/veo.ts'
import { GOOGLE_GENAI_FORMAT } from './google/shared.ts'
import { createGoogleGenaiImageCallers, GoogleVeoCaller } from '@hua/provider-callers'
import { mockContext } from './mock.ts'

export { GOOGLE_GENAI_FORMAT, type GoogleModelSpec } from './google/shared.ts'
export const GOOGLE_GENAI_MODEL_SPECS = [...googleImageSpecs, ...googleVideoSpecs] as const
const google = {
  format: GOOGLE_GENAI_FORMAT, formatName: 'Google GenAI', baseUrl: 'https://generativelanguage.googleapis.com/v1beta',
}

export const name = 'hua-generation-google-genai'
export const inject = ['generation', 'connections']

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
  const adapters = callers.map((caller): ModelCaller => {
    const { format, key, poll, cancelRelay } = caller
    return {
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
  })
  ctx.effect(() => ctx.connections.registerGenerationVendor({
    service: { tone: 'success' },
    apiVersion: 1, id: 'google', name: 'Google AI Studio', qualifyModelNames: false,
    keyUrl: 'https://aistudio.google.com/api-keys', keyHeader: 'x-goog-api-key',
    offers: {
      image: { ...google, families: 'Gemini Image · Imagen', endpoints: {
        defaults: { imageGeneration: '/models/{model}:generateContent' }, imageByPrefix: { 'imagen-': '/models/{model}:predict' },
      } },
      video: { ...google, families: 'Veo', endpoints: {
        suffix: '/v1beta', queryBefore: '/models/', cancelSuffix: ':cancel',
        defaults: { videoCreate: '/models/{model}:predictLongRunning', videoQuery: '/{id}' },
      } },
    },
    probe: { field: 'models', path: '/models', query: 'pageSize=1' },
    models: GOOGLE_GENAI_MODEL_SPECS.map(spec => ({ spec, callers: adapters.filter(caller => caller.key === spec.key) })),
  }), 'hua-generation-google-genai.vendor')
}
