/**
 * Bold that CommonMark leaves as literal asterisks next to CJK punctuation. A closing `**` after
 * a full-width colon and before a letter ("**画幅：**9:16") is not right-flanking, so the
 * parser keeps both runs as text. Mechanical repair after parsing: inside one text node, a
 * literal `**…**` pair becomes bold. Code is never touched; nothing crosses inline nodes.
 */
interface MarkdownNode { type: string; value?: string; children?: MarkdownNode[] }

const PAIR = /\*\*(?=\S)([^*\n]*?\S)\*\*/g
const VERBATIM = new Set(['code', 'inlineCode', 'html'])

const split = (value: string): MarkdownNode[] => {
  const parts: MarkdownNode[] = []
  let last = 0
  for (const match of value.matchAll(PAIR)) {
    const at = match.index ?? 0
    if (at > last) parts.push({ type: 'text', value: value.slice(last, at) })
    parts.push({ type: 'strong', children: [{ type: 'text', value: match[1]! }] })
    last = at + match[0].length
  }
  if (!parts.length) return [{ type: 'text', value }]
  if (last < value.length) parts.push({ type: 'text', value: value.slice(last) })
  return parts
}

const walk = (node: MarkdownNode): void => {
  if (!node.children || VERBATIM.has(node.type)) return
  node.children = node.children.flatMap(child => {
    if (child.type === 'text' && child.value?.includes('**')) return split(child.value)
    walk(child)
    return [child]
  })
}

export const remarkCjkEmphasis = () => (tree: MarkdownNode): void => walk(tree)
