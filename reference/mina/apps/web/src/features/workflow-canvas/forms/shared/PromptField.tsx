import { useId, useImperativeHandle, useLayoutEffect, useRef, useState, type Ref } from 'react'
import { Library, Maximize2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Textarea } from '@mina/ui/components/textarea'
import { GlobalAssetPicker } from '../../../assets/components/GlobalAssetPicker'
import { insertTextReference } from '../../../assets/domain/text-reference'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../../app/i18n-provider'
import { PromptEditorDialog, type PromptSelection } from './PromptEditorDialog'
import { InsertedTextHighlight, type InsertedSpan } from './InsertedTextHighlight'

/** Opening the full editor and inserting a reference, for a host that shows these actions itself. */
export interface PromptFieldActions {
  insertReference(): void
  openEditor(): void
}

interface PromptFieldProps {
  /** When given, the host renders the actions (the canvas puts them in its toolbar) and the field shows none. */
  actionsRef?: Ref<PromptFieldActions> | undefined
  error?: string | undefined
  fillHeight?: boolean | undefined
  label?: string | undefined
  onBlur?: (() => void) | undefined
  onChange(value: string): void
  placeholder?: string | undefined
  textareaClassName?: string | undefined
  value: string
}

const fieldClassName = 'mina-wc-prompt-field relative grid gap-1.5'
// Without a host for them, the actions float in the field's corner; the textarea keeps a gutter for them.
const actionsClassName = 'mina-wc-prompt-actions nodrag nopan absolute top-0 right-0 z-[1] flex flex-col gap-0.5'
const actionButtonClassName = 'text-muted-foreground hover:text-foreground'
const textareaClassName = 'min-h-[126px] resize-none rounded-md border-0 bg-transparent p-0 text-base leading-normal text-foreground outline-0 placeholder:text-foreground-quaternary'
const errorClassName = 'text-xs not-italic text-destructive'

