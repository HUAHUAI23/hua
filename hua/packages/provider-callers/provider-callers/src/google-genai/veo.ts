/** Google GenAI 的 Veo 长任务，每次查询只读取一次操作状态。 */

import { HarnessError } from '@deepseek-ai/dsh-error'
import type { ModelKey } from '@hua/contracts'
import { z } from 'zod'
import { assertNotCancelled, parseRetryAfterMs, ProviderCallerError, sanitizeProviderCode } from '../errors.ts'
import type { ModelCaller, ProviderCallContext, ProviderMediaResolver, ProviderOutput, ProviderPoll, ProviderStart, ProviderTask } from '../index.ts'
import { hasGoogleFailure, isGoogleRequestRejection } from './error.ts'

const parameters = z.object({
  prompt: z.string().trim().min(1),
  aspectRatio: z.string(),
  durationSeconds: z.number(),
  personGeneration: z.string(),
  resolution: z.string(),
})

const errorEnvelope = z.object({
  error: z.object({ code: z.number().optional(), status: z.string().optional() }),
})

const operation = z.object({
  name: z.string(),
  done: z.boolean().optional(),
  error: errorEnvelope.shape.error.optional(),
  response: z.unknown().optional(),
})

const result = z.object({
  generateVideoResponse: z.object({
    raiMediaFilteredCount: z.number().int().nonnegative().optional(),
    generatedSamples: z.array(z.object({
      video: z.object({ uri: z.string(), mimeType: z.string().regex(/^video\/[\w.+-]+$/i).optional() }),
    })).optional(),
  }),
})

