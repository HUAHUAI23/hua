import { useCallback, useEffect, useImperativeHandle, useMemo, useRef, useState, type Ref } from 'react'
import type { TRange, Value } from 'platejs'
import { Plate, PlateContent, usePlateEditor } from 'platejs/react'
import { cn } from '@mina/ui/lib/utils'

import { ScriptPlaceholderContext } from './elements/script-elements'
import { scriptCommandRange } from './script-transforms'
import { ScriptEditorKit } from './kits'
import { ScriptFloatingToolbar, ScriptFormattingToolbar, ScriptSlashMenu, useSelectionSnapshot, type ScriptEditorLabels } from './script-editor-ui'
import { resolveScriptSelection, scriptNodeOffsets, type ScriptSelectionContext } from './script-offsets'
import { freeMarkdownToPlate, plateToScriptMarkdown, scriptMarkdownToPlate, type PlateNode } from './script-value'

export interface ScriptEditorHandle {
  focus(): void
  /** 把文档里的字符偏移滚动到视野中央——大纲跳转用。 */
  scrollToOffset(offset: number): void
}

export interface ScriptEditorProps {
  assistantOpen?: boolean
  ariaLabel: string
  className?: string
  /** 文档正文；自由稿件与制作工作室均以 Markdown 保存。 */
  content: string
  /** 自由稿件不识别方法协议；制作工作室保留既有模式。 */
  format?: 'free' | 'protocol'
  fontSize?: number
  labels: ScriptEditorLabels
  onChange?(content: string): void
  onRequestAssistant?(selection: ScriptSelectionContext): void
  onSelectionChange?(selection: ScriptSelectionContext | undefined): void
  placeholder?: string
  readOnly?: boolean
  readOnlyHint?: string
  /** 小节改写接口只能接受落在同一小节正文里的选区。 */
  selectionScope?: 'document' | 'section'
  ref?: Ref<ScriptEditorHandle>
  /** 打开选区助手的快捷键写法，仅用于工具条上的提示。 */
  shortcutLabel?: string
}

/**
 * 剧本编辑器。Plate value 留在组件内部，对外读写完整 Markdown。
 * free 模式只处理通用排版，protocol 模式兼容制作工作室的结构化节点。
 */
