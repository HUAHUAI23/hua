/** Google GenAI synchronous Imagen and Gemini image callers. */

import { HarnessError } from '@deepseek-ai/dsh-error'
import { ModelKeySchema } from '@hua/contracts'
import { z } from 'zod'
import {
  PROVIDER_ERROR_CODES,
  ProviderCallerError,
  assertNotCancelled,
  parseRetryAfterMs,
  sanitizeProviderCode,
  sanitizeRequestId,
} from '../errors.ts'
import type { ModelCaller, ProviderCallContext, ProviderOutput, ProviderStart, ProviderTask } from '../index.ts'

/** Google GenAI API format for image-generation models. */
export const GOOGLE_GENAI_FORMAT = 'google-genai'

/** Official Google GenAI API base URL. */
export const GOOGLE_GENAI_OFFICIAL_BASE_URL = 'https://generativelanguage.googleapis.com/v1beta'

/** Built-in Imagen and Gemini image model keys. */
export const GOOGLE_GENAI_IMAGE_MODELS = [
  'image/google/imagen-4.0-generate-001',
  'image/google/gemini-3.1-flash-image-preview',
  'image/google/gemini-3-pro-image-preview',
] as const

type GoogleImageModel = typeof GOOGLE_GENAI_IMAGE_MODELS[number]
type JsonRecord = Record<string, unknown>

const MAX_REQUEST_BYTES = 16 * 1024 * 1024
const MAX_RESPONSE_BYTES = 16 * 1024 * 1024
const MAX_ERROR_BYTES = 64 * 1024
const MAX_GEMINI_INPUT_IMAGES = 14
// Only a complete request-level rejection can rule out a billed image.
const requestError = z.strictObject({
  error: z.strictObject({ code: z.number(), status: z.string(), message: z.string().optional() }),
})
const promptRejection = z.strictObject({
  promptFeedback: z.strictObject({ blockReason: z.enum(['SAFETY', 'BLOCKLIST', 'PROHIBITED_CONTENT', 'IMAGE_SAFETY']) }),
  candidates: z.tuple([]).optional(),
})
const FILTERED_REASONS = new Set([
  'SAFETY', 'IMAGE_SAFETY', 'PROHIBITED_CONTENT', 'IMAGE_PROHIBITED_CONTENT',
  'BLOCKLIST', 'SPII', 'RECITATION', 'IMAGE_RECITATION',
])
const encoder = new TextEncoder()
const decoder = new TextDecoder()

