import { KEYS, type TElement, type TRange } from 'platejs'
import { createPlatePlugin, type PlateEditor } from 'platejs/react'
import { SCRIPT_META, SCRIPT_META_ENTRY, SCRIPT_RECORD, SCRIPT_SECTION } from './script-value'

const paragraph = () => ({ type: KEYS.p, children: [{ text: '' }] })
const field = (editor: PlateEditor) => editor.api.above<TElement>({ match: { type: SCRIPT_META_ENTRY } })

/** Cards are siblings in the protocol, even when the insertion point is inside a card. */
export function insertScriptRecord(editor: PlateEditor, kind: 'char' | 'ep' | 'seq') {
  const prefix = { char: 'ch', ep: 'ep', seq: 'sq' }[kind]
  const existing = editor.children.filter((node) => node.type === SCRIPT_RECORD && node.kind === kind)
  const no = existing.reduce((max, node) => Math.max(max, Number(node.no ?? 0)), 0) + 1
  const record: TElement = {
    type: SCRIPT_RECORD, kind, no, recordId: `${prefix}_${crypto.randomUUID().replaceAll('-', '').slice(0, 12)}`,
    children: [
      { type: SCRIPT_META, tight: true, children: [{ type: SCRIPT_META_ENTRY, metaKey: 'name', children: [{ text: '' }] }] },
      paragraph(),
    ],
  }
  const top = editor.selection?.focus.path[0] ?? editor.children.length - 1
  editor.tf.insertNodes(record, { at: [top + 1], select: true })
  editor.tf.select({ path: [top + 1, 0, 0, 0], offset: 0 })
}

export interface ScriptCommandRange { query: string; range: TRange }
/** A slash command occupies an otherwise empty paragraph. Derive it from editor state, including IME/paste. */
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

/** Enter and boundary deletion must not duplicate ids, overwrite fields, or merge unrelated cards. */
export const ScriptBehaviorPlugin = createPlatePlugin({ key: 'script-behavior' }).overrideEditor(({
  editor, tf: { insertBreak, insertSoftBreak, insertText, deleteBackward, deleteForward, normalizeNode, insertFragment },
}) => {
  const exitField = () => {
    const entry = field(editor)
    if (!entry) return false
    const [, path] = entry
    const sibling = [...path.slice(0, -1), path.at(-1)! + 1]
    if (editor.api.hasPath(sibling)) editor.tf.select(editor.api.start(sibling)!)
    else {
      const metaPath = path.slice(0, -1)
      const afterMeta = [...metaPath.slice(0, -1), metaPath.at(-1)! + 1]
      if (!editor.api.hasPath(afterMeta)) editor.tf.insertNodes(paragraph(), { at: afterMeta })
      editor.tf.select(editor.api.start(afterMeta)!)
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
  return { transforms: {
    insertBreak() {
      if (exitField()) return
      const entry = editor.api.block<TElement>()
      if (entry?.[0].type === SCRIPT_SECTION && editor.selection && editor.api.isStart(editor.selection.anchor, entry[1])) {
        editor.tf.insertNodes(paragraph(), { at: entry[1], select: true })
        return
      }
      // An empty last paragraph exits a record instead of trapping the caret in it.
      const record = editor.api.above<TElement>({ match: { type: SCRIPT_RECORD } })
      if (record && entry && editor.api.isEmpty(entry[0]) && entry[1].at(-1) === record[0].children.length - 1) {
        editor.tf.insertNodes(paragraph(), { at: [record[1][0]! + 1], select: true })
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
        if (entry?.[0].type === SCRIPT_SECTION) {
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
    insertText(text, options) { insertText(field(editor) || editor.api.block<TElement>()?.[0].type === SCRIPT_SECTION ? text.replace(/[\r\n]+/g, ' ') : text, options) },
    insertFragment(fragment, options) {
      if (field(editor)) {
        editor.tf.insertText(fragment.map((node) => editor.api.string(node)).join(' ').replace(/[\r\n]+/g, ' '))
        return
      }
      // Pasted protocol elements are new objects; reusing their ids would alias existing records.
      const clone = (nodes: typeof fragment): typeof fragment => nodes.map((node) => {
        if (!('children' in node)) return node
        const id = crypto.randomUUID().replaceAll('-', '').slice(0, 12)
        return { ...node, children: clone(node.children as typeof fragment),
          ...(node.type === SCRIPT_SECTION ? { sectionId: `sec_${id}` } : {}),
          ...(node.type === SCRIPT_RECORD ? { recordId: `${String(node.recordId ?? 'ch_x').split('_')[0]}_${id}` } : {}),
        }
      })
      insertFragment(clone(fragment), options)
    },
    deleteBackward(unit) { if (!protectedBoundary(true)) deleteBackward(unit) },
    deleteForward(unit) { if (!protectedBoundary(false)) deleteForward(unit) },
    normalizeNode(entry, options) {
      const [node, path] = entry
      if ('type' in node && node.type === SCRIPT_SECTION && path.length === 1) {
        const next = editor.children[path[0]! + 1]
        if (!next || next.type === SCRIPT_SECTION) {
          editor.tf.insertNodes({ ...paragraph(), scriptEmptySection: true }, { at: [path[0]! + 1] })
          return
        }
      }
      if ('type' in node && node.type === SCRIPT_RECORD && path.length > 1) {
        editor.tf.moveNodes({ at: path, to: [path[0]! + 1] })
        return
      }
      normalizeNode(entry, options)
    },
  } }
})
