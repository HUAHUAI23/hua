import { KEYS } from 'platejs'
import type {
  ScriptEditorBlock,
  ScriptEditorInline,
  ScriptEditorList,
  ScriptEditorNode,
} from './script-editor-ast'
import { fromScriptEditorValue, toScriptEditorValue, toFreeMarkdownValue } from './script-editor-ast'

/**
 * 编辑器 AST ↔ plate value。
 *
 * 协议节点（小节、记录、元数据、内联标记）在 plate 里是自定义 element，锚点和记录号
 * 是节点属性而不是正文字符——编剧因此看不到 `[sec_x]`、`#char 1`，plate 也没有机会
 * 把它们当 markdown 转义掉。自由稿件则通过 freeMarkdownToPlate 读取普通排版，
 * 不把作者的标记解释为协议节点；两种模式共用保留原文的序列化器。
 */

export const SCRIPT_SECTION = 'script-section'
export const SCRIPT_RECORD = 'script-record'
export const SCRIPT_META = 'script-meta'
export const SCRIPT_META_ENTRY = 'script-meta-entry'
export const SCRIPT_MARKER = 'script-marker'
export const SCRIPT_CODE = KEYS.codeBlock
export const SCRIPT_CODE_LINE = KEYS.codeLine

/** plate 用它给缩进列表编号；`KEYS.listType` 就是 `listStyleType`。 */
const LIST_STYLE = KEYS.listType
const HEADING_TYPES = [KEYS.h1, KEYS.h2, KEYS.h3, KEYS.h4, KEYS.h5, KEYS.h6] as const

export interface PlateText {
  bold?: true
  code?: true
  italic?: true
  text: string
}

export interface PlateElement {
  tight?: true
  sourceBefore?: string
  sourceAfter?: string
  [key: string]: unknown
  children: PlateNode[]
  type: string
}

export type PlateNode = PlateElement | PlateText

const isElement = (node: PlateNode): node is PlateElement => 'type' in node
const spacing = (node: { tight?: unknown; sourceBefore?: unknown; sourceAfter?: unknown }) => ({
  ...(node.tight === true ? { tight: true as const } : {}),
  ...(typeof node.sourceBefore === 'string' ? { sourceBefore: node.sourceBefore } : {}),
  ...(typeof node.sourceAfter === 'string' ? { sourceAfter: node.sourceAfter } : {}),
})

const inlineToPlate = (nodes: readonly ScriptEditorInline[]): PlateNode[] => {
  const children = nodes.map((node): PlateNode => 'type' in node
    ? { children: [{ text: '' }], markerKey: node.key, markerValue: node.value, ...(node.sourceText ? { sourceText: node.sourceText } : {}), type: SCRIPT_MARKER }
    : { ...node })
  // Slate 不接受空的 children，也不接受以 void 内联收尾的行。
  const padded = children.length === 0 ? [{ text: '' }] : children
  const last = padded.at(-1)
  return last && isElement(last) ? [...padded, { text: '' }] : padded
}

const inlineFromPlate = (nodes: readonly PlateNode[]): ScriptEditorInline[] => {
  const inline = nodes.flatMap((node): ScriptEditorInline[] => {
    if (!isElement(node)) return node.text === '' ? [] : [{ ...node }]
    if (node.type !== SCRIPT_MARKER) return inlineFromPlate(node.children)
    return [{
      children: [{ text: '' }],
      ...(typeof node.sourceText === 'string' ? { sourceText: node.sourceText } : {}),
      key: String(node.markerKey ?? ''),
      type: 'marker',
      value: String(node.markerValue ?? ''),
    }]
  })
  return inline.length > 0 ? inline : [{ text: '' }]
}