export function ScriptEditor({
  assistantOpen = false,
  ariaLabel,
  className,
  content,
  format = 'protocol',
  fontSize = 14,
  labels,
  onChange,
  onRequestAssistant,
  onSelectionChange,
  placeholder,
  readOnly = false,
  readOnlyHint,
  ref,
  selectionScope = 'document',
  shortcutLabel = '⌘J',
}: ScriptEditorProps) {
  const containerRef = useRef<HTMLDivElement | null>(null)
  const callbacks = useRef({ onChange, onSelectionChange, onRequestAssistant })
  callbacks.current = { onChange, onSelectionChange, onRequestAssistant }
  const sourceRef = useRef(content)
  const deserialize = format === 'free' ? freeMarkdownToPlate : scriptMarkdownToPlate
  const editor = usePlateEditor({ plugins: ScriptEditorKit,
    value: () => deserialize(content) as unknown as Value })
  const serializedRef = useRef(plateToScriptMarkdown(editor.children as unknown as PlateNode[]))
  const [revision, setRevision] = useState(0)
  const snapshot = useSelectionSnapshot(containerRef, editor, readOnly, revision)
  const [dismissedCommand, setDismissedCommand] = useState(false)
  const [assistantRange, setAssistantRange] = useState<TRange>()
  useEffect(() => { if (!assistantOpen) setAssistantRange(undefined) }, [assistantOpen])
  const decorate = useCallback(({ entry: [_node, path] }: { entry: [unknown, number[]] }) =>
    path.length === 0 && assistantRange ? [{ ...assistantRange, scriptAssistantSelection: true }] : [], [assistantRange])

  // A parent echo leaves the editor, selection and undo stack intact. Only an external replacement resets history.
  useEffect(() => {
    if (content === sourceRef.current) return
    sourceRef.current = content
    setAssistantRange(undefined)
    const next = deserialize(content)
    serializedRef.current = plateToScriptMarkdown(next)
    editor.tf.withoutSaving(() => {
      editor.tf.deselect()
      editor.tf.setValue(next as unknown as Value)
    })
    editor.history.undos = []
    editor.history.redos = []
    editor.marks = null
    setDismissedCommand(false)
    setRevision((current) => current + 1)
  }, [content, editor, deserialize])

  const selection = useMemo(() => {
    if (!snapshot || snapshot.collapsed) return undefined
    const range = editor.api.toSlateRange(snapshot.range, { exactMatch: false, suppressThrow: true })
    return range ? resolveScriptSelection(editor.children as unknown as PlateNode[], range, sourceRef.current, format === 'free' ? 'document' : 'protocol') : undefined
  }, [editor, snapshot, revision, format])
  const reported = useRef<ScriptSelectionContext | undefined>(undefined)
  useEffect(() => {
    const previous = reported.current
    if (previous?.documentStart === selection?.documentStart && previous?.documentEnd === selection?.documentEnd
      && previous?.body === selection?.body && previous?.sectionId === selection?.sectionId) return
    reported.current = selection
    callbacks.current.onSelectionChange?.(selection)
  }, [selection])

  useImperativeHandle(ref, () => ({
    focus: () => editor.tf.focus(),
    scrollToOffset: (offset) => {
      const offsets = scriptNodeOffsets(editor.children as unknown as PlateNode[])
      const target = offsets.find((entry) => offset < entry.end) ?? offsets.at(-1)
      const node = target ? editor.children[target.index] : undefined
      if (node) editor.api.toDOMNode(node)?.scrollIntoView({ block: 'center' })
    },
  }), [editor])

  const handleChange = useCallback(({ value: next }: { value: unknown }) => {
    const markdown = plateToScriptMarkdown(next as PlateNode[])
    if (markdown === serializedRef.current) return
    serializedRef.current = markdown
    sourceRef.current = markdown
    setAssistantRange(undefined)
    setRevision((current) => current + 1)
    callbacks.current.onChange?.(markdown)
  }, [])

  const canRequest = Boolean(onRequestAssistant && selection && (selectionScope === 'document' || selection.sectionId))
  const requestAssistant = useCallback(() => {
    if (canRequest && selection && snapshot) {
      const range = editor.api.toSlateRange(snapshot.range, { exactMatch: false, suppressThrow: true })
      if (range) setAssistantRange(range)
      callbacks.current.onRequestAssistant?.(selection)
    }
  }, [canRequest, selection, snapshot, editor])
  useEffect(() => {
    if (!canRequest) return
    const handleKeyDown = (event: KeyboardEvent) => {
      if (!(event.metaKey || event.ctrlKey) || event.key.toLowerCase() !== 'j') return
      const dom = window.getSelection()
      if (!dom || !containerRef.current?.contains(dom.anchorNode) || !containerRef.current.contains(dom.focusNode)) return
      if (event.target instanceof Element && event.target.closest('input, textarea')) return
      event.preventDefault()
      requestAssistant()
    }
    window.addEventListener('keydown', handleKeyDown)
    return () => window.removeEventListener('keydown', handleKeyDown)
  }, [canRequest, requestAssistant])

  const command = !readOnly && snapshot?.collapsed ? scriptCommandRange(editor) : undefined
  useEffect(() => { if (!command) setDismissedCommand(false) }, [Boolean(command)])

  const syncDOMSelection = useCallback(() => {
    if (readOnly || editor.api.isComposing()) return
    const dom = window.getSelection()
    if (dom?.rangeCount && containerRef.current?.contains(dom.anchorNode) && containerRef.current.contains(dom.focusNode)) {
      const range = editor.api.toSlateRange(dom, { exactMatch: false, suppressThrow: true })
      if (range) editor.tf.select(range)
    }
  }, [editor, readOnly])

  return (
    <ScriptPlaceholderContext.Provider value={readOnly ? undefined : placeholder}>
    <Plate editor={editor} onValueChange={handleChange} onSelectionChange={() => setRevision((current) => current + 1)} readOnly={readOnly}>
      <div className="flex h-full min-h-0 flex-col">
      <ScriptFormattingToolbar labels={labels} readOnly={readOnly} readOnlyHint={readOnlyHint} />
      <div className="relative min-h-0 flex-1 overflow-y-auto" ref={containerRef}>
        <PlateContent
          decorate={decorate}
          aria-label={ariaLabel}
          className={cn(
            'min-h-full w-full px-6 py-5 leading-7 outline-none focus-visible:outline-none',
            '[&_[data-slate-placeholder]]:text-foreground-quaternary',
            className,
          )}
          onKeyDown={(event) => {
            // Native Home/End can move the DOM caret before Slate's deferred selection event.
            // The next key must operate on that new caret, not on the preceding Slate range.
            if (!event.nativeEvent.isComposing) syncDOMSelection()
            if (event.key === 'Escape' && command) setDismissedCommand(true)
          }}
          onKeyUp={(event) => { if (!event.nativeEvent.isComposing) syncDOMSelection() }}
          onDOMBeforeInput={(event) => { if (!event.isComposing) syncDOMSelection() }}
          {...(placeholder === undefined ? {} : { placeholder })}
          style={{ fontSize: `${fontSize}px` }}
        />
      </div>
      </div>
      {snapshot && !snapshot.collapsed && selection && (!readOnly || canRequest) ? (
        <ScriptFloatingToolbar
          labels={labels}
          {...(canRequest ? { onRequestAssistant: requestAssistant } : {})}
          readOnly={readOnly}
          rect={snapshot.rect}
          shortcut={shortcutLabel}
        />
      ) : null}
      {command && !dismissedCommand && snapshot ? (
        <ScriptSlashMenu labels={labels} allowRecords={format === 'protocol'} onClose={() => setDismissedCommand(true)} query={command.query} range={command.range} rect={snapshot.rect} />
      ) : null}
    </Plate>
    </ScriptPlaceholderContext.Provider>
  )
}
