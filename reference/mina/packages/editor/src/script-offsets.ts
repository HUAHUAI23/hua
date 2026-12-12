import { fromScriptEditorValue } from './script-editor-ast'
import { parseScriptDocument } from './script-protocol'

import { fromPlateValue, plateToScriptMarkdown, type PlateElement, type PlateNode } from './script-value'

/** 选区与序列化源码采用同一坐标系；小节正文裁剪与服务端保持一致。 */

export interface ScriptSelectionPoint {
  offset: number
  path: readonly number[]
}

export interface ScriptSelectionRange {
  anchor: ScriptSelectionPoint
  focus: ScriptSelectionPoint
}

export interface ScriptSelectionContext {
  body: string
  end: number
  documentEnd: number
  documentStart: number
  sectionId?: string
  start: number
  text: string
}

const isElement = (node: PlateNode): node is PlateElement => 'type' in node
const withSentinel = (nodes: readonly PlateNode[], point: ScriptSelectionPoint, sentinel: string): PlateNode[] =>
  nodes.map((node, index) => {
    if (index !== point.path[0]) return node
    if (!isElement(node)) return { ...node, text: node.text.slice(0, point.offset) + sentinel + node.text.slice(point.offset) }
    return { ...node, children: withSentinel(node.children, { offset: point.offset, path: point.path.slice(1) }, sentinel) }
  })
const comparePoints = (a: ScriptSelectionPoint, b: ScriptSelectionPoint): number => {
  for (let index = 0; index < Math.max(a.path.length, b.path.length); index++) {
    const difference = (a.path[index] ?? -1) - (b.path[index] ?? -1)
    if (difference) return difference
  }
  return a.offset - b.offset
}
const measure = (nodes: readonly PlateNode[], anchor: string, focus: string) => {
  const marked = plateToScriptMarkdown(nodes)
  const start = marked.indexOf(anchor)
  if (start < 0) return undefined
  const withoutAnchor = marked.slice(0, start) + marked.slice(start + anchor.length)
  const end = withoutAnchor.indexOf(focus)
  if (end < 0) return undefined
  return { start, end, text: withoutAnchor.slice(0, end) + withoutAnchor.slice(end + focus.length) }
}

export const resolveScriptSelection = (
  value: readonly PlateNode[],
  selection: ScriptSelectionRange | undefined,
  source?: string,
  scope: 'protocol' | 'document' = 'protocol',
): ScriptSelectionContext | undefined => {
  if (!selection) return undefined
  const forward = comparePoints(selection.anchor, selection.focus) <= 0
  const start = forward ? selection.anchor : selection.focus
  const end = forward ? selection.focus : selection.anchor
  if (comparePoints(start, end) === 0) return undefined

  const original = plateToScriptMarkdown(value)
  if (source !== undefined && source !== original) return undefined
  let codepoint = 0xE000
  const unused = () => {
    while (original.includes(String.fromCodePoint(codepoint))) codepoint++
    return String.fromCodePoint(codepoint++)
  }
  const ANCHOR = unused()
  const FOCUS = unused()
  const marked = withSentinel(withSentinel(value, end, FOCUS), start, ANCHOR)
  const document = measure(marked, ANCHOR, FOCUS)
  if (!document || document.text !== original || document.start === document.end) return undefined

  const section = scope === 'document' ? undefined : parseScriptDocument(original).sections.find((item) => {
    const raw = original.slice(item.bodyStart, item.end)
    const bodyStart = item.bodyStart + raw.length - raw.trimStart().length
    return document.start >= bodyStart && document.end <= bodyStart + item.body.length
  })
  const raw = section ? original.slice(section.bodyStart, section.end) : ''
  const bodyStart = section ? section.bodyStart + raw.length - raw.trimStart().length : 0
  return {
    body: section?.body ?? original,
    end: document.end - bodyStart,
    documentEnd: document.end,
    documentStart: document.start,
    ...(section ? { sectionId: section.id } : {}),
    start: document.start - bodyStart,
    text: original.slice(document.start, document.end),
  }
}

/** 顶层节点在文档里的字符区间，用于把大纲上的偏移换算回一个可以滚动到的节点。 */
export const scriptNodeOffsets = (value: readonly PlateNode[]): { end: number; index: number; start: number }[] => {
  const offsets: { end: number; index: number; start: number }[] = []
  value.forEach((_, index) => {
    const previous = index === 0 ? '' : fromScriptEditorValue(fromPlateValue(value.slice(0, index)))
    const upto = fromScriptEditorValue(fromPlateValue(value.slice(0, index + 1)))
    offsets.push({ end: upto.length, index, start: previous.length })
  })
  return offsets
}
