/** Host registration and endpoint selection for OpenAI Images. */

import type { Context } from '@deepseek-ai/cordis'
import type { ProviderCallContext } from '@hua/generation'
import { createCaller } from './caller.ts'
import { format, model, openAIImageSpec } from './model.ts'

export { openAIImageSpec }

/** Cordis plugin name. */
export const name = 'hua-generation-openai-images'
/** Offline replay needs only the generation registry. */
export const inject = ['generation']

function byokTarget({ baseUrl, transport, customEndpoint, modelAliases }: ProviderCallContext, edit: boolean) {
  const custom = customEndpoint?.(edit ? 'imageEdit' : 'imageGeneration', modelAliases?.[openAIImageSpec.key] ?? model)
  if (custom) return { url: custom, transport }
  if (!baseUrl) throw new Error('Missing BYOK endpoint')
  const url = new URL(baseUrl)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid BYOK base URL')
  }
  const base = url.pathname.replace(/\/+$/, '')
  url.pathname = `${base || '/v1'}/images/${edit ? 'edits' : 'generations'}`
  return { url, transport }
}

const mockPng = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

function mockTarget() {
  return {
    mockImage: `data:image/png;base64,${mockPng}`,
    url: new URL('https://mock.invalid/v1/images/generations'),
    transport: {
      request() {
        return Promise.resolve(Response.json({ data: [{
          b64_json: mockPng,
        }] }))
      },
    },
  }
}

/**
 * Register the image generation and editing model and caller until the plugin is unloaded.
 * @param ctx - Host context owning the generation registry.
 */
export function apply(ctx: Context): void {
  const caller = createCaller(process.env.HUA_MODEL_MODE === 'real' ? byokTarget : mockTarget)
  ctx.effect(() => ctx.generation.models.register(openAIImageSpec), 'hua-generation-openai-images.model')
  ctx.effect(() => ctx.generation.registerCaller(format, caller.key, caller), 'hua-generation-openai-images.caller')
}
