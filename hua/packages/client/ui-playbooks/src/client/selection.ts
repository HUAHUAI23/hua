/** 选区坐标沿用 mina DocumentPanel 的 UTF-16 半开区间。 */
import { freeMarkdownToPlate, plateToScriptMarkdown, scriptMarkdownToPlate } from '@hua/ui-documents/client'
import type { ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'

/** 同一作品会话，回复从已落盘的轮次恢复。 */
export interface SelectionConversation {
  send(prompt: string): Promise<void>
  readonly chat: {
    subscribe(listener: () => void): () => void
    getSnapshot(): ChatSnapshot | undefined
  }
}

/** 只消费此请求之后，与请求原文相符的已结束轮次。 */
export function selectionReply(chat: ChatSnapshot | undefined, prompt: string, after: number) {
  if (!chat) return
  for (const { turn } of chat.navigation.items()) {
    if (turn <= after) continue
    const users = chat.nodes.turnDataSource(turn, 'user').getSnapshot()
    if (!users.some(user => user.content.some(block => block.type === 'text' && block.text === prompt))) continue
    const tail = chat.nodes.turnDataSource(turn, 'turn-tail').getSnapshot()[0]
    if (!tail) return
    if (tail.closing?.status !== 'settled') return ''
    return tail.closing.blocks.map(block => block.kind === 'text' ? block.text : '').join('').trim()
  }
}

/** 编辑器内的原文范围。 */
export interface Passage {
  readonly start: number
  readonly end: number
}

/** 在独立的编辑器副本中标出选区两端，序列化时保留标记外的格式符号。
 * @param source - 当前完整稿件。
 * @param free - 普通文档使用自由格式。
 * @param start - 首个文字节点序号及节点内偏移。
 * @param end - 最后一个文字节点序号及节点内偏移。
 * @returns 两端在原文中的位置，无法无损定位时不允许替换。
 */
export function markdownRange(source: string, free: boolean, start: Point, end: Point): Passage | undefined {
  const value = free ? freeMarkdownToPlate(source) : scriptMarkdownToPlate(source)
  const leaves: { text: string }[] = []
  function walk(nodes: Parameters<typeof plateToScriptMarkdown>[0]) {
    for (const node of nodes) {
      if (!('children' in node)) {
        if (node.text) leaves.push(node)
      } else if (Array.isArray(node.children)) walk(node.children)
    }
  }
  walk(value)
  let marker = '\uE000'
  while (source.includes(marker)) marker += '\uE001'
  for (const point of [end, start]) {
    const leaf = leaves[point.index]
    if (!leaf || (leaf.text.replace(marker, '') !== point.text) || point.offset > point.text.length) return
    leaf.text = leaf.text.slice(0, point.offset) + marker + leaf.text.slice(point.offset)
  }
  const marked = plateToScriptMarkdown(value)
  const first = marked.indexOf(marker)
  const last = marked.lastIndexOf(marker) - marker.length
  if (first < 0 || last <= first || marked.replaceAll(marker, '') !== source) return
  return { start: first, end: last }
}

interface Point { index: number, text: string, offset: number }

/** @param root - 仅包含此稿件的编辑器容器。
 * @param source - 当前 Markdown。
 * @param free - 是否为自由格式文档。
 * @returns 正向和反向选择均使用 DOM Range 的有序端点。
 */
export function selectedPassage(root: HTMLElement, source: string, free: boolean) {
  const field = root.querySelector('textarea')
  if (field && field.value === source) return { start: field.selectionStart, end: field.selectionEnd, rect: field.getBoundingClientRect() }
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) return
  const spans = Array.from(root.querySelectorAll('[data-slate-string]'))
  function point(node: Node, offset: number) {
    const index = spans.findIndex(span => span.contains(node))
    const span = spans[index]
    if (!span) return
    const prefix = document.createRange()
    prefix.selectNodeContents(span)
    prefix.setEnd(node, offset)
    return { index, text: span.textContent, offset: prefix.toString().length }
  }
  const start = point(range.startContainer, range.startOffset)
  const end = point(range.endContainer, range.endOffset)
  const passage = start && end && markdownRange(source, free, start, end)
  if (passage) return { ...passage, rect: range.getBoundingClientRect() }
}
