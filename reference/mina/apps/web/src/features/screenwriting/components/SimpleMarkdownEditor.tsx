import { useCallback,useEffect,useRef,useState,type RefObject } from 'react'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'

import { MarkdownToolbar } from '../../../components/markdown/MarkdownToolbar'

export { applyMarkdownEdit } from '../../../components/markdown/MarkdownToolbar'
export type { MarkdownEditAction, MarkdownEditResult } from '../../../components/markdown/MarkdownToolbar'

interface SimpleMarkdownEditorProps {
  ariaLabel: string
  /** Sizes the box when the editor is not stretched by a flex parent. */
  className?: string
  disabled?: boolean
  editorRef?: RefObject<HTMLTextAreaElement | null>
  fontSize: number
  monospace?: boolean
  onChange(value: string): void
  onSelectionChange?(selection: TextSelectionRange | undefined): void
  placeholder?: string
  selection?: TextSelectionRange
  value: string
}

export interface TextSelectionRange {
  end: number
  start: number
}

/** The in-house lightweight Markdown editor: the shared toolbar over a plain source area. */
export function SimpleMarkdownEditor({
  ariaLabel,
  className,
  disabled,
  editorRef: suppliedEditorRef,
  fontSize,
  monospace,
  onChange,
  onSelectionChange,
  placeholder,
  selection,
  value,
}: SimpleMarkdownEditorProps) {
  const internalEditorRef = useRef<HTMLTextAreaElement | null>(null)
  const editorRef = suppliedEditorRef ?? internalEditorRef
  const [viewport, setViewport] = useState({ scrollTop: 0, scrollbarWidth: 0 })
  const syncViewport = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return
    setViewport({
      scrollTop: editor.scrollTop,
      scrollbarWidth: Math.max(0, editor.offsetWidth - editor.clientWidth),
    })
  }, [editorRef])
  /**
   * `select`, `keyup` and `mouseup` all fire on a plain caret move, so an
   * unconditional report made the panel rebuild its selection state on every
   * keystroke. Only a range that actually changed is worth reporting.
   */
  const reportedRef = useRef<TextSelectionRange | undefined>(undefined)
  const reportSelection = useCallback(() => {
    const editor = editorRef.current
    if (!editor) return
    const { selectionEnd, selectionStart } = editor
    const next = selectionEnd > selectionStart ? { end: selectionEnd, start: selectionStart } : undefined
    const reported = reportedRef.current
    if (next?.start === reported?.start && next?.end === reported?.end) return
    reportedRef.current = next
    onSelectionChange?.(next)
  }, [editorRef, onSelectionChange])

  // The panel owns the range; following it back keeps a re-selection of the
  // same passage reportable after the panel drops it.
  useEffect(() => {
    reportedRef.current = selection
  }, [selection])

  useEffect(() => {
    const editor = editorRef.current
    if (!editor) return
    const observer = typeof ResizeObserver === 'undefined' ? undefined : new ResizeObserver(syncViewport)
    observer?.observe(editor)
    return () => observer?.disconnect()
  }, [editorRef, syncViewport])

  const selectedText = selection ? value.slice(selection.start, selection.end) : ''

  return <div className={cn('flex h-full min-h-0 min-w-0 flex-col overflow-hidden rounded-md border border-border bg-background focus-within:ring-2 focus-within:ring-(--ring-soft)', className)}>
    <MarkdownToolbar
      className="h-9 flex-none border-b border-border bg-muted/35 px-1.5"
      disabled={disabled}
      editorRef={editorRef}
      onApply={(result) => {
        reportedRef.current = undefined
        onSelectionChange?.(undefined)
        onChange(result.value)
        queueMicrotask(() => {
          const editor = editorRef.current
          if (!editor) return
          editor.focus()
          editor.setSelectionRange(result.selectionStart, result.selectionEnd)
        })
      }}
    />
    <div className="relative min-h-0 flex-1 overflow-hidden">
      <Textarea
        aria-label={ariaLabel}
        className={cn(
          'h-full min-h-0 resize-none rounded-none border-0 bg-transparent px-4 py-3 leading-[1.75] shadow-none focus-visible:ring-0',
          monospace ? 'font-mono' : 'font-sans',
        )}
        disabled={disabled}
        onBlur={reportSelection}
        onChange={(event) => {
          reportedRef.current = undefined
          onSelectionChange?.(undefined)
          onChange(event.target.value)
        }}
        onKeyUp={reportSelection}
        onMouseUp={reportSelection}
        onScroll={syncViewport}
        onSelect={reportSelection}
        placeholder={placeholder}
        ref={editorRef}
        spellCheck={!monospace}
        style={{ fontSize: `${fontSize}px` }}
        value={value}
      />
      {selection ? (
        <div
          aria-hidden="true"
          className="pointer-events-none absolute inset-y-0 left-0 z-10 overflow-hidden"
          style={{ right: viewport.scrollbarWidth }}
        >
          <div
            className={cn(
              'min-h-full whitespace-pre-wrap break-words px-4 py-3 leading-[1.75] text-transparent',
              monospace ? 'font-mono' : 'font-sans',
            )}
            style={{ fontSize: `${fontSize}px`, transform: `translateY(-${viewport.scrollTop}px)` }}
          >
            {value.slice(0, selection.start)}
            <mark className="rounded-xs bg-primary/15 text-transparent">{selectedText}</mark>
          </div>
        </div>
      ) : null}
    </div>
  </div>
}
