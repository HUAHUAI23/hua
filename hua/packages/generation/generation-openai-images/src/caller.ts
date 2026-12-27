/** OpenAI Images wire mapping. The Host supplies one request-scoped BYOK connection. */

import { GenerationError, RetryableSubmissionRejection, type ModelCaller, type ProviderCallContext, type ProviderStart } from '@hua/generation'
import type { HttpTransport } from '@hua/provider-callers'
import { z } from 'zod'
import { format, imageConfig, model, openAIImageSpec } from './model.ts'

const rejection = z.strictObject({
  error: z.strictObject({
    type: z.enum(['invalid_request_error', 'authentication_error', 'permission_error', 'rate_limit_error']),
    message: z.string().optional(),
    param: z.string().nullable().optional(),
    code: z.string().nullable().optional(),
  }),
})

function isSubmissionRejection(status: number, payload: unknown): boolean {
  const parsed = rejection.safeParse(payload)
  if (!parsed.success) return false
  const { type, code } = parsed.data.error
  if (type === 'rate_limit_error') return status === 429 && (code == null || code === 'rate_limit_exceeded')
  if (type === 'authentication_error') return status === 401 && (code == null || code === 'invalid_api_key')
  if (type === 'permission_error') return status === 403 && code == null
  if (status === 401) return code == null || code === 'invalid_api_key'
  return status === 400 && (code == null || code === 'invalid_parameter' || code === 'content_policy_violation')
}

const tokens = z.int().nonnegative()
const imageResponse = z.object({
  data: z.tuple([z.object({ b64_json: z.base64().startsWith('iVBORw0KGgo') })]),
  error: z.never().optional(),
  output_format: z.literal('png').optional(),
  usage: z.object({ input_tokens: tokens, output_tokens: tokens, total_tokens: tokens }).optional(),
})

interface RequestTarget {
  readonly mockImage?: string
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

async function submit(target: RequestTarget, body: string | FormData, signal?: AbortSignal): Promise<ProviderStart> {
  let response: Response
  try {
    response = await target.transport.request(target.url, {
      method: 'POST',
      redirect: 'error',
      ...(typeof body === 'string' && { headers: { 'content-type': 'application/json' } }),
      body,
      ...(signal === undefined ? {} : { signal }),
    })
  } catch (error) {
    checkCancellation(signal, error)
    if (error instanceof GenerationError && error.code === 'HUA_GEN_CONNECTION_MISSING') throw error
    throw new GenerationError('Image request failed', 'HUA_GEN_PROVIDER_RETRYABLE')
  }
  checkCancellation(signal)
  let json: unknown
  try {
    json = await response.json()
  } catch (error) {
    checkCancellation(signal, error)
    if (error instanceof SyntaxError) throw invalidResponse()
    throw new GenerationError('Image response interrupted', 'HUA_GEN_PROVIDER_RETRYABLE')
  }
  checkCancellation(signal)
  if (!response.ok) {
    const { status } = response
    const message = `Image provider returned HTTP ${status}`
    if (!isSubmissionRejection(status, json)) throw new GenerationError(message, 'HUA_GEN_PROVIDER_RETRYABLE')
    if (status === 429) throw new RetryableSubmissionRejection(message)
    throw new GenerationError(message, 'HUA_GEN_PROVIDER_FAILED', { submissionRejected: true })
  }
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
export function createCaller(resolve: (context: ProviderCallContext, edit: boolean) => RequestTarget): ModelCaller {
  return {
    format,
    key: openAIImageSpec.key,
    async start(task, context) {
      checkCancellation(context.signal)
      if (context.source !== 'byok') {
        throw new GenerationError('OpenAI Images requires BYOK', 'HUA_GEN_CONNECTION_MISSING')
      }
      if (task.mode !== 'sync' || task.model !== openAIImageSpec.key) {
        throw new GenerationError('Expected a synchronous image submission', 'HUA_GEN_UNSUPPORTED')
      }
      const config = imageConfig.safeParse(task.config)
      if (!config.success) throw new GenerationError('Invalid image parameters', 'HUA_GEN_INVALID_CONFIG')
      let target: RequestTarget
      try {
        target = resolve(context, task.media.length > 0)
      } catch (error) {
        checkCancellation(context.signal, error)
        throw new GenerationError('BYOK image connection unavailable', 'HUA_GEN_CONNECTION_MISSING')
      }
      checkCancellation(context.signal)
      const { inputIds = [], ...params } = config.data
      if (inputIds.length !== task.media.length || task.media.some((item, index) =>
        item.kind !== 'image' || item.mediaObjectId !== inputIds[index])) {
        throw new GenerationError('Invalid image inputs', 'HUA_GEN_INVALID_CONFIG')
      }
      const fields = { model: context.modelAliases?.[task.model] ?? model, ...params, n: 1, output_format: 'png' }
      if (!inputIds.length) return submit(target, JSON.stringify(fields), context.signal)
      const form = new FormData()
      for (const [key, value] of Object.entries(fields)) form.set(key, String(value))
      for (const [index, item] of task.media.entries()) {
        const url = await context.resolveMedia?.(item, context.signal) ?? target.mockImage
        checkCancellation(context.signal)
        const match = url && /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(url)
        if (!match || !match[2]) throw new GenerationError('Expected an inline PNG, JPEG or WebP image', 'HUA_GEN_INVALID_CONFIG')
        const blob = new Blob([Buffer.from(match[2], 'base64')], { type: `image/${match[1]}` })
        form.append('image[]', blob, `image-${index}.${match[1]}`)
      }
      return submit(target, form, context.signal)
    },
  }
}
