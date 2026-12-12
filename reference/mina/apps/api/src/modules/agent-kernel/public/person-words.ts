/** Compares wording without the spacing and the quote marks around it. */
const plainWords = (text: string): string => text.replace(/[\s"'“”‘’「」『』]+/g, '')

/**
 * Whether `words` are found in what the person said, read without spacing and quote marks. It tells
 * the person's words from an agent's paraphrase; it never judges what either means.
 */
export const personSaid = (said: string, words: string): boolean => {
  const plain = plainWords(words)
  return plain.length > 0 && plainWords(said).includes(plain)
}