function isRecord(value: unknown): value is JsonRecord {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function providerFailure(
  message: string,
  code: 'HUA_GEN_PROVIDER_FAILED' | 'HUA_GEN_PROVIDER_RETRYABLE',
  options: ConstructorParameters<typeof ProviderCallerError>[2] = {},
): ProviderCallerError {
  return new ProviderCallerError(message, code, options)
}

function endpoint(baseUrl: string | undefined, model: string, operation: 'predict' | 'generateContent'): URL {
  let url: URL
  try {
    url = new URL(baseUrl ?? GOOGLE_GENAI_OFFICIAL_BASE_URL)
  } catch {
    throw new ProviderCallerError('Invalid Google GenAI endpoint', 'HUA_GEN_CONNECTION_MISSING')
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new ProviderCallerError('Invalid Google GenAI endpoint', 'HUA_GEN_CONNECTION_MISSING')
  }
  url.pathname = `${url.pathname.replace(/\/+$/, '')}/models/${encodeURIComponent(model)}:${operation}`
  return url
}

function mimeType(value: unknown): string | undefined {
  if (typeof value !== 'string' || !/^image\/[a-z0-9.+-]+$/i.test(value)) return undefined
  return value.toLowerCase()
}

function validBase64(value: unknown): value is string {
  if (typeof value !== 'string' || value.length === 0 || value.length % 4 !== 0) return false
  // atob ignores whitespace, but inline image data must be contiguous.
  if (/\s/.test(value)) return false
  try {
    atob(value)
    return true
  } catch {
    return false
  }
}

function output(data: unknown, type: unknown): ProviderOutput | undefined {
  const imageType = mimeType(type)
  if (!imageType || !validBase64(data)) return undefined
  return { url: `data:${imageType};base64,${data}`, mimeType: imageType }
}

function filteredReason(candidate: JsonRecord): string | undefined {
  const reason = candidate.finishReason
  return typeof reason === 'string' && FILTERED_REASONS.has(reason) ? reason : undefined
}

function readGeminiOutputs(payload: JsonRecord): ProviderOutput[] {
  const result: ProviderOutput[] = []
  if (!Array.isArray(payload.candidates)) return result
  for (const candidate of payload.candidates) {
    if (!isRecord(candidate) || filteredReason(candidate)) continue
    if (!isRecord(candidate.content) || !Array.isArray(candidate.content.parts)) continue
    for (const part of candidate.content.parts) {
      if (!isRecord(part) || part.thought === true || !isRecord(part.inlineData)) continue
      const image = output(part.inlineData.data, part.inlineData.mimeType)
      if (image) result.push(image)
    }
  }
  return result
}

function readImagenOutputs(payload: JsonRecord): ProviderOutput[] {
  const result: ProviderOutput[] = []
  if (!Array.isArray(payload.predictions)) return result
  for (const prediction of payload.predictions) {
    if (!isRecord(prediction) || 'raiFilteredReason' in prediction) continue
    const image = output(prediction.bytesBase64Encoded, prediction.mimeType)
    if (image) result.push(image)
  }
  return result
}

async function readText(response: Response, signal?: AbortSignal): Promise<string> {
  if (response.body === null) return ''
  const limit = response.ok ? MAX_RESPONSE_BYTES : MAX_ERROR_BYTES
  const reader = response.body.getReader()
  const chunks: Uint8Array[] = []
  let length = 0
  try {
    for (;;) {
      assertNotCancelled(signal)
      const part = await reader.read()
      assertNotCancelled(signal)
      if (part.done) break
      length += part.value.byteLength
      if (length > limit) {
        await reader.cancel().catch(() => undefined)
        if (!response.ok) return ''
        throw providerFailure('Google GenAI response exceeded maximum size', 'HUA_GEN_PROVIDER_RETRYABLE', {
          statusCode: response.status,
        })
      }
      chunks.push(part.value)
    }
  } catch (error) {
    assertNotCancelled(signal, error)
    if (error instanceof ProviderCallerError) throw error
    throw providerFailure('Google GenAI response interrupted', 'HUA_GEN_PROVIDER_RETRYABLE', {
      ...unconfirmedStatus(response),
    })
  } finally {
    reader.releaseLock()
  }
  const bytes = new Uint8Array(length)
  let offset = 0
  for (const chunk of chunks) {
    bytes.set(chunk, offset)
    offset += chunk.byteLength
  }
  return decoder.decode(bytes)
}

// Generation treats a forwarded HTTP 429 as a confirmed rate-limit rejection.
function unconfirmedStatus(response: Response): { statusCode?: number } {
  return response.status === 429 ? {} : { statusCode: response.status }
}

function isRequestRejection(response: Response, payload: unknown): boolean {
  const parsed = requestError.safeParse(payload)
  if (!parsed.success) return false
  const { code, status } = parsed.data.error
  if (!response.ok && response.status !== code) return false
  return (code === 400 && status === 'INVALID_ARGUMENT')
    || (code === 401 && status === 'UNAUTHENTICATED')
    || (code === 403 && status === 'PERMISSION_DENIED')
    || (code === 429 && status === 'RESOURCE_EXHAUSTED')
}

async function geminiImageParts(media: ProviderTask['media'], context: ProviderCallContext): Promise<JsonRecord[]> {
  if (media.length === 0) return []
  if (media.length > MAX_GEMINI_INPUT_IMAGES || media.some(item =>
    item.kind !== 'image' || (item.role !== undefined && item.role !== 'input'))) {
    throw new ProviderCallerError('Invalid Gemini input media', 'HUA_GEN_INVALID_CONFIG')
  }
  if (!context.resolveMedia) {
    throw new ProviderCallerError('Gemini input images require a media resolver', 'HUA_GEN_INVALID_CONFIG')
  }
  const parts: JsonRecord[] = []
  for (const item of media) {
    let url: string
    try {
      url = await context.resolveMedia(item, context.signal)
    } catch (error) {
      assertNotCancelled(context.signal, error)
      if (error instanceof ProviderCallerError) throw error
      throw new ProviderCallerError('Failed to resolve Gemini input image', 'HUA_GEN_INVALID_CONFIG')
    }
    assertNotCancelled(context.signal)
    const match = /^data:([^;,]+);base64,(.+)$/s.exec(url)
    const type = mimeType(match?.[1])
    const data = match?.[2]
    if (!type || !validBase64(data)) {
      throw new ProviderCallerError('Gemini requires a base64 image data URL', 'HUA_GEN_INVALID_CONFIG')
    }
    parts.push({ inlineData: { mimeType: type, data } })
  }
  return parts
}

async function requestBody(task: ProviderTask, model: GoogleImageModel, context: ProviderCallContext): Promise<JsonRecord> {
  const config = task.config
  const params = isRecord(config.params) ? config.params : config
  if (typeof params.prompt !== 'string' || !params.prompt.trim()) {
    throw new ProviderCallerError('Google GenAI prompt is invalid', 'HUA_GEN_INVALID_CONFIG')
  }
  const count = typeof params.count === 'number' && Number.isInteger(params.count) && params.count > 0
    ? params.count
    : 1
  if (model === GOOGLE_GENAI_IMAGE_MODELS[0]) {
    if (task.media.length > 0) {
      throw new ProviderCallerError('Imagen 4 does not accept input media', 'HUA_GEN_INVALID_CONFIG')
    }
    const parameters: JsonRecord = { sampleCount: count }
    if (typeof params.aspectRatio === 'string') parameters.aspectRatio = params.aspectRatio
    if (typeof params.imageSize === 'string') parameters.imageSize = params.imageSize
    if (typeof params.personGeneration === 'string') parameters.personGeneration = params.personGeneration
    return { instances: [{ prompt: params.prompt }], parameters }
  }

  const parts = [{ text: params.prompt }, ...await geminiImageParts(task.media, context)]
  const generationConfig: JsonRecord = {
    candidateCount: count,
    responseModalities: ['IMAGE'],
    imageConfig: {
      ...(typeof params.aspectRatio === 'string' ? { aspectRatio: params.aspectRatio } : {}),
      ...(typeof params.imageSize === 'string' ? { imageSize: params.imageSize } : {}),
    },
  }
  if (typeof params.thinkingLevel === 'string' || params.includeThoughts === true) {
    generationConfig.thinkingConfig = {
      ...(typeof params.thinkingLevel === 'string' ? { thinkingLevel: params.thinkingLevel } : {}),
      ...(params.includeThoughts === true ? { includeThoughts: true } : {}),
    }
  }
  const body: JsonRecord = { contents: [{ parts }], generationConfig }
  const searchTypes: JsonRecord = {}
  if (params.webSearch === true) searchTypes.webSearch = {}
  if (params.imageSearch === true) searchTypes.imageSearch = {}
  if (Object.keys(searchTypes).length > 0) body.tools = [{ google_search: { searchTypes } }]
  return body
}

async function submit(task: ProviderTask, context: ProviderCallContext, model: GoogleImageModel): Promise<ProviderStart> {
  assertNotCancelled(context.signal)
  if (task.mode !== 'sync' || task.model !== model) {
    throw new ProviderCallerError('Google GenAI caller received an unsupported task', 'HUA_GEN_UNSUPPORTED')
  }
  const body = await requestBody(task, model, context)
  assertNotCancelled(context.signal)
  const serialized = JSON.stringify(body)
  if (encoder.encode(serialized).byteLength > MAX_REQUEST_BYTES) {
    throw new ProviderCallerError('Google GenAI request exceeded maximum size', 'HUA_GEN_INVALID_CONFIG')
  }
  const imagen = model === GOOGLE_GENAI_IMAGE_MODELS[0]
  const url = endpoint(context.baseUrl, context.modelAliases?.[model] ?? model.split('/').at(-1) ?? '', imagen ? 'predict' : 'generateContent')
  const headers = new Headers(context.headers)
  headers.set('content-type', 'application/json')
  headers.set('accept', 'application/json')

  let response: Response
  try {
    response = await context.transport.request(url, {
      method: 'POST',
      redirect: 'error',
      headers,
      body: serialized,
      ...(context.signal === undefined ? {} : { signal: context.signal }),
    })
  } catch (error) {
    assertNotCancelled(context.signal, error)
    if (error instanceof ProviderCallerError) throw error
    if (error instanceof HarnessError) {
      const code = PROVIDER_ERROR_CODES.find(value => value === error.code)
      if (code) throw new ProviderCallerError('Google GenAI transport rejected the request', code)
    }
    throw providerFailure('Google GenAI request failed', 'HUA_GEN_PROVIDER_RETRYABLE')
  }
  assertNotCancelled(context.signal)
  const requestId = sanitizeRequestId(response.headers)
  const retryAfterMs = parseRetryAfterMs(response.headers)
  const raw = await readText(response, context.signal)
  let payload: unknown
  try {
    payload = raw ? JSON.parse(raw) : undefined
  } catch {
    payload = undefined
  }
  const record = isRecord(payload) ? payload : undefined
  const error = record && isRecord(record.error) ? record.error : undefined
  const feedback = isRecord(record?.promptFeedback) ? record.promptFeedback : undefined
  if (!response.ok || !record || 'error' in record || feedback?.blockReason !== undefined) {
    const prompt = promptRejection.safeParse(record)
    const rejected = (response.ok && prompt.success) || isRequestRejection(response, record)
    const providerCode = sanitizeProviderCode(feedback?.blockReason)
      ?? sanitizeProviderCode(error?.status) ?? sanitizeProviderCode(error?.code)
    const statusCode = response.status
    const code = rejected && error?.code !== 429 ? 'HUA_GEN_PROVIDER_FAILED' : 'HUA_GEN_PROVIDER_RETRYABLE'
    throw providerFailure(
      `Google GenAI returned HTTP ${statusCode}${providerCode === undefined ? '' : ` (${providerCode})`}`,
      code,
      {
        ...(rejected ? { statusCode } : unconfirmedStatus(response)),
        ...(providerCode === undefined ? {} : { providerCode }),
        ...(requestId === undefined ? {} : { requestId }),
        ...(code === 'HUA_GEN_PROVIDER_RETRYABLE' && retryAfterMs !== undefined ? { retryAfterMs } : {}),
      },
    )
  }
  const outputs = imagen ? readImagenOutputs(record) : readGeminiOutputs(record)
  if (outputs.length === 0) {
    const candidateReason = Array.isArray(record.candidates)
      ? record.candidates.filter(isRecord).map(filteredReason).find(reason => reason !== undefined)
      : undefined
    const safetyImage = Array.isArray(record.predictions)
      && record.predictions.some(prediction => isRecord(prediction)
        && typeof prediction.raiFilteredReason === 'string' && prediction.raiFilteredReason.trim().length > 0)
    const safetyCode = candidateReason ?? (safetyImage ? 'SAFETY' : undefined)
    throw providerFailure(
      'Google GenAI returned no valid image output',
      'HUA_GEN_PROVIDER_RETRYABLE',
      {
        statusCode: response.status,
        ...(safetyCode === undefined ? {} : { providerCode: safetyCode }),
        ...(requestId === undefined ? {} : { requestId }),
      },
    )
  }
  return { status: 'succeeded', outputs, usage: { images: outputs.length } }
}

/**
 * Imagen accepts text only. Gemini resolves task images through context.resolveMedia before HTTP.
 * @returns Synchronous image callers for the Google catalog.
 */
export function createGoogleGenaiImageCallers(): readonly ModelCaller[] {
  return GOOGLE_GENAI_IMAGE_MODELS.map(key => ({
    format: GOOGLE_GENAI_FORMAT,
    key: ModelKeySchema.parse(key),
    start: (task: ProviderTask, context: ProviderCallContext) => submit(task, context, key),
  }))
}
