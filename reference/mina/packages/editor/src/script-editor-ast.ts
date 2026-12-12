import type { ScriptRecordKind } from './script-protocol'

/** 协议文档的编辑 AST。源码分隔符与列表写法随节点保存，编辑不会顺便格式化整篇文档。 */

interface ScriptEditorSpacing {
  sourceBefore?: string
  sourceAfter?: string
}

const SECTION_LINE = /^(#{1,6})\s+(.+?)\s+\[(sec_[a-z0-9_]{3,24})\]\s*$/
const RECORD_LINE = /^#(seq|ep|char|thread|state)\s+(\d+)(?:\s+\[([^\]\n]{1,64})\])?\s*$/
const META_LINE = /^([A-Za-z][A-Za-z0-9_-]{0,60}):\s*(.*)$/
const HEADING_LINE = /^(#{1,6})\s+(.*)$/
const BULLET_LINE = /^(\s*)([-*+])\s+(.*)$/
const ORDERED_LINE = /^(\s*)(\d+)\.\s+(.*)$/
const QUOTE_LINE = /^>\s?(.*)$/
const FENCE_LINE = /^```(\S*)\s*$/
const MARKER_INLINE = /<!--\s*([a-z][a-z0-9_-]{1,40})\s*:\s*([^]*?)\s*-->/i

export interface ScriptEditorText {
  bold?: true
  code?: true
  italic?: true
  text: string
}

export interface ScriptEditorMarker {
  sourceText?: string
  children: [{ text: '' }]
  key: string
  type: 'marker'
  value: string
}

export type ScriptEditorInline = ScriptEditorMarker | ScriptEditorText

export interface ScriptEditorMetaEntry {
  key: string
  value: string
}

export interface ScriptEditorSection extends ScriptEditorSpacing {
  /** 原文里这一块前面没有空行；编辑器新建的块不带它，落盘就是规范的空行分隔。 */
  tight?: true
  children: ScriptEditorInline[]
  id: string
  level: number
  type: 'section'
}

export interface ScriptEditorRecord extends ScriptEditorSpacing {
  bodySeparator?: string
  /** 原文里这一块前面没有空行；编辑器新建的块不带它，落盘就是规范的空行分隔。 */
  tight?: true
  children: ScriptEditorBlock[]
  id?: string
  kind: ScriptRecordKind
  no: number
  type: 'record'
}

export interface ScriptEditorMeta extends ScriptEditorSpacing {
  /** 原文里这一块前面没有空行；编辑器新建的块不带它，落盘就是规范的空行分隔。 */
  tight?: true
  children: [{ text: '' }]
  entries: ScriptEditorMetaEntry[]
  type: 'meta'
}

export interface ScriptEditorParagraph extends ScriptEditorSpacing {
  /** 原文里这一块前面没有空行；编辑器新建的块不带它，落盘就是规范的空行分隔。 */
  tight?: true
  children: ScriptEditorInline[]
  type: 'paragraph'
}

export interface ScriptEditorHeading extends ScriptEditorSpacing {
  /** 原文里这一块前面没有空行；编辑器新建的块不带它，落盘就是规范的空行分隔。 */
  tight?: true
  children: ScriptEditorInline[]
  level: number
  type: 'heading'
}

export interface ScriptEditorQuote extends ScriptEditorSpacing {
  /** 原文里这一块前面没有空行；编辑器新建的块不带它，落盘就是规范的空行分隔。 */
  tight?: true
  children: ScriptEditorInline[]
  type: 'quote'
}

export interface ScriptEditorCode extends ScriptEditorSpacing {
  /** 原文里这一块前面没有空行；编辑器新建的块不带它，落盘就是规范的空行分隔。 */
  tight?: true
  children: [{ text: string }]
  lang?: string
  type: 'code'
}

export interface ScriptEditorListItem {
  bullet?: string
  /** The author's own number on an ordered item, kept as written: "3." stays "3.". */
  number?: number
  children: ScriptEditorInline[]
  indent: number
  type: 'list-item'
}

export interface ScriptEditorList extends ScriptEditorSpacing {
  start?: number
  /** 原文里这一块前面没有空行；编辑器新建的块不带它，落盘就是规范的空行分隔。 */
  tight?: true
  children: ScriptEditorListItem[]
  ordered: boolean
  type: 'list'
}

export type ScriptEditorBlock =
  | ScriptEditorCode
  | ScriptEditorHeading
  | ScriptEditorList
  | ScriptEditorMeta
  | ScriptEditorParagraph
  | ScriptEditorQuote

export type ScriptEditorNode = ScriptEditorBlock | ScriptEditorRecord | ScriptEditorSection

const isBlankLine = (line: string): boolean => line.trim() === ''

/** 协议行只在行首成立，正文里的 `#` 或 `[` 不受影响。 */
export const isSectionLine = (line: string): boolean => SECTION_LINE.test(line)
export const isRecordLine = (line: string): boolean => RECORD_LINE.test(line)

/**
 * 只有能原样写回的 `key: value` 才算元数据。写不回去的（缩进、多余空格）留作正文，
 * 往返因此逐字节可逆，而不是靠"大概能对上"。
 *
 * 位置同样重要：只有紧跟在小节标题或记录行后面的那一段才是元数据，这和
 * `parseMetaAndBody` 的用法一致。剧本对白 `林夏: 切了。` 和元数据长得一模一样，
 * 把正文中间的冒号行也当元数据，台词就会被搬进字段区。
 */
const metaEntry = (line: string): ScriptEditorMetaEntry | undefined => {
  const match = line.match(META_LINE)
  if (!match?.[1]) return undefined
  const entry = { key: match[1], value: match[2]?.trim() ?? '' }
  return `${entry.key}: ${entry.value}` === line ? entry : undefined
}

const inlineFromText = (text: string): ScriptEditorInline[] => {
  const nodes: ScriptEditorInline[] = []
  let rest = text
  while (rest) {
    const marker = rest.match(MARKER_INLINE)
    if (!marker || marker.index === undefined) break
    if (marker.index > 0) nodes.push(...marksFromText(rest.slice(0, marker.index)))
    nodes.push({
      children: [{ text: '' }],
      sourceText: marker[0],
      key: (marker[1] ?? '').toLowerCase(),
      type: 'marker',
      value: marker[2] ?? '',
    })
    rest = rest.slice(marker.index + marker[0].length)
  }
  if (rest) nodes.push(...marksFromText(rest))
  return nodes.length > 0 ? nodes : [{ text: '' }]
}

/** `**粗体**`、`*斜体*`、`` `代码` ``：成对才算标记，落单的星号仍是正文。 */
const marksFromText = (text: string, inherited: Omit<ScriptEditorText, 'text'> = {}): ScriptEditorText[] => {
  const delimiters = [
    { key: 'bold' as const, token: '**' },
    { key: 'italic' as const, token: '*' },
    { key: 'code' as const, token: '`' },
  ]
  for (const { key, token } of delimiters) {
    if (inherited[key]) continue
    const open = text.indexOf(token)
    if (open === -1) continue
    const close = text.indexOf(token, open + token.length)
    if (close === -1 || close === open + token.length) continue
    const inner = text.slice(open + token.length, close)
    const nested = key === 'code'
      ? [{ ...inherited, code: true as const, text: inner }]
      : marksFromText(inner, { ...inherited, [key]: true })
    return [
      ...(open > 0 ? marksFromText(text.slice(0, open), inherited) : []),
      ...nested,
      ...marksFromText(text.slice(close + token.length), inherited),
    ]
  }
  return text ? [{ ...inherited, text }] : []
}

const blocksFromLines = (source: string, allowLeadingMeta: boolean, free = false): { blocks: ScriptEditorBlock[]; end: number } => {
  const inline = free ? marksFromText : inlineFromText
  const lines = source.split('\n')
  const offsets: number[] = []
  let cursor = 0
  for (const line of lines) { offsets.push(cursor); cursor += line.length + 1 }

  const blocks: ScriptEditorBlock[] = []
  let index = 0
  let end = 0
  let blockStart = 0
  const push = (block: ScriptEditorBlock) => {
    const sourceBefore = source.slice(end, offsets[blockStart])
    const last = Math.min(index - 1, lines.length - 1)
    end = (offsets[last] ?? 0) + (lines[last]?.length ?? 0)
    // 自由稿件只呈现能逐字回写的格式；不支持的写法保留为可编辑原文。
    const original = source.slice(offsets[blockStart], end)
    if (free && linesFromBlock(block) !== original) block = { type: 'paragraph', children: [{ text: original }] }
    blocks.push({ ...block, sourceBefore, ...(sourceBefore.includes('\n\n') ? {} : { tight: true as const }) })
  }
  while (index < lines.length) {
    blockStart = index
    const line = lines[index] ?? ''
    if (isBlankLine(line)) {
      index += 1
      continue
    }

    const fence = line.match(FENCE_LINE)
    if (fence) {
      const body: string[] = []
      index += 1
      while (index < lines.length && !FENCE_LINE.test(lines[index] ?? '')) {
        body.push(lines[index] ?? '')
        index += 1
      }
      index += 1
      push({
        children: [{ text: body.join('\n') }],
        ...(fence[1] ? { lang: fence[1] } : {}),
        type: 'code',
      })
      continue
    }

    const entry = allowLeadingMeta && blocks.length === 0 ? metaEntry(line) : undefined
    if (entry) {
      const entries: ScriptEditorMetaEntry[] = []
      while (index < lines.length) {
        const next = metaEntry(lines[index] ?? '')
        if (!next) break
        entries.push(next)
        index += 1
      }
      push({ children: [{ text: '' }], entries, type: 'meta' })
      continue
    }

    if (BULLET_LINE.test(line) || ORDERED_LINE.test(line)) {
      const ordered = ORDERED_LINE.test(line)
      const items: ScriptEditorListItem[] = []
      const start = ordered ? Number(ORDERED_LINE.exec(line)?.[2] ?? 1) : undefined
      while (index < lines.length) {
        const match = (ordered ? ORDERED_LINE : BULLET_LINE).exec(lines[index] ?? '')
        if (!match) break
        items.push({
          ...(!ordered ? { bullet: match[2] ?? '-' } : { number: Number(match[2]) }),
          children: inline(match[3] ?? ''),
          indent: Math.floor((match[1]?.length ?? 0) / 2),
          type: 'list-item',
        })
        index += 1
      }
      push({ children: items, ordered, ...(start !== undefined ? { start } : {}), type: 'list' })
      continue
    }

    if (QUOTE_LINE.test(line)) {
      const body: string[] = []
      while (index < lines.length && QUOTE_LINE.test(lines[index] ?? '')) {
        body.push(QUOTE_LINE.exec(lines[index] ?? '')?.[1] ?? '')
        index += 1
      }
      push({ children: inline(body.join('\n')), type: 'quote' })
      continue
    }

    const heading = line.match(HEADING_LINE)
    if (heading) {
      index += 1
      push({
        children: inline(heading[2] ?? ''),
        level: heading[1]?.length ?? 1,
        type: 'heading',
      })
      continue
    }

    // 普通段落：软换行是剧本的日常写法，保留到下一个空行为止。
    const paragraph: string[] = []
    while (index < lines.length) {
      const current = lines[index] ?? ''
      if (isBlankLine(current) || FENCE_LINE.test(current) || QUOTE_LINE.test(current)
        || BULLET_LINE.test(current) || ORDERED_LINE.test(current) || HEADING_LINE.test(current)) break
      paragraph.push(current)
      index += 1
    }
    push({ children: inline(paragraph.join('\n')), type: 'paragraph' })
  }
  return { blocks, end }
}

/** 自由稿件不识别小节锚点、记录、元数据或方法标记。 */
export const toFreeMarkdownValue = (text: string): ScriptEditorNode[] => {
  const { blocks, end } = blocksFromLines(text, false, true)
  const last = blocks.at(-1)
  if (last) last.sourceAfter = text.slice(end)
  else if (text) blocks.push({ type: 'paragraph', children: [{ text: '' }], sourceBefore: text })
  return blocks
}

export const toScriptEditorValue = (text: string): ScriptEditorNode[] => {
  const nodes: ScriptEditorNode[] = []
  let record: ScriptEditorRecord | undefined
  let metaAllowed = true
  let bufferStart = 0
  let lastEnd = 0
  let lineStart = 0
  const flush = (to: number) => {
    const parsed = blocksFromLines(text.slice(bufferStart, to), metaAllowed)
    if (parsed.blocks.length) {
      if (record) record.children.push(...parsed.blocks)
      else nodes.push(...parsed.blocks)
      lastEnd = bufferStart + parsed.end
    }
    bufferStart = to
    metaAllowed = false
  }
  for (const line of text.split('\n')) {
    const lineEnd = lineStart + line.length
    const section = line.match(SECTION_LINE)
    const next = line.match(RECORD_LINE)
    if (section || next) {
      flush(lineStart)
      const sourceBefore = text.slice(lastEnd, lineStart)
      const spacing = { sourceBefore, ...(sourceBefore === '\n' ? { tight: true as const } : {}) }
      if (section) {
        record = undefined
        nodes.push({ children: inlineFromText(section[2] ?? ''), id: section[3] ?? '',
          level: section[1]?.length ?? 2, ...spacing, type: 'section' })
      } else if (next) {
        record = { children: [], ...(next[3] ? { id: next[3] } : {}),
          kind: (next[1] ?? 'seq') as ScriptRecordKind, no: Number(next[2] ?? 0),
          bodySeparator: '', ...spacing, type: 'record' }
        nodes.push(record)
      }
      lastEnd = lineEnd
      bufferStart = lineEnd
      metaAllowed = true
    } else if (record && metaAllowed && line.trim() === '---') {
      flush(lineStart)
      record.bodySeparator = text.slice(lastEnd, lineEnd)
      lastEnd = lineEnd
      bufferStart = lineEnd
    }
    lineStart = lineEnd + 1
  }
  flush(text.length)
  const last = nodes.at(-1)
  if (last) last.sourceAfter = text.slice(lastEnd)
  else if (text) nodes.push({ type: 'paragraph', children: [{ text: '' }], sourceBefore: text })
  return nodes
}

const textFromInline = (nodes: readonly ScriptEditorInline[]): string => nodes.map((node) => {
  if ('type' in node) return node.sourceText ?? `<!-- ${node.key}: ${node.value} -->`
  const marks = [
    { key: 'code' as const, token: '`' },
    { key: 'italic' as const, token: '*' },
    { key: 'bold' as const, token: '**' },
  ]
  return marks.reduce((text, { key, token }) => node[key] ? `${token}${text}${token}` : text, node.text)
}).join('')

const linesFromBlock = (block: ScriptEditorBlock): string => {
  if (block.type === 'meta') return block.entries.map((entry) => `${entry.key}: ${entry.value}`).join('\n')
  if (block.type === 'code') return ['```' + (block.lang ?? ''), block.children[0]?.text ?? '', '```'].join('\n')
  if (block.type === 'quote') return textFromInline(block.children).split('\n').map((line) => `> ${line}`).join('\n')
  if (block.type === 'heading') return `${'#'.repeat(block.level)} ${textFromInline(block.children)}`
  if (block.type === 'list') {
    // Numbers are the author's: a written number stays; an item added in the editor follows the one
    // before it at the same depth.
    const last = new Map<number, number>()
    return block.children.map((item) => {
      const indent = ' '.repeat(item.indent * 2)
      for (const depth of [...last.keys()]) if (depth > item.indent) last.delete(depth)
      const previous = last.get(item.indent)
      // Splitting an item copies its number; the copy follows the original instead of repeating it.
      const number = item.number !== undefined && item.number !== previous ? item.number
        : previous !== undefined ? previous + 1 : item.indent ? 1 : block.start ?? 1
      if (block.ordered) last.set(item.indent, number)
      const bullet = block.ordered ? `${number}.` : item.bullet ?? '-'
      return `${indent}${bullet} ${textFromInline(item.children)}`
    }).join('\n')
  }
  return textFromInline(block.children)
}

interface ScriptEditorChunk extends ScriptEditorSpacing {
  text: string
  tight?: true
}

/** 原文里紧挨着的块仍然紧挨着，原文里空行分隔的仍然空行分隔。 */
const joinChunks = (chunks: readonly ScriptEditorChunk[]): string =>
  chunks.map((chunk, index) => {
    const fallback = index === 0 ? '' : chunk.tight ? '\n' : '\n\n'
    // A formerly first block can acquire a predecessor during editing.
    const before = index > 0 && chunk.sourceBefore === '' && chunk.text && !chunk.text.startsWith('\n')
      ? fallback : chunk.sourceBefore ?? fallback
    return before + chunk.text + (chunk.sourceAfter ?? '')
  }).join('')

export const fromScriptEditorValue = (nodes: readonly ScriptEditorNode[]): string => {
  const chunks: ScriptEditorChunk[] = []
  for (const node of nodes) {
    const spacing = { ...(node.tight ? { tight: true as const } : {}),
      ...(node.sourceBefore !== undefined ? { sourceBefore: node.sourceBefore } : {}),
      ...(node.sourceAfter !== undefined ? { sourceAfter: node.sourceAfter } : {}) }
    if (node.type === 'section') {
      chunks.push({ ...spacing, text: `${'#'.repeat(node.level)} ${textFromInline(node.children)} [${node.id}]` })
      continue
    }
    if (node.type === 'record') {
      const meta = node.children.filter((child): child is ScriptEditorMeta => child.type === 'meta')
      const body = node.children.filter((child) => child.type !== 'meta')
      const parts: ScriptEditorChunk[] = [{ text: `#${node.kind} ${node.no}${node.id ? ` [${node.id}]` : ''}` }]
      for (const entry of meta) parts.push({ ...entry, text: linesFromBlock(entry) })
      // 已有记录保留原分隔符；新建记录按协议写入正文分隔线。
      if (node.bodySeparator !== undefined) {
        if (node.bodySeparator) parts.push({ text: node.bodySeparator, sourceBefore: '' })
      } else if (body.length > 0) parts.push({ text: '---', tight: true })
      for (const block of body) parts.push({ ...block, text: linesFromBlock(block) })
      chunks.push({ ...spacing, text: joinChunks(parts) })
      continue
    }
    chunks.push({ ...spacing, text: linesFromBlock(node) })
  }
  return joinChunks(chunks)
}
