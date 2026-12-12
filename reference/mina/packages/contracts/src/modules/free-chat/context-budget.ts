/**
 * A cheap, deterministic token estimate shared by the API (context budgeting) and the web app
 * (composer hints). CJK characters count as one token each; other text as one per four
 * characters. Real usage from the provider replaces it on assistant replies.
 */
export const estimateTokens = (text: string): number => {
  let wide = 0
  let narrow = 0
  for (let index = 0; index < text.length; index += 1) {
    const code = text.charCodeAt(index)
    if ((code >= 0x2e80 && code <= 0x9fff) || (code >= 0xac00 && code <= 0xd7af)
      || (code >= 0xf900 && code <= 0xfaff) || (code >= 0xff00 && code <= 0xffef) || (code >= 0x3000 && code <= 0x303f)) wide += 1
    else narrow += 1
  }
  return wide + Math.ceil(narrow / 4)
}

/** Plain-text preview of a message body for outlines and lists. */
export const previewText = (text: string, max = 160): string => {
  const flat = text.replace(/\s+/g, ' ').trim()
  return flat.length > max ? `${flat.slice(0, max - 1)}…` : flat
}
