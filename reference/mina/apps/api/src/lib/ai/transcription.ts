/**
 * Speech to text over an OpenAI-compatible endpoint (docs/design/agent-plaza/19 §B2), in either of
 * the two shapes relays speak:
 * - `transcriptions`: `POST /audio/transcriptions`, multipart, the Whisper-style API;
 * - `chat_audio`: `POST /chat/completions` with an `input_audio` part, as 百炼 compatible mode
 *   serves its ASR models.
 * Which one a route takes is learned (see `ModelCapabilityRegistry`); an unknown route is tried in
 * that order. Nothing here throws a provider body or key outward: failures carry a status and a
 * short reason only.
 */
/** The two request shapes a route may take audio in. */
export type AudioTransport = 'transcriptions' | 'chat_audio'

export interface TranscriptionTarget {
  baseUrl: string
  apiKey: string
  model: string
  fetch?: typeof fetch
}

export interface TranscriptSegment { start: number; end: number; text: string }

export interface Transcript {
  text: string
  /** Timed pieces when the endpoint gives them, in seconds from the start of the clip sent. */
  segments: TranscriptSegment[]
  transport: AudioTransport
}

export class TranscriptionError extends Error {
  constructor(message: string, readonly status?: number, readonly refused = false) {
    super(message)
    this.name = 'TranscriptionError'
  }
}

const trimSlash = (url: string) => url.replace(/\/+$/, '')

/** Whether an endpoint's answer says this shape or this model is not served at all (so the other shape is worth a try). */
const refusalStatus = (status: number) => status === 400 || status === 404 || status === 405 || status === 415 || status === 422 || status === 501

const readText = async (response: { text(): Promise<string> }): Promise<string> => {
  try { return (await response.text()).slice(0, 400) } catch { return '' }
}

const segmentsOf = (value: unknown): TranscriptSegment[] => Array.isArray(value)
  ? value.flatMap(item => {
    const record = item as { start?: unknown; end?: unknown; text?: unknown }
    return typeof record.start === 'number' && typeof record.end === 'number' && typeof record.text === 'string' && record.text.trim()
      ? [{ start: record.start, end: record.end, text: record.text.trim() }] : []
  })
  : []

const viaTranscriptions = async (target: TranscriptionTarget, audio: { bytes: Uint8Array; mime: string; name: string }, signal?: AbortSignal): Promise<Transcript> => {
  const send = async (format: 'verbose_json' | 'json') => {
    const form = new FormData()
    form.set('model', target.model)
    form.set('response_format', format)
    form.set('file', new Blob([audio.bytes], { type: audio.mime }), audio.name)
    return (target.fetch ?? fetch)(`${trimSlash(target.baseUrl)}/audio/transcriptions`, {
      method: 'POST', headers: { authorization: `Bearer ${target.apiKey}` }, body: form, ...(signal ? { signal } : {}),
    })
  }
  let response = await send('verbose_json')
  // Timed output is optional: an endpoint that only knows plain JSON is asked again for that.
  if (response.status === 400 && /response_format|verbose/i.test(await readText(response.clone()))) response = await send('json')
  if (!response.ok) throw new TranscriptionError(`transcriptions answered ${response.status}`, response.status, refusalStatus(response.status))
  const body = await response.json().catch(() => undefined) as { text?: unknown; segments?: unknown } | undefined
  if (!body || typeof body.text !== 'string') throw new TranscriptionError('transcriptions returned no text', response.status, true)
  return { text: body.text.trim(), segments: segmentsOf(body.segments), transport: 'transcriptions' }
}

const viaChatAudio = async (target: TranscriptionTarget, audio: { bytes: Uint8Array; mime: string; format: string }, signal?: AbortSignal): Promise<Transcript> => {
  const data = `data:${audio.mime};base64,${Buffer.from(audio.bytes).toString('base64')}`
  const response = await (target.fetch ?? fetch)(`${trimSlash(target.baseUrl)}/chat/completions`, {
    method: 'POST',
    headers: { authorization: `Bearer ${target.apiKey}`, 'content-type': 'application/json' },
    body: JSON.stringify({
      model: target.model, stream: false,
      messages: [{ role: 'user', content: [
        { type: 'input_audio', input_audio: { data, format: audio.format } },
        { type: 'text', text: 'Transcribe the speech in this audio verbatim, in its own language. Return only the words spoken; return nothing if there is no speech.' },
      ] }],
    }),
    ...(signal ? { signal } : {}),
  })
  if (!response.ok) throw new TranscriptionError(`chat audio answered ${response.status}`, response.status, refusalStatus(response.status))
  const body = await response.json().catch(() => undefined) as { choices?: Array<{ message?: { content?: unknown } }> } | undefined
  const content = body?.choices?.[0]?.message?.content
  const text = typeof content === 'string' ? content
    : Array.isArray(content) ? content.map(part => typeof (part as { text?: unknown }).text === 'string' ? (part as { text: string }).text : '').join('') : undefined
  if (text === undefined) throw new TranscriptionError('chat audio returned no text', response.status, true)
  return { text: text.trim(), segments: [], transport: 'chat_audio' }
}

/**
 * Transcribes one clip. With a learned transport only that one is used; without, each is tried in
 * turn while the endpoint answers "not this shape". Throws {@link TranscriptionError}; `refused`
 * is set when every shape was refused (the route does not take audio).
 */
export const transcribe = async (target: TranscriptionTarget, audio: { bytes: Uint8Array; mime: string; format: string; name: string },
  options: { transport?: AudioTransport | undefined; signal?: AbortSignal } = {}): Promise<Transcript> => {
  const order: AudioTransport[] = options.transport ? [options.transport] : ['transcriptions', 'chat_audio']
  let last: unknown
  for (const transport of order) {
    try {
      return transport === 'transcriptions' ? await viaTranscriptions(target, audio, options.signal) : await viaChatAudio(target, audio, options.signal)
    } catch (error) {
      if (options.signal?.aborted) throw error
      last = error
      // Only a refusal of the shape moves on to the next one; anything else (auth, 5xx, network) is this route's failure.
      if (!(error instanceof TranscriptionError && error.refused)) throw error
    }
  }
  throw last instanceof TranscriptionError ? last : new TranscriptionError('audio was refused', undefined, true)
}
