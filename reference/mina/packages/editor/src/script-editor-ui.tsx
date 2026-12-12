import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from 'react'
import { toggleList } from '@platejs/list'
import { KEYS, type TRange } from 'platejs'
import { useEditorRef, useEditorSelector, type PlateEditor } from 'platejs/react'
import { Bold, Italic, Code, Heading3, List, ListOrdered, Quote } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import { insertScriptRecord } from './script-transforms'

/** 编辑器自带的浮层：选区工具条与插入菜单。文案由调用方给，包本身不持有产品语料。 */

export interface ScriptEditorLabels {
  formatting: string
  readOnly: string
  assistant: string
  bold: string
  code: string
  insert: string
  italic: string
  list: string
  orderedList: string
  quote: string
  recordCharacter: string
  recordEpisode: string
  recordSequence: string
  subheading: string
}

interface Rect {
  bottom: number
  left: number
  top: number
}

/** Geometry uses a DOM range so readonly selections work too. Slate processes the event before React renders. */
export const useSelectionSnapshot = (containerRef: RefObject<HTMLElement | null>, editor: PlateEditor, readOnly: boolean, revision = 0) => {
  const [snapshot, setSnapshot] = useState<{ collapsed: boolean; range: Range; rect: Rect } | undefined>()
  useEffect(() => {
    let frame = 0
    const sync = () => {
      cancelAnimationFrame(frame)
      frame = requestAnimationFrame(() => {
        const container = containerRef.current
        const selection = window.getSelection()
        if (!container || !selection?.rangeCount || !container.contains(selection.anchorNode)
          || !container.contains(selection.focusNode)) { setSnapshot(undefined); return }
        const range = selection.getRangeAt(0).cloneRange()
        if (!readOnly) {
          const slateRange = editor.api.toSlateRange(range, { exactMatch: false, suppressThrow: true })
          const current = editor.selection
          // Rendering before Slate has accepted a native caret move would restore its old DOM selection.
          const samePoint = (a: { path: number[]; offset: number } | undefined, b: { path: number[]; offset: number } | undefined) =>
            a && b && a.offset === b.offset && a.path.join() === b.path.join()
          if (!slateRange || !current || !(samePoint(slateRange.anchor, current.anchor) && samePoint(slateRange.focus, current.focus)
            || samePoint(slateRange.anchor, current.focus) && samePoint(slateRange.focus, current.anchor))) return
        }
        const bounds = range.getBoundingClientRect()
        const fallback = range.startContainer.parentElement?.getBoundingClientRect()
        const rect = bounds.height ? bounds : fallback
        setSnapshot(rect ? { collapsed: selection.isCollapsed, range,
          rect: { bottom: rect.bottom, left: rect.left + rect.width / 2, top: rect.top } } : undefined)
      })
    }
    sync()
    document.addEventListener('selectionchange', sync)
    window.addEventListener('resize', sync)
    window.addEventListener('scroll', sync, true)
    return () => {
      cancelAnimationFrame(frame)
      document.removeEventListener('selectionchange', sync)
      window.removeEventListener('resize', sync)
      window.removeEventListener('scroll', sync, true)
    }
  }, [containerRef, editor, readOnly, revision])
  return snapshot
}

const floatingClassName = 'fixed z-40 flex items-center gap-0.5 rounded-md border border-border bg-background p-1 shadow-floating'