const listToPlate = (list: ScriptEditorList): PlateNode[] => list.children.map((item, index) => ({
  children: inlineToPlate(item.children),
  indent: item.indent + 1,
  [LIST_STYLE]: list.ordered ? 'decimal' : 'disc',
  ...(list.ordered && index === 0 ? { listStart: list.start ?? 1 } : {}),
  ...(item.bullet ? { sourceBullet: item.bullet } : {}),
  ...(item.number !== undefined ? { sourceNumber: item.number } : {}),
  ...(index === 0 ? spacing({ tight: list.tight, sourceBefore: list.sourceBefore }) : {}),
  ...(index === list.children.length - 1 && list.sourceAfter !== undefined ? { sourceAfter: list.sourceAfter } : {}),
  type: KEYS.p,
}))

const blockToPlate = (block: ScriptEditorBlock): PlateNode[] => {
  if (block.type === 'list') return listToPlate(block)
  if (block.type === 'meta') {
    return [{
      children: block.entries.map((entry) => ({
        children: [{ text: entry.value }],
        metaKey: entry.key,
        type: SCRIPT_META_ENTRY,
      })),
      ...spacing(block),
      type: SCRIPT_META,
    }]
  }
  if (block.type === 'code') {
    return [{
      children: (block.children[0]?.text ?? '').split('\n').map((line) => ({
        children: [{ text: line }],
        type: SCRIPT_CODE_LINE,
      })),
      ...(block.lang ? { lang: block.lang } : {}),
      ...spacing(block),
      type: SCRIPT_CODE,
    }]
  }
  if (block.type === 'heading') {
    return [{
      children: inlineToPlate(block.children),
      ...spacing(block),
      type: HEADING_TYPES[Math.min(Math.max(block.level, 1), 6) - 1] ?? KEYS.h1,
    }]
  }
  if (block.type === 'quote') {
    return [{ children: inlineToPlate(block.children), ...spacing(block), type: KEYS.blockquote }]
  }
  return [{ children: inlineToPlate(block.children), ...spacing(block), type: KEYS.p }]
}

export const toPlateValue = (nodes: readonly ScriptEditorNode[]): PlateElement[] => {
  const value = nodes.flatMap((node, index): PlateNode[] => {
    if (node.type === 'section') {
      const heading: PlateElement = {
        children: inlineToPlate(node.children),
        level: node.level,
        sectionId: node.id,
        ...spacing(node),
        type: SCRIPT_SECTION,
      }
      // A newly created document contains only section headings. Give each
      // empty body a caret target without changing its serialized source.
      return [heading, ...(!nodes[index + 1] || nodes[index + 1]?.type === 'section'
        ? [{ type: KEYS.p, scriptEmptySection: true, children: [{ text: '' }] }] : [])]
    }
    if (node.type === 'record') {
      return [{
        children: node.children.length ? node.children.flatMap(blockToPlate) : [{ type: KEYS.p, children: [{ text: '' }], sourceBefore: '' }],
        ...(node.bodySeparator !== undefined ? { bodySeparator: node.bodySeparator } : {}),
        kind: node.kind,
        no: node.no,
        ...(node.id ? { recordId: node.id } : {}),
        ...spacing(node),
        type: SCRIPT_RECORD,
      }]
    }
    return blockToPlate(node)
  })
  // 空文档也要有一个可以落光标的段落。
  return (value.length > 0 ? value : [{ children: [{ text: '' }], type: KEYS.p }]) as PlateElement[]
}

const listItemOf = (node: PlateElement) => ({
  ...(typeof node.sourceBullet === 'string' ? { bullet: node.sourceBullet } : {}),
  ...(typeof node.sourceNumber === 'number' ? { number: node.sourceNumber } : {}),
  children: inlineFromPlate(node.children),
  indent: Math.max(0, Number(node.indent ?? 1) - 1),
  type: 'list-item' as const,
})

