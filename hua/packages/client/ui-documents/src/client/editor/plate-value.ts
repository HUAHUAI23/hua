/** Conversion between document editor AST and Plate `Value` nodes. */
import { KEYS, type Descendant, type TElement, type TText, type Value } from 'platejs'
import {
  fromScriptEditorValue,
  toFreeMarkdownValue,
  toScriptEditorValue,
  type ScriptEditorBlock,
  type ScriptEditorInline,
  type ScriptEditorList,
  type ScriptEditorNode,
  type ScriptRecordKind,
} from './ast.ts'

/** Plate element type for protocol section headings. */
export const SCRIPT_SECTION = 'script-section'
/** Plate element type for protocol record cards. */
export const SCRIPT_RECORD = 'script-record'
/** Plate element type for protocol metadata tables. */
export const SCRIPT_META = 'script-meta'
/** Plate element type for individual metadata entries. */
export const SCRIPT_META_ENTRY = 'script-meta-entry'
/** Plate element type for inline void protocol markers. */
export const SCRIPT_MARKER = 'script-marker'
/** Plate element type for fenced code blocks. */
export const SCRIPT_CODE = KEYS.codeBlock
/** Plate element type for code block lines. */
export const SCRIPT_CODE_LINE = KEYS.codeLine

const LIST_STYLE = KEYS.listType
const HEADING_TYPES = [KEYS.h1, KEYS.h2, KEYS.h3, KEYS.h4, KEYS.h5, KEYS.h6] as const

const readString = (value: unknown, fallback = ''): string => (typeof value === 'string' ? value : fallback)

const isElement = (node: Descendant): node is TElement => 'type' in node && typeof node.type === 'string'

const isRecordKind = (value: unknown): value is ScriptRecordKind =>
  value === 'seq' || value === 'ep' || value === 'char' || value === 'thread' || value === 'state'

const spacing = (node: { readonly tight?: unknown; readonly sourceBefore?: unknown; readonly sourceAfter?: unknown } | Readonly<Record<string, unknown>>) => ({
  ...(node.tight === true ? { tight: true as const } : {}),
  ...(typeof node.sourceBefore === 'string' ? { sourceBefore: node.sourceBefore } : {}),
  ...(typeof node.sourceAfter === 'string' ? { sourceAfter: node.sourceAfter } : {}),
})

const inlineToPlate = (nodes: readonly ScriptEditorInline[]): Descendant[] => {
  const children = nodes.map((node): Descendant => 'type' in node
    ? {
        children: [{ text: '' }],
        markerKey: node.key,
        markerValue: node.value,
        ...(node.sourceText ? { sourceText: node.sourceText } : {}),
        type: SCRIPT_MARKER,
      }
    : { ...node })
  const padded: Descendant[] = children.length === 0 ? [{ text: '' }] : children
  const last = padded.at(-1)
  return last && isElement(last) ? [...padded, { text: '' }] : padded
}

const inlineFromPlate = (nodes: readonly Descendant[]): ScriptEditorInline[] => {
  const inline = nodes.flatMap((node): ScriptEditorInline[] => {
    if (!isElement(node)) {
      const leaf: TText = node
      if (leaf.text === '') return []
      return [{
        text: leaf.text,
        ...(leaf.bold === true ? { bold: true as const } : {}),
        ...(leaf.italic === true ? { italic: true as const } : {}),
        ...(leaf.code === true ? { code: true as const } : {}),
      }]
    }
    if (node.type !== SCRIPT_MARKER) return inlineFromPlate(node.children)
    return [{
      children: [{ text: '' }],
      ...(typeof node.sourceText === 'string' ? { sourceText: node.sourceText } : {}),
      key: readString(node.markerKey),
      type: 'marker',
      value: readString(node.markerValue),
    }]
  })
  return inline.length > 0 ? inline : [{ text: '' }]
}

