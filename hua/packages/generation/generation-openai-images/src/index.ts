/** Host registration and request-scoped keychain access for OpenAI Images. */

import type { Context } from '@deepseek-ai/cordis'
import { credentialRef } from '@deepseek-ai/dsh-credentials'
import type {} from '@hua/connections'
import type { ProviderCallContext } from '@hua/generation'
import { createCaller } from './caller.ts'
import { format, openAIImageSpec } from './model.ts'

export { openAIImageSpec }

/** Cordis plugin name. */
export const name = 'hua-generation-openai-images'
/** Offline replay needs only the generation registry. */
export const inject = ['generation']

async function byokTarget(ctx: Context, { connectionId, transport }: ProviderCallContext) {
  const connection = ctx.get('connections')?.selector.candidates({
    kind: 'image', source: 'byok', model: openAIImageSpec.key,
  }).find(record => record.id === connectionId && record.format === format)
  if (!connection?.secretRef) throw new Error('Missing BYOK connection')
  const url = new URL(connection.baseUrl)
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new Error('Invalid BYOK base URL')
  }
  const base = url.pathname.replace(/\/+$/, '')
  url.pathname = `${base || '/v1'}/images/generations`
  const credential = await ctx.get('credentials')?.resolve(credentialRef(connection.secretRef))
  if (credential?.source !== 'keychain' || !/^\S+$/.test(credential.value)) {
    throw new Error('Missing BYOK keychain credential')
  }
  return { url, key: credential.value, transport }
}

function mockTarget() {
  return Promise.resolve({
    url: new URL('https://mock.invalid/v1/images/generations'),
    key: 'mock',
    transport: {
      request() {
        return Promise.resolve(Response.json({ data: [{
          b64_json: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
        }] }))
      },
    },
  })
}

/**
 * Register the text-to-image model and caller until the plugin is unloaded.
 * @param ctx - Host context owning generation and the selected BYOK services.
 */
export function apply(ctx: Context): void {
  const caller = createCaller(process.env.HUA_MODEL_MODE === 'real' ? context => byokTarget(ctx, context) : mockTarget)
  ctx.effect(() => ctx.generation.models.register(openAIImageSpec), 'hua-generation-openai-images.model')
  ctx.effect(() => ctx.generation.registerCaller(format, caller.key, caller), 'hua-generation-openai-images.caller')
}