export function ScriptFormattingToolbar({ labels, readOnly, readOnlyHint }: { labels: ScriptEditorLabels; readOnly: boolean; readOnlyHint?: string | undefined }) {
  const editor = useEditorRef()
  const selection = useEditorSelector((state) => state.selection, [])
  const first = Math.min(selection?.anchor.path[0] ?? 0, selection?.focus.path[0] ?? 0)
  const last = Math.max(selection?.anchor.path[0] ?? 0, selection?.focus.path[0] ?? 0)
  // Block conversions must never turn a protocol heading/card into prose.
  const canChangeBlock = selection && editor.children.slice(first, last + 1)
    .every((node) => [KEYS.p, ...KEYS.heading, KEYS.blockquote].includes(String(node.type)))
  const actions = [
    { label: labels.bold, Icon: Bold, run: () => editor.tf.toggleMark(KEYS.bold) },
    { label: labels.italic, Icon: Italic, run: () => editor.tf.toggleMark(KEYS.italic) },
    { label: labels.code, Icon: Code, run: () => editor.tf.toggleMark(KEYS.code) },
    { label: labels.subheading, Icon: Heading3, run: () => editor.tf.setNodes({ type: KEYS.h3 }), block: true },
    { label: labels.list, Icon: List, run: () => toggleList(editor, { listStyleType: 'disc' }), block: true },
    { label: labels.orderedList, Icon: ListOrdered, run: () => toggleList(editor, { listStyleType: 'decimal' }), block: true },
    { label: labels.quote, Icon: Quote, run: () => editor.tf.setNodes({ type: KEYS.blockquote }), block: true },
  ]
  return <div role="toolbar" aria-label={labels.formatting} data-script-toolbar="formatting" className="flex h-9 min-h-9 shrink-0 items-center gap-0.5 border-b border-border px-2">
    {actions.map(({ label, Icon, run, block }) => <Button key={label} aria-label={label} title={readOnly ? readOnlyHint || labels.readOnly : label}
      disabled={readOnly || Boolean(block && !canChangeBlock)} size="icon-sm" variant="ghost"
      onMouseDown={(event) => event.preventDefault()} onClick={() => { editor.tf.focus(); run() }}><Icon className="size-3.5" /></Button>)}
    {readOnly ? <span className="ml-auto truncate text-xs text-muted-foreground" title={readOnlyHint}>{readOnlyHint || labels.readOnly}</span> : null}
  </div>
}

/** 选中文字先给工具条，AI 是里面的一个动作——不是选中就自己弹出来的面板。 */
export function ScriptFloatingToolbar({
  labels,
  onRequestAssistant,
  rect,
  shortcut,
  readOnly = false,
}: {
  labels: ScriptEditorLabels
  onRequestAssistant?(): void
  rect: Rect
  shortcut: string
  readOnly?: boolean
}) {
  const editor = useEditorRef()
  const toolbarRef = useRef<HTMLDivElement>(null)
  const [position, setPosition] = useState({ left: rect.left, top: rect.top })
  useLayoutEffect(() => {
    const toolbar = toolbarRef.current
    if (!toolbar) return
    const { width, height } = toolbar.getBoundingClientRect()
    const above = rect.top - height - 8
    setPosition({
      left: Math.max(8, Math.min(rect.left - width / 2, window.innerWidth - width - 8)),
      top: Math.max(8, above >= 8 ? above : Math.min(rect.bottom + 8, window.innerHeight - height - 8)),
    })
  }, [rect, labels, onRequestAssistant])
  const marks: { key: string; label: string }[] = [
    { key: KEYS.bold, label: labels.bold },
    { key: KEYS.italic, label: labels.italic },
    { key: KEYS.code, label: labels.code },
  ]

  return (
    <div ref={toolbarRef} role="toolbar" aria-label={labels.formatting} data-script-toolbar="selection" className={cn(floatingClassName, 'max-w-[calc(100vw-16px)] overflow-x-auto')} style={position}>
      {marks.map((mark) => (
        <Button
          className="h-7 px-2 text-xs"
          key={mark.key}
          disabled={readOnly}
          title={readOnly ? labels.readOnly : mark.label}
          onClick={() => editor.tf.toggleMark(mark.key)}
          onMouseDown={(event) => event.preventDefault()}
          size="sm"
          variant="ghost"
        >
          {mark.label}
        </Button>
      ))}
      {onRequestAssistant ? (
        <>
          <span aria-hidden="true" className="mx-0.5 h-4 w-px bg-border" />
          <Button
            className="h-7 gap-1.5 px-2 text-xs"
            onClick={onRequestAssistant}
            onMouseDown={(event) => event.preventDefault()}
            size="sm"
            variant="ghost"
          >
            {labels.assistant}
            <kbd className="rounded-xs border border-border px-1 font-mono text-micro text-muted-foreground">{shortcut}</kbd>
          </Button>
        </>
      ) : null}
    </div>
  )
}

