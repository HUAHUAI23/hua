/**
 * Video input over OpenAI-compatible chat endpoints. The AI SDK's openai-compatible provider refuses
 * video file parts, so a video travels as a text part that carries its URL in provider options; the
 * provider spreads those options onto the wire part, and `rewriteVideoParts` (installed as the
 * provider's `transformRequestBody`) turns that part into the `video_url` part the endpoints read
 * (火山方舟, 百炼 compatible mode, most relays). Traces keep only the part's text, never the URL.
 */
import type { TextPart } from 'ai'

const VIDEO_URL_KEY = 'minaVideo'

/** What a model is asked to answer when no video reached it, so a silently dropped video is recognised. */
export const NO_VIDEO_MARKER = 'NO_VIDEO_RECEIVED'

/**
 * Fewest input tokens per second of video a model reports when it really read the video. Models
 * that read video spend hundreds per second (sampled frames); this floor sits far below that so a
 * real read is never mistaken for a dropped one, and far above zero so a dropped one shows.
 */
export const MIN_VIDEO_TOKENS_PER_SECOND = 40

/**
 * Whether a call with a video was answered without the video: the provider reported fewer input
 * tokens than the text alone (estimated, with room for the estimate's error) plus the floor for
 * the video's length. Unknown usage proves nothing.
 */
export const videoInputDropped = (input: { inputTokens?: number | undefined; textTokens: number; videoSeconds: number }): boolean =>
  input.inputTokens !== undefined && input.inputTokens > 0
  && input.inputTokens < input.textTokens * 1.2 + Math.max(1, input.videoSeconds) * MIN_VIDEO_TOKENS_PER_SECOND

/** A video part was accepted but never reached the model (see {@link videoInputDropped}). */
export class VideoInputDroppedError extends Error {
  constructor() {
    super('The upstream accepted the video but the model did not receive it.')
    this.name = 'VideoInputDroppedError'
  }
}

/** A video the model watches, by URL (`https:` or a `data:video/...;base64,` URL). */
export const videoPart = (url: string, label: string): TextPart => ({
  type: 'text',
  text: `[video: ${label}]`,
  providerOptions: { openaiCompatible: { [VIDEO_URL_KEY]: url } },
})

type WirePart = Record<string, unknown>

/** Whether a call's prompt carries a video the model is to watch (see {@link videoPart}). */
export const promptHasVideo = (prompt: ReadonlyArray<{ content: unknown }>): boolean => prompt.some(message => Array.isArray(message.content)
  && (message.content as Array<{ providerOptions?: { openaiCompatible?: Record<string, unknown> } }>).some(part => typeof part?.providerOptions?.openaiCompatible?.[VIDEO_URL_KEY] === 'string'))

/** Replaces every marked text part in a chat-completions body with a `video_url` part; other bodies pass through untouched. */
export const rewriteVideoParts = <Body extends Record<string, unknown>>(body: Body): Body => {
  const messages = body.messages
  if (!Array.isArray(messages)) return body
  let changed = false
  const next = messages.map((message: unknown) => {
    if (!message || typeof message !== 'object' || !Array.isArray((message as { content?: unknown }).content)) return message
    const content = ((message as { content: unknown[] }).content).map(part => {
      const url = part && typeof part === 'object' ? (part as WirePart)[VIDEO_URL_KEY] : undefined
      if (typeof url !== 'string') return part
      changed = true
      return { type: 'video_url', video_url: { url } }
    })
    return { ...(message as object), content }
  })
  return changed ? { ...body, messages: next } : body
}

/** The status and every wording an error carries, through wrappers (the classified chat error keeps the upstream's words in its debug message). */
const evidence = (error: unknown, depth = 0): { status?: number; text: string } => {
  if (!error || typeof error !== 'object' || depth > 4) return { text: '' }
  const record = error as { statusCode?: unknown; status?: unknown; responseBody?: unknown; message?: unknown; cause?: unknown; classification?: { debugMessage?: unknown } }
  const inner = evidence(record.cause, depth + 1)
  const status = typeof record.statusCode === 'number' ? record.statusCode : typeof record.status === 'number' ? record.status : inner.status
  const words = [record.responseBody, record.message, record.classification?.debugMessage].filter((value): value is string => typeof value === 'string')
  return { ...(status !== undefined ? { status } : {}), text: `${words.join(' ')} ${inner.text}`.toLowerCase() }
}

/**
 * Whether a provider error says the endpoint does not take video input, as opposed to a transient
 * failure or a video it could not fetch. Read from the status and the body's wording, since
 * endpoints answer this in their own words.
 */
export const isVideoInputRejection = (error: unknown): boolean => {
  const { status, text } = evidence(error)
  if (status !== undefined && status !== 400 && status !== 404 && status !== 415 && status !== 422) return false
  if (!text.includes('video')) return false
  return /(not support|unsupported|invalid|unknown|not allowed|not a valid|does not accept|cannot accept|only support|不支持|无效)/.test(text)
    && !/(download|fetch|timeout|timed out|too large|exceed|size|下载|超时|过大)/.test(text)
}

/** Whether a provider error says the video itself could not be fetched or was too large for the request. */
export const isVideoFetchFailure = (error: unknown): boolean => {
  const { status, text } = evidence(error)
  if (status === 413) return true
  return /(video|url|media)/.test(text) && /(download|fetch|timeout|timed out|too large|exceed|size|下载|超时|过大|访问)/.test(text)
}