function endpoint(context: ProviderCallContext, path: string): URL {
  const base = context.baseUrl ?? ''
  const url = URL.parse(base)
  if (!url || url.protocol !== 'https:' || url.username || url.password || /[?#]/.test(base)) {
    throw new ProviderCallerError('Invalid Veo connection endpoint', 'HUA_GEN_CONNECTION_MISSING')
  }
  const prefix = url.pathname.replace(/\/+$/, '')
  url.pathname = `${prefix.endsWith('/v1beta') ? prefix : prefix + '/v1beta'}/${path}`
  return url
}

async function request(context: ProviderCallContext, url: URL, body?: string) {
  const { signal } = context
  assertNotCancelled(signal)
  const headers = new Headers(context.headers)
  headers.set('accept', 'application/json')
  if (body !== undefined) headers.set('content-type', 'application/json')
  let response: Response
  try {
    response = await context.transport.request(url, {
      redirect: 'error', headers, ...(signal && { signal }),
      ...(body === undefined ? { method: 'GET' } : { method: 'POST', body }),
    })
  } catch (error) {
    assertNotCancelled(signal, error)
    if (error instanceof HarnessError && (error.code === 'HUA_GEN_CONNECTION_MISSING'
      || error.code === 'HUA_GEN_UNSUPPORTED' || error.code === 'HUA_GEN_INVALID_CONFIG')) {
      throw new ProviderCallerError('Veo connection rejected the request', error.code)
    }
    throw new ProviderCallerError('Veo request interrupted', 'HUA_GEN_PROVIDER_RETRYABLE')
  }
  assertNotCancelled(signal)
  const retryAfterMs = parseRetryAfterMs(response.headers)
  const delay = retryAfterMs === undefined ? {} : { retryAfterMs }
  let payload: unknown
  try {
    payload = await response.json()
  } catch (error) {
    assertNotCancelled(signal, error)
    if (body !== undefined || response.ok) throw new ProviderCallerError('Unreadable Veo response', 'HUA_GEN_PROVIDER_RETRYABLE')
  }
  assertNotCancelled(signal)
  const parsed = operation.safeParse(payload)
  if (response.ok && parsed.success) return { data: parsed.data, delay }
  if (body !== undefined && !isGoogleRequestRejection(response, payload)) {
    throw new ProviderCallerError('Unconfirmed Veo submission', 'HUA_GEN_PROVIDER_RETRYABLE')
  }
  const error = errorEnvelope.safeParse(payload).data?.error
  if (!response.ok || (error && hasGoogleFailure(error))) {
    const status = response.ok ? error?.code : response.status
    const retryable = status === 408 || status === 429 || (status !== undefined && status >= 500)
      || error?.status === 'RESOURCE_EXHAUSTED' || error?.status === 'UNAVAILABLE'
    const providerCode = sanitizeProviderCode(error?.status ?? error?.code)
    throw new ProviderCallerError(response.ok ? 'Veo rejected the request' : `Veo returned HTTP ${status}`,
      retryable ? 'HUA_GEN_PROVIDER_RETRYABLE' : 'HUA_GEN_PROVIDER_FAILED', {
        ...(body !== undefined && { submissionRejected: true }),
        statusCode: response.status, ...(providerCode && { providerCode }), ...(retryable && delay),
      })
  }
  throw new ProviderCallerError('Missing Veo operation', 'HUA_GEN_PROVIDER_RETRYABLE')
}

async function images(task: ProviderTask, resolve: ProviderMediaResolver | undefined, signal?: AbortSignal) {
  type Image = { inlineData: { mimeType: string; data: string } }
  let first: Image | undefined
  let lastFrame: Image | undefined
  const referenceImages: { image: Image; referenceType: 'asset' }[] = []
  for (const media of task.media) {
    if (!resolve || media.kind !== 'image') {
      throw new ProviderCallerError('Veo requires inline images', 'HUA_GEN_UNSUPPORTED')
    }
    let url: string
    try {
      url = await resolve(media, signal)
    } catch (error) {
      assertNotCancelled(signal, error)
      throw new ProviderCallerError('Veo image resolution failed', 'HUA_GEN_INVALID_CONFIG')
    }
    assertNotCancelled(signal)
    const match = /^data:(image\/[\w.+-]+);base64,([A-Za-z0-9+/]+={0,2})$/.exec(url)
    if (!match?.[1] || !match[2] || match[2].length % 4 !== 0) {
      throw new ProviderCallerError('Invalid Veo image data URL', 'HUA_GEN_INVALID_CONFIG')
    }
    const image = { inlineData: { mimeType: match[1], data: match[2] } }
    if (media.role === 'first_frame') first = image
    else if (media.role === 'last_frame') lastFrame = image
    else if (media.role === 'reference') referenceImages.push({ image, referenceType: 'asset' })
    else throw new ProviderCallerError('Unsupported Veo image role', 'HUA_GEN_UNSUPPORTED')
  }
  return { image: first, lastFrame, ...(referenceImages.length && { referenceImages }) }
}

function failed(providerTaskId: string, errorMessage: string): ProviderPoll {
  return { providerTaskId, status: 'failed', errorCode: 'HUA_GEN_PROVIDER_FAILED', errorMessage }
}

/**
 * Veo v1beta 的 models.operations 没有远端取消方法。仅配置了查询路径的中转会尝试 :cancel 并复查结果。
 * 输出只保存媒体 URI 和类型。受保护的 URI 需要下载端另行从绑定连接取得认证。
 */
export class GoogleVeoCaller implements ModelCaller {
  readonly format = 'google-genai'
  readonly supportsSubmissionTokenLookup = false
  readonly #model: string

  constructor(readonly key: ModelKey, private readonly resolveMedia?: ProviderMediaResolver) {
    const model = /^video\/google\/(veo-[\w.-]+)$/.exec(key)?.[1]
    if (!model) throw new ProviderCallerError('Expected a Google Veo model', 'HUA_GEN_UNSUPPORTED')
    this.#model = model
  }

  #check(task: ProviderTask, context: ProviderCallContext): void {
    assertNotCancelled(context.signal)
    if (task.model !== this.key || task.mode !== 'async') {
      throw new ProviderCallerError('Expected a matching asynchronous Veo task', 'HUA_GEN_UNSUPPORTED')
    }
  }

  /** A connection that renames models may have used another name when the task was submitted. */
  #validName(name: string, context: ProviderCallContext): boolean {
    const match = /^(?:models\/([\w.-]+)\/)?operations\/[\w-]+$/.exec(name)
    return !!match && (!match[1] || match[1] === this.#model || context.modelAliases !== undefined)
  }

  async start(task: ProviderTask, context: ProviderCallContext): Promise<ProviderStart> {
    this.#check(task, context)
    const model = context.modelAliases?.[this.key] ?? this.#model
    const url = context.customEndpoint?.('videoCreate', model) ?? endpoint(context, `models/${encodeURIComponent(model)}:predictLongRunning`)
    const parsed = parameters.safeParse(task.config.params)
    if (!parsed.success) throw new ProviderCallerError('Invalid Veo parameters', 'HUA_GEN_INVALID_CONFIG')
    const { prompt, durationSeconds, ...params } = parsed.data
    const media = await images(task, context.resolveMedia ?? this.resolveMedia, context.signal)
    const { data, delay } = await request(context, url, JSON.stringify({
      instances: [{ prompt, ...media }],
      parameters: { ...params, durationSeconds: String(durationSeconds) },
    }))
    if (!this.#validName(data.name, context)) {
      throw new ProviderCallerError('Invalid Veo submission receipt', 'HUA_GEN_PROVIDER_RETRYABLE')
    }
    return { status: 'running', providerTaskId: data.name, ...delay }
  }

  async cancelRelay(task: ProviderTask, context: ProviderCallContext): Promise<void> {
    this.#check(task, context)
    const { providerTaskId, signal } = context
    if (!providerTaskId || !this.#validName(providerTaskId, context)) {
      throw new ProviderCallerError('Invalid Veo operation name', 'HUA_GEN_INVALID_CONFIG')
    }
    const model = context.modelAliases?.[this.key] ?? this.#model
    const url = context.customEndpoint?.('videoCancel', model, providerTaskId)
    if (!url) throw new ProviderCallerError('Missing relay cancellation URL', 'HUA_GEN_UNSUPPORTED')
    const response = await context.transport.request(url, {
      method: 'POST', body: '{}', headers: { 'content-type': 'application/json' }, redirect: 'error', ...(signal && { signal }),
    })
    await response.body?.cancel()
    if (response.ok && (await this.poll(task, context)).status === 'cancelled') return
    throw new ProviderCallerError('Veo cancellation unconfirmed', 'HUA_GEN_PROVIDER_RETRYABLE')
  }

  async poll(task: ProviderTask, context: ProviderCallContext): Promise<ProviderPoll> {
    this.#check(task, context)
    const { providerTaskId } = context
    if (!providerTaskId || !this.#validName(providerTaskId, context)) {
      throw new ProviderCallerError('Invalid Veo operation name', 'HUA_GEN_INVALID_CONFIG')
    }
    const url = context.customEndpoint?.('videoQuery', context.modelAliases?.[this.key] ?? this.#model, providerTaskId)
    const { data, delay } = await request(context, url ?? endpoint(context, providerTaskId))
    // 只有原操作的明确失败回执才允许重新付费提交。解析失败只结束本地轮询。
    if (data.name !== providerTaskId) throw new ProviderCallerError('Mismatched Veo operation', 'HUA_GEN_PROVIDER_FAILED')
    if (data.error) {
      if (!data.done || data.response !== undefined || !hasGoogleFailure(data.error)) {
        throw new ProviderCallerError('Invalid Veo failure receipt', 'HUA_GEN_PROVIDER_FAILED')
      }
      const cancelled = data.error.code === 1 || data.error.status === 'CANCELLED'
      if (cancelled && context.customEndpoint) return { status: 'cancelled', providerTaskId }
      return failed(providerTaskId, cancelled ? 'Veo operation cancelled' : 'Veo operation failed')
    }
    if (!data.done) return { status: 'running', providerTaskId, ...delay }
    const videoResult = result.safeParse(data.response).data?.generateVideoResponse
    const samples = videoResult?.generatedSamples
    if (videoResult?.raiMediaFilteredCount) {
      if (samples?.length) throw new ProviderCallerError('Ambiguous Veo output', 'HUA_GEN_PROVIDER_FAILED')
      return failed(providerTaskId, 'Veo output filtered')
    }
    if (!samples?.length) throw new ProviderCallerError('Missing Veo video', 'HUA_GEN_PROVIDER_FAILED')
    const outputs: ProviderOutput[] = []
    for (const { video } of samples) {
      const url = URL.parse(video.uri)
      if (url?.protocol !== 'https:' || url.username || url.password || url.hash
        || Array.from(url.searchParams.keys()).some(key => /^(?:key|x-goog-api-key|access_token)$/i.test(key))) {
        throw new ProviderCallerError('Invalid Veo download URL', 'HUA_GEN_PROVIDER_FAILED')
      }
      outputs.push({ url: video.uri, mimeType: video.mimeType ?? 'video/mp4' })
    }
    return { status: 'succeeded', providerTaskId, outputs }
  }
}
