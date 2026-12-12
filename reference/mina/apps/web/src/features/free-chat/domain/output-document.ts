/** A bounded, readable document excerpt; Markdown syntax belongs in the reader, not its list. */
export const outputExcerpt = (text: string, max = 160): string => {
  const plain = text
    .replace(/```[^\n]*\n?/g, '')
    .replace(/!?\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/^\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+|\d+[.)]\s+)/gm, '')
    .replace(/(\*\*|__|~~)(.*?)\1/g, '$2')
    .replace(/([*`])([^\n]*?)\1/g, '$2')
    .replace(/\s+/g, ' ').trim()
  return plain.length > max ? `${plain.slice(0, max - 1)}…` : plain
}