/**
 * `/` 唤起的插入菜单。剧本要插的东西不多，所以这里不引第三方 combobox：一个受控列表
 * 就够了，键盘上下回车都在，menu 的可用性不依赖鼠标。
 */
export function ScriptSlashMenu({
  allowRecords = true,
  labels,
  onClose,
  query,
  rect,
  range,
}: {
  allowRecords?: boolean
  range: TRange
  labels: ScriptEditorLabels
  onClose(): void
  query: string
  rect: Rect
}) {
  const editor = useEditorRef()
  const [active, setActive] = useState(0)

  const actions = useMemo(() => [
    { label: labels.subheading, run: () => editor.tf.setNodes({ type: KEYS.h3 }) },
    { label: labels.quote, run: () => editor.tf.setNodes({ type: KEYS.blockquote }) },
    ...(allowRecords ? [{ label: `${labels.insert} · ${labels.recordCharacter}`, run: () => insertScriptRecord(editor, 'char') },
    { label: `${labels.insert} · ${labels.recordSequence}`, run: () => insertScriptRecord(editor, 'seq') },
    { label: `${labels.insert} · ${labels.recordEpisode}`, run: () => insertScriptRecord(editor, 'ep') }] : []),
    { label: labels.list, run: () => toggleList(editor, { listStyleType: 'disc' }) },
  ], [editor, labels, allowRecords])

  const matches = useMemo(
    () => query ? actions.filter((action) => action.label.toLowerCase().includes(query.toLowerCase())) : actions,
    [actions, query],
  )

  useEffect(() => setActive(0), [query])
  const execute = useCallback((action: { run(): void } | undefined) => {
    if (!action) return
    editor.tf.withoutNormalizing(() => {
      editor.tf.select(range)
      editor.tf.delete()
      action.run()
    })
    onClose()
    editor.tf.focus()
  }, [editor, onClose, range])

  useEffect(() => {
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.target instanceof Node) || !editor.api.toDOMNode(editor)?.contains(event.target) || event.isComposing) return
      if (event.key === 'Escape') {
        event.preventDefault()
        onClose()
        return
      }
      if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
        event.preventDefault()
        setActive((current) => {
          const next = current + (event.key === 'ArrowDown' ? 1 : -1)
          return (next + matches.length) % Math.max(1, matches.length)
        })
        return
      }
      if (event.key === 'Enter' && matches.length > 0) {
        event.preventDefault()
        execute(matches[active % matches.length])
      }
    }
    window.addEventListener('keydown', handleKeyDown, true)
    return () => window.removeEventListener('keydown', handleKeyDown, true)
  }, [active, editor, execute, matches, onClose])

  if (matches.length === 0) return null

  return (
    <div role="menu" className={cn(floatingClassName, 'w-56 translate-y-5 flex-col items-stretch p-1')} style={{ left: rect.left, top: rect.top }}>
      {matches.map((action, index) => (
        <button
          className={cn(
            'rounded-sm px-2 py-1.5 text-left text-xs text-foreground-secondary',
            index === active % matches.length ? 'bg-accent text-foreground' : 'hover:bg-muted',
          )}
          role="menuitem"
          key={action.label}
          onClick={() => {
            execute(action)
          }}
          onMouseDown={(event) => event.preventDefault()}
          onMouseEnter={() => setActive(index)}
          type="button"
        >
          {action.label}
        </button>
      ))}
    </div>
  )
}
