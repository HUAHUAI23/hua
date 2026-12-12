import { useRef, type ComponentProps } from 'react'
import { Popover, PopoverAnchor, PopoverContent } from '@mina/ui/components/popover'
import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../../app/i18n-provider'
import { AgentMessageCard } from '../../../workflow-canvas/agent-chat/components/AgentMessageCard'
import { StyleChatComposer } from './StyleChatComposer'
import type { StyleSelection } from './StyleProfileEditor'
import { styleFieldLabels } from './style-labels'

export function StyleSelectionDialog({ open, onOpenChange, selection, mode, onModeChange, disabled, controller, renderMessage, onSend, historyOpen, sessionId }: {
  open: boolean
  onOpenChange(open: boolean): void
  selection: StyleSelection | undefined
  mode: 'discuss' | 'rewrite'
  onModeChange(mode: 'discuss' | 'rewrite'): void
  disabled: boolean
  controller: ComponentProps<typeof AgentMessageCard>['controller']
  renderMessage: ComponentProps<typeof AgentMessageCard>['renderMessage']
  onSend: ComponentProps<typeof StyleChatComposer>['onSend']
  historyOpen: boolean
  sessionId: string | undefined
}) {
  const m = useMessages(), labels = styleFieldLabels(m)
  const contentRef = useRef<HTMLDivElement>(null)
  return <Popover modal={false} open={open && Boolean(selection)} onOpenChange={onOpenChange}>
    <PopoverAnchor asChild><span aria-hidden className="pointer-events-none fixed left-1/2 z-40 size-px" style={{ top: 'max(12px, calc((100dvh - 800px) / 2))' }} /></PopoverAnchor>
    <PopoverContent ref={contentRef} data-testid="style-selection-dialog" aria-label={m.studio_style_selection_title()} align="center" side="bottom" sideOffset={0} collisionPadding={12}
      className="gap-0 overflow-hidden border border-border bg-background p-0 shadow-floating"
      style={{ width: 'min(720px, calc(100vw - 24px))', height: 'min(800px, calc(100dvh - 24px))' }}
      onOpenAutoFocus={event => { event.preventDefault(); contentRef.current?.querySelector('textarea')?.focus() }}
      onCloseAutoFocus={event => event.preventDefault()}
      onInteractOutside={event => event.preventDefault()}
      onEscapeKeyDown={event => { if (historyOpen) event.preventDefault() }}>
      <AgentMessageCard controller={controller} surface="stage" fixedChainKey="style.bind" title={m.studio_style_selection_title()} onClose={() => onOpenChange(false)}
        renderMessage={renderMessage}
        contextBar={selection ? <section data-testid="style-selection-context" className="mx-3 mb-2 rounded-md border border-border bg-muted/20 p-3">
          <p className="mb-2 text-xs font-medium">{labels[selection.field]}</p>
          <blockquote className="max-h-28 overflow-y-auto whitespace-pre-wrap border-l-2 border-border pl-3 text-sm leading-6 text-muted-foreground">{selection.value.slice(selection.start, selection.end)}</blockquote>
          <div className="mt-3 flex flex-wrap items-center gap-1">
            <Button disabled={disabled} size="xs" aria-pressed={mode === 'discuss'} variant={mode === 'discuss' ? 'secondary' : 'ghost'} onClick={() => onModeChange('discuss')}>{m.script_workbench_selection_mode_ask()}</Button>
            <Button disabled={disabled} size="xs" aria-pressed={mode === 'rewrite'} variant={mode === 'rewrite' ? 'secondary' : 'ghost'} onClick={() => onModeChange('rewrite')}>{m.script_workbench_selection_mode_edit()}</Button>
            <span className="ml-auto text-xs text-muted-foreground">{m.studio_style_selection_scope()}</span>
          </div>
        </section> : null}
        emptyState={<p className="text-sm leading-6 text-muted-foreground">{m.studio_style_selection_hint()}</p>}
        composer={<StyleChatComposer key={sessionId} allowAttachments disabled={disabled || !controller.activeThread || !selection || selection.end <= selection.start} onSend={onSend} />} />
    </PopoverContent>
  </Popover>
}
