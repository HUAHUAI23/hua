export const CHAT_STREAM_PROTOCOL = 2 as const
export const CHAT_STREAM_TAIL_CHARS = 20_000
export const CHAT_STREAM_DELTA_CHARS = 8_192

/** Cursor offsets use UTF-16 code units, matching JS length; never begin on half an emoji. */
export function chatStreamTail(text: string, limit = CHAT_STREAM_TAIL_CHARS): string {
  let start = Math.max(0, text.length - limit)
  if (start > 0 && text.charCodeAt(start) >= 0xdc00 && text.charCodeAt(start) <= 0xdfff) start++
  return text.slice(start)
}
