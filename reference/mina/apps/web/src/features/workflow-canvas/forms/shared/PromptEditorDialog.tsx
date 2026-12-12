import { useRef } from 'react'
import { Library } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '@mina/ui/components/dialog'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Textarea } from '@mina/ui/components/textarea'

import { useMessages } from '../../../../app/i18n-provider'
import { useDialogReturnFocus } from '../../../../hooks/use-dialog-return-focus'
import { InsertedTextHighlight, type InsertedSpan } from './InsertedTextHighlight'

export interface PromptSelection {
  start: number
  end: number
}

interface PromptEditorDialogProps {
  /** Where the caret was in the compact field, so the editor opens at the same spot. */
  initialSelection?: PromptSelection | undefined
  /** A reference just inserted into this editor, to point out. */
  insertedSpan?: InsertedSpan | undefined
  label: string
  onChange(value: string): void
  onClose(selection: PromptSelection | undefined): void
  onInsertReference(textarea: HTMLTextAreaElement | null): void
  placeholder?: string | undefined
  returnFocus(): void
  value: string
}

/**
 * A large, quiet editor for long prompts: the page is the text. Edits go through the same field, so
 * the node saves as you type; Escape, the close button or a click outside returns to the canvas.
 */
export function PromptEditorDialog({
  initialSelection,
  insertedSpan,
  label,
  onChange,
  onClose,
  onInsertReference,
  placeholder,
  returnFocus,
  value,
}: PromptEditorDialogProps) {
  const m = useMessages()
  const textareaRef = useRef<HTMLTextAreaElement | null>(null)
  const onCloseAutoFocus = useDialogReturnFocus(returnFocus)
  const close = () => {
    const textarea = textareaRef.current
    onClose(textarea ? { start: textarea.selectionStart, end: textarea.selectionEnd } : undefined)
  }

  return (
    <Dialog open onOpenChange={(open) => { if (!open) close() }}>
      <DialogContent
        className="nodrag nopan nowheel flex h-[min(880px,calc(100dvh-4rem))] flex-col gap-0 overflow-hidden p-0 sm:max-w-[min(1120px,calc(100vw-4rem))]"
        closeLabel={m.workflow_canvas_prompt_editor_close()}
        data-mina-canvas-ignore="true"
        onClick={(event) => event.stopPropagation()}
        onCloseAutoFocus={onCloseAutoFocus}
        onKeyDown={(event) => event.stopPropagation()}
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          const textarea = textareaRef.current
          if (!textarea) return
          textarea.focus({ preventScroll: true })
          const end = initialSelection?.end ?? value.length
          textarea.setSelectionRange(initialSelection?.start ?? end, end)
        }}
        onPointerDown={(event) => event.stopPropagation()}
      >
        <DialogTitle className="sr-only">{label}</DialogTitle>
        <DialogDescription className="sr-only">{m.workflow_canvas_prompt_editor_hint()}</DialogDescription>
        <HoverTooltip className="absolute top-2 right-11 z-10" label={m.assets_reference_insert()} side="bottom">
          <Button type="button" size="icon-sm" variant="ghost" aria-label={m.assets_reference_insert()} className="text-muted-foreground"
            onClick={() => onInsertReference(textareaRef.current)}>
            <Library aria-hidden />
          </Button>
        </HoverTooltip>
        <Textarea
          ref={textareaRef}
          aria-label={label}
          className="field-sizing-fixed min-h-0 flex-1 resize-none overflow-y-auto overscroll-contain rounded-none border-0 bg-transparent px-10 pt-12 pb-10 text-base leading-relaxed shadow-none focus-visible:ring-0"
          onChange={(event) => onChange(event.target.value)}
          placeholder={placeholder}
          value={value}
        />
        <InsertedTextHighlight span={insertedSpan} textareaRef={textareaRef} value={value} />
      </DialogContent>
    </Dialog>
  )
}
