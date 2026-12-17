/** Plate editing behaviors protecting protocol anchors, record cards, and slash commands. */
import { uuidv7 } from '@hua/ids'
import { KEYS, type TElement, type TRange } from 'platejs'
import { createPlatePlugin, type PlateEditor } from 'platejs/react'
import { SCRIPT_META, SCRIPT_META_ENTRY, SCRIPT_RECORD, SCRIPT_SECTION } from './plate-value.ts'

const paragraph = (): TElement => ({ type: KEYS.p, children: [{ text: '' }] })
const field = (editor: PlateEditor) => editor.api.above<TElement>({ match: { type: SCRIPT_META_ENTRY } })

/**
 * Insert a new top-level protocol record card (`char`, `ep`, or `seq`) after the current block.
 * @param editor - Active Plate editor instance.
 * @param kind - Record kind to insert.
 */
export function insertScriptRecord(editor: PlateEditor, kind: 'char' | 'ep' | 'seq'): void {
  const prefix = { char: 'ch', ep: 'ep', seq: 'sq' }[kind]
  const existing = editor.children.filter(node => node.type === SCRIPT_RECORD && node.kind === kind)
  const no = existing.reduce((max, node) => Math.max(max, Number(node.no ?? 0)), 0) + 1
  const record: TElement = {
    type: SCRIPT_RECORD,
    kind,
    no,
    recordId: `${prefix}_${uuidv7().replaceAll('-', '').slice(0, 12)}`,
    children: [
      {
        type: SCRIPT_META,
        tight: true,
        children: [{ type: SCRIPT_META_ENTRY, metaKey: 'name', children: [{ text: '' }] }],
      },
      paragraph(),
    ],
  }
  const top = editor.selection?.focus.path[0] ?? editor.children.length - 1
  editor.tf.insertNodes(record, { at: [top + 1], select: true })
  editor.tf.select({ path: [top + 1, 0, 0, 0], offset: 0 })
}

/** Active slash-command query and range inside an otherwise empty paragraph. */
export interface ScriptCommandRange {
  readonly query: string
  readonly range: TRange
}

/**
 * Detect whether the collapsed caret is at the end of a `/command` token in an empty paragraph.
 * @param editor - Active Plate editor instance.
 * @returns Slash command query and Slate range, or `undefined` when inactive.
 */
export function scriptCommandRange(editor: PlateEditor): ScriptCommandRange | undefined {
  if (!editor.api.isCollapsed()) return undefined
  const entry = editor.api.block<TElement>()
  if (!entry || entry[0].type !== KEYS.p || entry[0].listStyleType) return undefined
  const start = editor.api.start(entry[1])
  const focus = editor.selection?.focus
  if (!start || !focus || !editor.api.isEnd(focus, entry[1])) return undefined
  const range = { anchor: start, focus }
  const text = editor.api.string(range)
  if (!/^\/[^\s/]*$/u.test(text)) return undefined
  return { query: text.slice(1), range }
}

