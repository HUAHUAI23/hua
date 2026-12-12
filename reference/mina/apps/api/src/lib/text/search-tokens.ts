/**
 * Stable multilingual lexical tokens. Words of alphabetic scripts stay whole;
 * Han, Hiragana and Katakana runs become single characters plus bigrams, so a
 * Chinese paragraph is not one giant word. Shared by every lexical index.
 */
const ideographic = /\p{Script=Han}|\p{Script=Hiragana}|\p{Script=Katakana}/u

/** Every token in reading order, repeats included (term frequencies need them). */
export function searchTokenList(text: string): string[] {
  const tokens: string[] = []
  for (const word of text.normalize('NFKC').toLowerCase().match(/[\p{L}\p{N}]+/gu) ?? []) {
    if (ideographic.test(word)) {
      const points = Array.from(word)
      for (let i = 0; i < points.length; i++) {
        tokens.push(points[i]!)
        if (i + 1 < points.length) tokens.push(points[i]! + points[i + 1]!)
      }
    } else tokens.push(word)
  }
  return tokens
}

/** The distinct tokens, sorted: a stable set for storage and matching. */
export function searchTokens(text: string): string[] {
  return [...new Set(searchTokenList(text))].sort()
}