const blockFromPlate = (node: PlateElement): ScriptEditorBlock | undefined => {
  const tight = spacing(node)
  if (node.type === SCRIPT_META) {
    const entries = node.children.filter(isElement).map((entry) => ({
      key: String(entry.metaKey ?? ''),
      value: entry.children.map((child) => isElement(child) ? '' : child.text).join(''),
    })).filter((entry) => entry.key)
    return entries.length > 0 ? { children: [{ text: '' }], entries, ...tight, type: 'meta' } : undefined
  }
  if (node.type === SCRIPT_CODE) {
    const text = node.children.filter(isElement)
      .map((line) => line.children.map((child) => isElement(child) ? '' : child.text).join(''))
      .join('\n')
    return {
      children: [{ text }],
      ...(node.lang ? { lang: String(node.lang) } : {}),
      ...tight,
      type: 'code',
    }
  }
  if (node.type === KEYS.blockquote) return { children: inlineFromPlate(node.children), ...tight, type: 'quote' }
  const headingLevel = HEADING_TYPES.indexOf(node.type as typeof HEADING_TYPES[number])
  if (headingLevel >= 0) {
    return { children: inlineFromPlate(node.children), level: headingLevel + 1, ...tight, type: 'heading' }
  }
  return { children: inlineFromPlate(node.children), ...tight, type: 'paragraph' }
}

/** 缩进列表在 plate 里是一串带 listStyleType 的段落，读回来时重新聚成一个列表节点。 */
const blocksFromPlate = (nodes: readonly PlateNode[]): ScriptEditorBlock[] => {
  const blocks: ScriptEditorBlock[] = []
  let index = 0
  const elements = nodes.filter(isElement)
  while (index < elements.length) {
    const node = elements[index]!
    const style = node[LIST_STYLE]
    if (typeof style === 'string') {
      const ordered = style !== 'disc'
      const items = []
      while (index < elements.length) {
        const item = elements[index]!
        if (items.length && item.sourceBefore !== undefined) break
        const itemStyle = item[LIST_STYLE]
        if (typeof itemStyle !== 'string' || (itemStyle !== 'disc') !== ordered) break
        items.push(listItemOf(item))
        index += 1
      }
      blocks.push({
        children: items,
        ordered,
        ...(ordered ? { start: Number(node.listStart ?? 1) } : {}),
        ...spacing({ ...node, sourceAfter: elements[index - 1]?.sourceAfter }),
        type: 'list',
      })
      continue
    }
    const block = blockFromPlate(node)
    if (block) blocks.push(block)
    index += 1
  }
  return blocks
}

export const fromPlateValue = (value: readonly PlateNode[]): ScriptEditorNode[] => {
  const nodes: ScriptEditorNode[] = []
  const pending: PlateNode[] = []
  const flush = () => {
    nodes.push(...blocksFromPlate(pending))
    pending.length = 0
  }
  for (const node of value) {
    if (!isElement(node)) continue
    if (node.type === KEYS.p && node.scriptEmptySection
      && node.children.every((child) => !isElement(child) && child.text === '')) continue
    const tight = spacing(node)
    if (node.type === SCRIPT_SECTION) {
      flush()
      nodes.push({
        children: inlineFromPlate(node.children),
        id: String(node.sectionId ?? ''),
        level: Number(node.level ?? 2),
        ...tight,
        type: 'section',
      })
      continue
    }
    if (node.type === SCRIPT_RECORD) {
      flush()
      nodes.push({
        children: blocksFromPlate(node.children),
        ...(typeof node.bodySeparator === 'string' ? { bodySeparator: node.bodySeparator } : {}),
        ...(node.recordId ? { id: String(node.recordId) } : {}),
        kind: (node.kind ?? 'seq') as 'char',
        no: Number(node.no ?? 0),
        ...tight,
        type: 'record',
      })
      continue
    }
    pending.push(node)
  }
  flush()
  return nodes
}

/** 文档进编辑器。 */
export const scriptMarkdownToPlate = (markdown: string): PlateElement[] =>
  toPlateValue(toScriptEditorValue(markdown))

/** 保留自由源码；展示模式切换不能自行重写稿件。 */
export const freeMarkdownToPlate = (markdown: string): PlateElement[] => {
  const value = toPlateValue(toFreeMarkdownValue(markdown))
  return plateToScriptMarkdown(value) === markdown ? value : [{ type: KEYS.p, children: [{ text: markdown }] }]
}

/** 编辑器回文档。 */
export const plateToScriptMarkdown = (value: readonly PlateNode[]): string =>
  fromScriptEditorValue(fromPlateValue(value))
