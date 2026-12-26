/** OpenAI Images wire mapping. The Host supplies one request-scoped BYOK connection. */

import { GenerationError, RetryableSubmissionRejection, type ModelCaller, type ProviderCallContext, type ProviderStart } from '@hua/generation'
import type { HttpTransport } from '@hua/provider-callers'
import { z } from 'zod'
import { format, imageConfig, model, openAIImageSpec } from './model.ts'

const tokens = z.int().nonnegative()
const imageResponse = z.object({
  data: z.tuple([z.object({ b64_json: z.base64().startsWith('iVBORw0KGgo') })]),
  output_format: z.literal('png').optional(),
  usage: z.object({ input_tokens: tokens, output_tokens: tokens, total_tokens: tokens }).optional(),
})

interface RequestTarget {
  readonly url: URL
  readonly transport: HttpTransport
}

function checkCancellation(signal?: AbortSignal, error?: unknown): void {
  if (signal?.aborted !== true && !(error instanceof Error && error.name === 'AbortError')) return
  if (signal?.reason instanceof Error && signal.reason.name === 'TimeoutError') {
    throw new GenerationError('Image request timed out', 'HUA_GEN_PROVIDER_RETRYABLE')
  }
  throw new DOMException('Image request cancelled', 'AbortError')
}

function invalidResponse(): GenerationError {
  return new GenerationError('Invalid image generation response', 'HUA_GEN_PROVIDER_RETRYABLE')
}

async function submit(target: RequestTarget, body: string, signal?: AbortSignal): Promise<ProviderStart> {
  let response: Response
  try {
    response = await target.transport.request(target.url, {
      method: 'POST',
      redirect: 'error',
      headers: { 'content-type': 'application/json' },
      body,
      ...(signal === undefined ? {} : { signal }),
    })
  } catch (error) {
    checkCancellation(signal, error)
    if (error instanceof GenerationError && error.code === 'HUA_GEN_CONNECTION_MISSING') throw error
    throw new GenerationError('Image request failed', 'HUA_GEN_PROVIDER_RETRYABLE')
  }
  checkCancellation(signal)
  if (!response.ok) {
    const { status } = response
    await response.body?.cancel().catch(() => undefined)
    const message = `Image provider returned HTTP ${status}`
    if (status === 429) throw new RetryableSubmissionRejection(message)
    throw new GenerationError(message, status === 408 || status >= 500 ? 'HUA_GEN_PROVIDER_RETRYABLE' : 'HUA_GEN_PROVIDER_FAILED')
  }
  let json: unknown
  try {
    json = await response.json()
  } catch (error) {
    checkCancellation(signal, error)
    if (error instanceof SyntaxError) throw invalidResponse()
    throw new GenerationError('Image response interrupted', 'HUA_GEN_PROVIDER_RETRYABLE')
  }
  checkCancellation(signal)
  const result = imageResponse.safeParse(json)
  if (!result.success) throw invalidResponse()
  const { data: [image], usage } = result.data
  return {
    status: 'succeeded',
    outputs: [{ url: `data:image/png;base64,${image.b64_json}`, mimeType: 'image/png' }],
    ...(usage === undefined ? {} : { usage }),
  }
}

/**
 * @param resolve - Build the image endpoint using the authenticated route or offline fixture.
 * @returns The synchronous caller for the catalog model.
 */
export function createCaller(resolve: (context: ProviderCallContext) => RequestTarget): ModelCaller {
  return {
    format,
    key: openAIImageSpec.key,
    async start(task, context) {
      checkCancellation(context.signal)
      if (context.source !== 'byok') {
        throw new GenerationError('OpenAI Images requires BYOK', 'HUA_GEN_CONNECTION_MISSING')
      }
      if (task.mode !== 'sync' || task.media.length > 0 || task.model !== openAIImageSpec.key) {
        throw new GenerationError('Expected a text-to-image submission', 'HUA_GEN_UNSUPPORTED')
      }
      const config = imageConfig.safeParse(task.config)
      if (!config.success) throw new GenerationError('Invalid image parameters', 'HUA_GEN_INVALID_CONFIG')
      let target: RequestTarget
      try {
        target = resolve(context)
      } catch (error) {
        checkCancellation(context.signal, error)
        throw new GenerationError('BYOK image connection unavailable', 'HUA_GEN_CONNECTION_MISSING')
      }
      checkCancellation(context.signal)
      return submit(target, JSON.stringify({ model: context.modelAliases?.[task.model] ?? model, ...config.data, n: 1, output_format: 'png' }), context.signal)
    },
  }
}
