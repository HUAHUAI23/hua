/** 选区坐标沿用 mina DocumentPanel 的 UTF-16 半开区间。 */
import { freeMarkdownToPlate, plateToScriptMarkdown, scriptMarkdownToPlate } from '@hua/ui-documents/client'
import type { SessionInput } from '@deepseek-ai/dsh-client-ui-conversation/client'
import type { ChatSnapshot } from '@deepseek-ai/dsh-client-ui-chat/client'

/** 同一作品会话，回复从已落盘的轮次恢复。 */
export interface SelectionConversation {
  readonly sessionId?: string
  readonly registerMessageReference: SessionInput['registerMessageReference']
  /** 会话的提交限制独立于当前草稿是否为空。 */
  readonly submission: {
    subscribe(listener: () => void): () => void
    getSnapshot(): 'ready' | 'locked' | 'command'
  }
  readonly chat: {
    subscribe(listener: () => void): () => void
    getSnapshot(): ChatSnapshot | undefined
  }
}

/** 插话可能留在当前轮或延至下一轮。只匹配发送后新增的消息与已结束的回复。 */
export function selectionTurn(chat: ChatSnapshot | undefined, prompt: string, after: number, steeringOffset?: number) {
  if (!chat) return
  for (const { turn } of chat.navigation.items()) {
    if (turn < after || (turn === after && steeringOffset === undefined)) continue
    const users = turn === after
      ? chat.nodes.turnDataSource(turn, 'steering').getSnapshot().slice(steeringOffset)
      : [...chat.nodes.turnDataSource(turn, 'user').getSnapshot(), ...chat.nodes.turnDataSource(turn, 'steering').getSnapshot()]
    if (!users.some(user => user.content.some(block => block.type === 'text' && block.text === prompt))) continue
    return turn
  }
}

/** 已结束的轮次只取最后一条正文，未结束时继续等待。 */
export function selectionReply(chat: ChatSnapshot | undefined, prompt: string, after: number, steeringOffset?: number) {
  const turn = selectionTurn(chat, prompt, after, steeringOffset)
  if (!chat || turn === undefined) return
  const tail = chat.nodes.turnDataSource(turn, 'turn-tail').getSnapshot()[0]
  if (!tail) return
  if (tail.closing?.status !== 'settled') return ''
  return tail.closing.blocks.map(block => block.kind === 'text' ? block.text : '').join('').trim()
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

// 实体解码、转义和续行缩进会改变节点内部的偏移，整段仍可用解析器标出的两端。
function renderedPassage(root: HTMLElement, range: Range, source: string): Passage | undefined {
  const before = document.createRange()
  before.selectNodeContents(root)
  before.setEnd(range.startContainer, range.startOffset)
  const start = before.toString().length
  const end = start + range.toString().length
  const nodes = document.createTreeWalker(root, NodeFilter.SHOW_TEXT)
  let offset = 0
  let left, right
  for (let node = nodes.nextNode(); node && offset < end; node = nodes.nextNode()) {
    const text = node.textContent ?? ''
    const from = offset
    offset += text.length
    if (offset <= start) continue
    const span = node.parentElement
    if (!span?.hasAttribute('data-source-start') || !span.hasAttribute('data-source-end')) {
      if (text.trim()) return
      continue
    }
    const first = Number(span.dataset.sourceStart)
    const last = Number(span.dataset.sourceEnd)
    if (first < 0 || last > source.length || last <= first) return
    // 跨段只允许排版标记，不能连同隐藏的链接定义、目标地址或移位的脚注一起替换。
    if (right !== undefined && (first < right || /[^\s#>*_~+.-]/u.test(source.slice(right, first)))) return
    const skip = Math.max(0, start - from)
    const trim = Math.max(0, offset - end)
    if ((skip || trim) && source.slice(first, last) !== text) return
    left ??= first + skip
    right = last - trim
  }
  if (left !== undefined && right !== undefined && right > left) return { start: left, end: right }
}

/** @param root - 仅包含此稿件的编辑器容器。
 * @param source - 当前 Markdown。
 * @param free - 是否为自由格式文档。
 * @returns 正反向选择均按原文顺序定位，另取浏览器选中的可见文字供聊天框引用。
 */
export function selectedPassage(root: HTMLElement, source: string, free: boolean) {
  const field = root.querySelector('textarea')
  if (field && field.value === source) return { start: field.selectionStart, end: field.selectionEnd }
  const selection = window.getSelection()
  if (!selection?.rangeCount || selection.isCollapsed) return
  const range = selection.getRangeAt(0)
  if (!root.contains(range.commonAncestorContainer)) return
  const rendered = root.querySelector<HTMLElement>('[data-manuscript-markdown]')
  if (rendered && rendered.contains(range.commonAncestorContainer)) {
    const passage = rendered.hasAttribute('data-writing') ? undefined : renderedPassage(rendered, range, source)
    if (passage) return { ...passage, visibleText: selection.toString() }
    const quote = selection.toString()
    return { start: 0, end: quote.length, quote }
  }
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
  const visibleText = selection.toString()
  if (passage) return { ...passage, visibleText }
  if (spans.length) return { start: 0, end: visibleText.length, quote: visibleText }
}