export function PromptField({
  actionsRef,
  error,
  fillHeight = false,
  onBlur,
  onChange,
  label,
  placeholder,
  textareaClassName: textareaClassNameProp,
  value,
}: PromptFieldProps) {
  const m = useMessages()
  const fieldId = useId()
  const [libraryOpen, setLibraryOpen] = useState(false)
  const [editorSelection, setEditorSelection] = useState<PromptSelection | undefined>(undefined)
  const [editorOpen, setEditorOpen] = useState(false)
  const selection = useRef<{ start: number; end: number; value: string } | undefined>(undefined)
  const insertedCursor = useRef<number | undefined>(undefined)
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  // The textarea a reference goes into: the field itself, or the full editor when it is open.
  const referenceTarget = useRef<HTMLTextAreaElement | null>(null)
  const returnCursor = useRef<PromptSelection | undefined>(undefined)
  // The last inserted reference and the textarea it went into, to point it out briefly.
  const [insertion, setInsertion] = useState<{ span: InsertedSpan; inEditor: boolean } | undefined>(undefined)
  const resolvedLabel = label ?? m.workflow_canvas_prompt()
  const resolvedPlaceholder = placeholder ?? m.workflow_canvas_prompt_placeholder_full()

  useLayoutEffect(() => {
    const textarea = textareaRef.current
    if (!textarea) {
      return
    }
    if (fillHeight) {
      textarea.style.removeProperty('height')
      return
    }
    const resize = () => {
      const maxHeight = Number.parseFloat(window.getComputedStyle(textarea).maxHeight)
      textarea.style.height = '0px'
      textarea.style.height = `${Number.isFinite(maxHeight) ? Math.min(textarea.scrollHeight, maxHeight) : textarea.scrollHeight}px`
    }
    resize()
    let width = textarea.clientWidth
    const observer = new ResizeObserver(() => {
      if (textarea.clientWidth === width) return
      width = textarea.clientWidth
      resize()
    })
    observer.observe(textarea)
    window.addEventListener('resize', resize)
    return () => {
      observer.disconnect()
      window.removeEventListener('resize', resize)
    }
  }, [fillHeight, value, textareaClassNameProp])

  const caret = (textarea: HTMLTextAreaElement | null): PromptSelection => ({
    start: textarea?.selectionStart ?? value.length,
    end: textarea?.selectionEnd ?? value.length,
  })
  const openLibrary = (textarea: HTMLTextAreaElement | null) => {
    referenceTarget.current = textarea
    selection.current = { ...caret(textarea), value }
    insertedCursor.current = undefined
    setLibraryOpen(true)
  }

  const openEditor = () => {
    setEditorSelection(caret(textareaRef.current))
    setEditorOpen(true)
  }
  useImperativeHandle(actionsRef, () => ({ insertReference: () => openLibrary(textareaRef.current), openEditor }))

  return (
    <><div className={cn(fieldClassName, fillHeight && 'h-full min-h-0 grid-rows-[minmax(0,1fr)_auto]')}>
      <label htmlFor={fieldId} className="sr-only">{resolvedLabel}</label>
      <Textarea
        id={fieldId}
        ref={textareaRef}
        className={cn(textareaClassName, 'field-sizing-fixed shadow-none focus-visible:ring-0', textareaClassNameProp, fillHeight && 'h-full min-h-0 max-h-none overflow-y-auto overscroll-contain', !actionsRef && 'pr-9')}
        value={value}
        placeholder={resolvedPlaceholder}
        onBlur={onBlur}
        onChange={(event) => onChange(event.target.value)}
      />
      {actionsRef ? null : <div className={actionsClassName}>
        <HoverTooltip label={m.workflow_canvas_prompt_expand()} side="left">
          <Button type="button" size="icon-sm" variant="ghost" aria-label={m.workflow_canvas_prompt_expand()} className={actionButtonClassName}
            onClick={openEditor}><Maximize2 aria-hidden className="size-3.5" /></Button>
        </HoverTooltip>
        <HoverTooltip label={m.assets_reference_insert()} side="left">
          <Button type="button" size="icon-sm" variant="ghost" aria-label={m.assets_reference_insert()} className={actionButtonClassName}
            onClick={() => openLibrary(textareaRef.current)}><Library aria-hidden className="size-3.5" /></Button>
        </HoverTooltip>
      </div>}
      {error ? <em className={errorClassName}>{error}</em> : null}
      <InsertedTextHighlight span={insertion && !insertion.inEditor ? insertion.span : undefined} textareaRef={textareaRef} value={value} />
    </div>
    {editorOpen ? <PromptEditorDialog
      initialSelection={editorSelection}
      insertedSpan={insertion?.inEditor ? insertion.span : undefined}
      label={resolvedLabel}
      onChange={onChange}
      onClose={(cursor) => {
        returnCursor.current = cursor
        setEditorOpen(false)
        onBlur?.()
      }}
      onInsertReference={openLibrary}
      placeholder={resolvedPlaceholder}
      returnFocus={() => {
        const textarea = textareaRef.current
        textarea?.focus({ preventScroll: true })
        if (returnCursor.current) textarea?.setSelectionRange(returnCursor.current.start, returnCursor.current.end)
      }}
      value={value}
    /> : null}
    {libraryOpen ? <GlobalAssetPicker onClose={() => setLibraryOpen(false)} returnFocus={() => {
      const textarea = referenceTarget.current
      textarea?.focus({ preventScroll: true })
      if (insertedCursor.current !== undefined) textarea?.setSelectionRange(insertedCursor.current, insertedCursor.current)
    }} onSelect={asset => {
      if (asset.textContent === undefined) return
      const inserted = insertTextReference(value, asset.textContent, selection.current?.value === value ? selection.current : undefined)
      insertedCursor.current = inserted.cursor
      setInsertion({ span: inserted.inserted, inEditor: referenceTarget.current !== textareaRef.current })
      onChange(inserted.value)
    }} /> : null}
    </>
  )
}