/** Plate plugin preserving protocol section/record boundaries on Enter, delete, and paste. */
export const ScriptBehaviorPlugin = createPlatePlugin({ key: 'script-behavior' }).overrideEditor(({
  editor,
  tf: { insertBreak, insertSoftBreak, insertText, deleteBackward, deleteForward, normalizeNode, insertFragment },
}) => {
  const exitField = () => {
    const entry = field(editor)
    if (!entry) return false
    const [, path] = entry
    const lastIndex = path.at(-1)
    if (lastIndex === undefined) return false
    const sibling = [...path.slice(0, -1), lastIndex + 1]
    if (editor.api.hasPath(sibling)) {
      const start = editor.api.start(sibling)
      if (start) editor.tf.select(start)
    } else {
      const metaPath = path.slice(0, -1)
      const metaIndex = metaPath.at(-1)
      if (metaIndex === undefined) return false
      const afterMeta = [...metaPath.slice(0, -1), metaIndex + 1]
      if (!editor.api.hasPath(afterMeta)) editor.tf.insertNodes(paragraph(), { at: afterMeta })
      const start = editor.api.start(afterMeta)
      if (start) editor.tf.select(start)
    }
    return true
  }

  const protectedBoundary = (reverse: boolean) => {
    if (!editor.api.isCollapsed() || !editor.selection) return false
    const block = editor.api.block<TElement>()
    if (!block) return false
    const edge = reverse ? editor.api.start(block[1]) : editor.api.end(block[1])
    const point = editor.selection.anchor
    if (!edge || point.offset !== edge.offset || point.path.join() !== edge.path.join()) return false
    if (field(editor) || block[0].type === SCRIPT_SECTION) return true
    const adjacent = reverse ? editor.api.before(point) : editor.api.after(point)
    if (!adjacent) return false
    const other = editor.api.block<TElement>({ at: adjacent })
    if (other?.[0].type === SCRIPT_SECTION || other?.[0].type === SCRIPT_META_ENTRY) return true
    const recordAt = (at: typeof point) => editor.api.above<TElement>({ at, match: { type: SCRIPT_RECORD } })?.[1].join()
    return recordAt(point) !== recordAt(adjacent)
  }

  return {
    transforms: {
      insertBreak() {
        if (exitField()) return
        const entry = editor.api.block<TElement>()
        if (entry?.[0].type === SCRIPT_SECTION && editor.selection && editor.api.isStart(editor.selection.anchor, entry[1])) {
          editor.tf.insertNodes(paragraph(), { at: entry[1], select: true })
          return
        }
        const record = editor.api.above<TElement>({ match: { type: SCRIPT_RECORD } })
        const recordTop = record?.[1][0]
        if (record && recordTop !== undefined && entry && editor.api.isEmpty(entry[0]) && entry[1].at(-1) === record[0].children.length - 1) {
          editor.tf.insertNodes(paragraph(), { at: [recordTop + 1], select: true })
          return
        }
        const originalPath = entry?.[1]
        const sourceAfter = entry?.[0].sourceAfter
        editor.tf.withoutNormalizing(() => {
          insertBreak()
          const next = editor.api.block<TElement>()
          if (!next || !originalPath || next[1].join() === originalPath.join()) return
          editor.tf.unsetNodes(['sourceBefore', 'sourceAfter'], { at: next[1] })
          if (sourceAfter !== undefined) {
            editor.tf.unsetNodes('sourceAfter', { at: originalPath })
            editor.tf.setNodes({ sourceAfter }, { at: next[1] })
          }
          if (entry[0].type === SCRIPT_SECTION) {
            editor.tf.setNodes({ type: KEYS.p }, { at: next[1] })
            editor.tf.unsetNodes(['sectionId', 'level'], { at: next[1] })
          }
        })
      },
      insertSoftBreak() {
        if (exitField()) return
        if (editor.api.block<TElement>()?.[0].type === SCRIPT_SECTION) editor.tf.insertBreak()
        else insertSoftBreak()
      },
      insertText(text, options) {
        const sanitized = field(editor) || editor.api.block<TElement>()?.[0].type === SCRIPT_SECTION
          ? text.replace(/[\r\n]+/g, ' ')
          : text
        insertText(sanitized, options)
      },
      insertFragment(fragment, options) {
        if (field(editor)) {
          editor.tf.insertText(fragment.map(node => editor.api.string(node)).join(' ').replace(/[\r\n]+/g, ' '))
          return
        }
        const clone = (nodes: typeof fragment): typeof fragment => nodes.map(node => {
          if (!('children' in node)) return node
          const id = uuidv7().replaceAll('-', '').slice(0, 12)
          const recordPrefix = typeof node.recordId === 'string' ? node.recordId.split('_')[0] ?? 'ch' : 'ch'
          return {
            ...node,
            children: clone(node.children as typeof fragment),
            ...(node.type === SCRIPT_SECTION ? { sectionId: `sec_${id}` } : {}),
            ...(node.type === SCRIPT_RECORD ? { recordId: `${recordPrefix}_${id}` } : {}),
          }
        })
        insertFragment(clone(fragment), options)
      },
      deleteBackward(unit) {
        if (!protectedBoundary(true)) deleteBackward(unit)
      },
      deleteForward(unit) {
        if (!protectedBoundary(false)) deleteForward(unit)
      },
      normalizeNode(entry, options) {
        const [node, path] = entry
        const top = path[0]
        if (top !== undefined && 'type' in node && node.type === SCRIPT_SECTION && path.length === 1) {
          const next = editor.children[top + 1]
          if (!next || next.type === SCRIPT_SECTION) {
            editor.tf.insertNodes({ ...paragraph(), scriptEmptySection: true }, { at: [top + 1] })
            return
          }
        }
        if (top !== undefined && 'type' in node && node.type === SCRIPT_RECORD && path.length > 1) {
          editor.tf.moveNodes({ at: path, to: [top + 1] })
          return
        }
        normalizeNode(entry, options)
      },
    },
  }
})
