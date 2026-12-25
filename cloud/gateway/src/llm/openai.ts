import { createParser } from 'eventsource-parser'
import { z } from 'zod'
import type { ChatRequest } from '../app.ts'
import type { Attempt } from '../channels/selection.ts'

/** `format` of channels serving OpenAI-compatible chat completions. Their `upstream` is the HTTPS API prefix. */
export const OPENAI_CHAT_FORMAT = 'openai-chat'

const MAX_FRAME_CHARS = 1024 * 1024
const MAX_ERROR_BYTES = 64 * 1024

export type ChatTransport = (url: URL, init: RequestInit) => Promise<Response>

const count = z.int().nonnegative()
/** Providers name cache hits differently, so their extra fields are kept for metering. */
const usage = z.looseObject({ prompt_tokens: count, completion_tokens: count })
/** Tolerates omitted and null fields, and no choices next to usage. Anything the public chunk does not define is dropped here. */
const chunk = z.object({
  error: z.null().optional(),
  id: z.string().nullish(),
  choices: z.array(z.object({
    index: count.default(0),
    finish_reason: z.string().nullish().transform(reason => reason || null),
    delta: z.object({
      role: z.literal('assistant').optional().catch(undefined),
      content: z.string().nullish(),
      tool_calls: z.array(z.record(z.string(), z.unknown())).nullish(),
    }).nullish().transform(delta => ({
      ...(delta?.role && { role: delta.role }),
      ...(typeof delta?.content === 'string' && { content: delta.content }),
      ...(delta?.tool_calls && { tool_calls: delta.tool_calls }),
    })),
  })).nullish(),
  usage: usage.nullish(),
}).refine(({ choices, usage }) => choices || usage).transform(({ choices, ...rest }) => ({ ...rest, choices: choices ?? [] }))
export type UpstreamChunk = z.infer<typeof chunk>
export type UpstreamUsage = z.infer<typeof usage>

/** Holds only what `classifyFailure` reads. Provider messages can quote the prompt and never get here. */
export class UpstreamError extends Error {
  override readonly name = 'UpstreamError'
  readonly code?: string
  readonly statusCode?: number
  readonly providerCode?: string
  readonly retryAfterMs?: number

  constructor(message: string, facts: Partial<Pick<UpstreamError, 'code' | 'statusCode' | 'providerCode' | 'retryAfterMs'>> = {}) {
    super(message)
    Object.assign(this, facts)
  }
}

function endpoint(upstream: string) {
  const url = URL.parse(upstream)
  if (!url || url.protocol !== 'https:' || url.username || url.password || url.search || url.hash) {
    throw new UpstreamError('Invalid channel endpoint', { code: 'HUA_GEN_CONNECTION_MISSING' })
  }
  url.pathname = url.pathname.replace(/\/+$/, '') + '/chat/completions'
  return url
}

function retryAfterMs(headers: Headers) {
  const raw = headers.get('Retry-After')?.trim()
  if (!raw) return undefined
  const ms = /^\d+$/.test(raw) ? Number(raw) * 1000 : Date.parse(raw) - Date.now()
  return Number.isFinite(ms) ? Math.max(0, ms) : undefined
}

/** Read until the end, the limit or the abort, which also ends a stalled read. */
async function* read(body: ReadableStream<Uint8Array>, signal: AbortSignal, limit = Infinity) {
  const reader = body.getReader()
  // The provider may already have closed the connection, which leaves nothing to cancel.
  const cancel = () => void reader.cancel().catch((closed: unknown) => { void closed })
  signal.addEventListener('abort', cancel, { once: true })
  const decoder = new TextDecoder()
  try {
    for (let bytes = 0; bytes < limit;) {
      signal.throwIfAborted()
      const { done, value } = await reader.read()
      signal.throwIfAborted()
      if (done) return
      bytes += value.byteLength
      yield decoder.decode(value, { stream: true })
    }
  } finally {
    signal.removeEventListener('abort', cancel)
    cancel()
  }
}

const failureBody = z.object({ error: z.object({ code: z.unknown(), type: z.unknown() }).partial() })

async function refusal(response: Response, signal: AbortSignal) {
  let text = ''
  try {
    if (response.body) for await (const part of read(response.body, signal, MAX_ERROR_BYTES)) text += part
  } catch (unread) {
    // The status already states the refusal. The body only refines it.
    void unread
  }
  let providerCode: string | undefined
  try {
    const { code, type } = failureBody.parse(JSON.parse(text)).error
    providerCode = [code, type].find((value): value is string => typeof value === 'string' && /^[\w.-]{1,80}$/.test(value))
  } catch {
    // Plain-text and HTML errors are classified by status alone.
  }
  const delay = retryAfterMs(response.headers)
  return new UpstreamError('The provider refused the request', {
    statusCode: response.status,
    ...(providerCode && { providerCode }),
    ...(delay !== undefined && { retryAfterMs: delay }),
  })
}

function parse(data: string): UpstreamChunk {
  try {
    return chunk.parse(JSON.parse(data))
  } catch {
    // The cause would quote provider output.
    throw new UpstreamError('The provider sent an invalid stream frame')
  }
}

async function* frames(body: ReadableStream<Uint8Array>, signal: AbortSignal, onActivity: () => void) {
  const events: string[] = []
  let oversized = false
  const parser = createParser({
    maxBufferSize: MAX_FRAME_CHARS,
    onEvent: ({ data }) => events.push(data),
    onError: ({ type }) => { oversized ||= type === 'max-buffer-size-exceeded' },
  })
  for await (const text of read(body, signal)) {
    onActivity()
    parser.feed(text)
    for (const data of events.splice(0)) {
      if (data.trim() === '[DONE]') return
      yield parse(data)
    }
    if (oversized) throw new UpstreamError('The provider sent an oversized stream frame')
  }
  // Some providers close without the blank line that ends the last frame, which can carry the usage.
  parser.feed('\n\n')
  for (const data of events) {
    if (data.trim() !== '[DONE]') yield parse(data)
  }
}

/**
 * Send one chat request to an OpenAI-compatible channel.
 * @param transport - Performs exactly one HTTP request, without retries.
 * @param attempt - Selected channel, credential and provider model name.
 * @param request - Validated client request.
 * @param signal - Ends the request and any pending read.
 * @param onActivity - Called for every received part, including keep-alive comments.
 * @returns Validated chunks in order, ending at `[DONE]` or the end of the body. Rejects when the provider did not open a stream.
 */
export async function openChat(transport: ChatTransport, attempt: Pick<Attempt, 'route' | 'key' | 'model' | 'submissionId'>,
  request: ChatRequest, signal: AbortSignal, onActivity: () => void): Promise<AsyncGenerator<UpstreamChunk, void>> {
  const response = await transport(endpoint(attempt.route.upstream), {
    method: 'POST',
    headers: {
      Authorization: 'Bearer ' + attempt.key.toString(),
      'Content-Type': 'application/json', Accept: 'text/event-stream', 'Idempotency-Key': attempt.submissionId,
    },
    // Metering needs the final usage whether or not the client asked for it.
    body: JSON.stringify({ ...request, model: attempt.model, stream_options: { include_usage: true } }),
    redirect: 'manual', signal,
  })
  if (!response.ok) throw await refusal(response, signal)
  // A wrong prefix often answers 200 with a web page.
  if (!response.body || !response.headers.get('Content-Type')?.toLowerCase().startsWith('text/event-stream')) {
    void response.body?.cancel().catch((closed: unknown) => { void closed })
    throw new UpstreamError('The provider did not open an event stream')
  }
  return frames(response.body, signal, onActivity)
}
