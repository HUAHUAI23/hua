import type { ChatMessagePart } from '@mina/contracts/modules/chat'

/**
 * Maximum number of characters kept when deriving a thread title from its first
 * user message. Counted in Unicode code points so multi-byte glyphs (CJK,
 * emoji) are not split mid-character.
 */
export const DERIVED_THREAD_TITLE_MAX_CHARS = 20

/**
 * Derive a default thread title from the parts of the first user message.
 * Returns the leading characters of the first non-empty text part, or
 * `undefined` when the message carries no usable text (e.g. attachments only).
 */
export const deriveThreadTitle = (parts: readonly ChatMessagePart[]): string | undefined => {
  const text = parts.find((part): part is Extract<ChatMessagePart, { type: 'text' }> => part.type === 'text')?.text.trim()
  if (!text) {
    return undefined
  }
  const characters = Array.from(text)
  return characters.length > DERIVED_THREAD_TITLE_MAX_CHARS
    ? characters.slice(0, DERIVED_THREAD_TITLE_MAX_CHARS).join('')
    : text
}