const listToPlate = (list: ScriptEditorList): TElement[] => list.children.map((item, index): TElement => ({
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

const blockToPlate = (block: ScriptEditorBlock): TElement[] => {
  if (block.type === 'list') return listToPlate(block)
  if (block.type === 'meta') {
    return [{
      children: block.entries.map(entry => ({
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
      children: block.children[0].text.split('\n').map(line => ({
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

/**
 * Convert document AST nodes into a Plate `Value`.
 * @param nodes - Parsed editor AST nodes.
 * @returns Non-empty Plate `Value` suitable for `usePlateEditor`.
 */
export function toPlateValue(nodes: readonly ScriptEditorNode[]): Value {
  const value = nodes.flatMap((node, index): TElement[] => {
    if (node.type === 'section') {
      const heading: TElement = {
        children: inlineToPlate(node.children),
        level: node.level,
        sectionId: node.id,
        ...spacing(node),
        type: SCRIPT_SECTION,
      }
      return [
        heading,
        ...(!nodes[index + 1] || nodes[index + 1]?.type === 'section'
          ? [{ type: KEYS.p, scriptEmptySection: true, children: [{ text: '' }] }]
          : []),
      ]
    }
    if (node.type === 'record') {
      return [{
        children: node.children.length
          ? node.children.flatMap(blockToPlate)
          : [{ type: KEYS.p, children: [{ text: '' }], sourceBefore: '' }],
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
  return value.length > 0 ? value : [{ children: [{ text: '' }], type: KEYS.p }]
}

const listItemOf = (node: TElement) => ({
  ...(typeof node.sourceBullet === 'string' ? { bullet: node.sourceBullet } : {}),
  ...(typeof node.sourceNumber === 'number' ? { number: node.sourceNumber } : {}),
  children: inlineFromPlate(node.children),
  indent: Math.max(0, Number(node.indent ?? 1) - 1),
  type: 'list-item' as const,
})

const blockFromPlate = (node: TElement): ScriptEditorBlock | undefined => {
  const tight = spacing(node)
  if (node.type === SCRIPT_META) {
    const entries = node.children.filter(isElement).map(entry => ({
      key: readString(entry.metaKey),
      value: entry.children.map(child => (isElement(child) ? '' : child.text)).join(''),
    })).filter(entry => entry.key)
    return entries.length > 0 ? { children: [{ text: '' }], entries, ...tight, type: 'meta' } : undefined
  }
  if (node.type === SCRIPT_CODE) {
    const text = node.children.filter(isElement)
      .map(line => line.children.map(child => (isElement(child) ? '' : child.text)).join(''))
      .join('\n')
    const lang = readString(node.lang)
    return {
      children: [{ text }],
      ...(lang ? { lang } : {}),
      ...tight,
      type: 'code',
    }
  }
  if (node.type === KEYS.blockquote) return { children: inlineFromPlate(node.children), ...tight, type: 'quote' }
  const headingLevel = HEADING_TYPES.findIndex(type => type === node.type)
  if (headingLevel >= 0) {
    return { children: inlineFromPlate(node.children), level: headingLevel + 1, ...tight, type: 'heading' }
  }
  return { children: inlineFromPlate(node.children), ...tight, type: 'paragraph' }
}

const blocksFromPlate = (nodes: readonly Descendant[]): ScriptEditorBlock[] => {
  const blocks: ScriptEditorBlock[] = []
  let index = 0
  const elements = nodes.filter(isElement)
  while (index < elements.length) {
    const node = elements[index]
    if (!node) break
    const style = node[LIST_STYLE]
    if (typeof style === 'string') {
      const ordered = style !== 'disc'
      const items = []
      while (index < elements.length) {
        const item = elements[index]
        if (!item) break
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

/**
 * Convert a Plate `Value` back into document editor AST nodes.
 * @param value - Plate editor children.
 * @returns Document editor AST nodes.
 */
export function fromPlateValue(value: readonly Descendant[]): ScriptEditorNode[] {
  const nodes: ScriptEditorNode[] = []
  const pending: Descendant[] = []
  const flush = () => {
    nodes.push(...blocksFromPlate(pending))
    pending.length = 0
  }
  for (const node of value) {
    if (!isElement(node)) continue
    if (
      node.type === KEYS.p
      && node.scriptEmptySection === true
      && node.children.every(child => !isElement(child) && child.text === '')
    ) continue
    const tight = spacing(node)
    if (node.type === SCRIPT_SECTION) {
      flush()
      nodes.push({
        children: inlineFromPlate(node.children),
        id: readString(node.sectionId),
        level: Number(node.level ?? 2),
        ...tight,
        type: 'section',
      })
      continue
    }
    if (node.type === SCRIPT_RECORD) {
      flush()
      const recordId = readString(node.recordId)
      nodes.push({
        children: blocksFromPlate(node.children),
        ...(typeof node.bodySeparator === 'string' ? { bodySeparator: node.bodySeparator } : {}),
        ...(recordId ? { id: recordId } : {}),
        kind: isRecordKind(node.kind) ? node.kind : 'seq',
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

/**
 * Deserialize protocol markdown (script / storyboard) into a Plate `Value`.
 * @param markdown - Document markdown string.
 * @returns Plate `Value`.
 */
export function scriptMarkdownToPlate(markdown: string): Value {
  return toPlateValue(toScriptEditorValue(markdown))
}

/**
 * Deserialize free-form text markdown into a Plate `Value` without rewriting unsupported syntax.
 * @param markdown - Document markdown string.
 * @returns Plate `Value`.
 */
export function freeMarkdownToPlate(markdown: string): Value {
  const value = toPlateValue(toFreeMarkdownValue(markdown))
  return plateToScriptMarkdown(value) === markdown ? value : [{ type: KEYS.p, children: [{ text: markdown }] }]
}

/**
 * Serialize a Plate `Value` back to document Markdown.
 * @param value - Plate editor children.
 * @returns Markdown string.
 */
export function plateToScriptMarkdown(value: readonly Descendant[]): string {
  return fromScriptEditorValue(fromPlateValue(value))
}
