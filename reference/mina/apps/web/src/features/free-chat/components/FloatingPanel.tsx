import { useLayoutEffect, useRef, type KeyboardEvent, type ReactNode } from 'react'
import { X } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

/**
 * A card that floats beside the conversation (docs/ui-design.md, Chat): opened from a header
 * button, closed by its × or Esc, never a flush full-height rail. It takes focus when it opens and
 * hands it back when it closes. `fit` cards hug their content; the others fill the column.
 */
export function FloatingPanel({ label, title, leading, actions, closeLabel, onClose, fit = false, className, children }: {
  label: string
  title: ReactNode
  leading?: ReactNode | undefined
  actions?: ReactNode
  closeLabel: string
  onClose(): void
  fit?: boolean
  /** The column: its width, and where it floats over the conversation instead of beside it. */
  className?: string
  children: ReactNode
}) {
  const card = useRef<HTMLElement>(null)
  // A layout effect, so the cleanup still finds focus inside the card before it leaves the page.
  useLayoutEffect(() => {
    const origin = document.activeElement
    const element = card.current
    element?.focus({ preventScroll: true })
    return () => {
      if (element?.contains(document.activeElement) && origin instanceof HTMLElement && origin.isConnected) origin.focus({ preventScroll: true })
    }
  }, [])
  // Esc inside a menu, dialog or popover closes that layer first.
  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented) return
    if ((event.target as HTMLElement).closest('[role="menu"], [role="dialog"], [role="listbox"], [data-slot="popover-content"]')) return
    event.preventDefault()
    onClose()
  }
  return <div className={cn('flex min-h-0 flex-none flex-col pt-1 pr-3 pb-3', className)}>
    <section ref={card} tabIndex={-1} role="region" aria-label={label} onKeyDown={onKeyDown}
      className={cn('pointer-events-auto flex min-h-0 flex-col overflow-hidden rounded-md border border-border bg-background shadow-floating outline-none', fit ? 'max-h-full' : 'flex-1')}>
      <FloatingPanelHeader title={title} leading={leading} actions={actions} closeLabel={closeLabel} onClose={onClose} />
      {children}
    </section>
  </div>
}

/** The card's title row; a sheet that shows the same content on a phone reuses it. */
export function FloatingPanelHeader({ title, leading, actions, closeLabel, onClose }: {
  title: ReactNode
  leading?: ReactNode | undefined
  actions?: ReactNode
  closeLabel: string
  onClose(): void
}) {
  return <div className="flex h-11 flex-none items-center gap-1.5 pr-1.5 pl-3">
    {leading}
    <h2 className="min-w-0 flex-1 truncate text-sm font-semibold">{title}</h2>
    {actions}
    <Button aria-label={closeLabel} size="icon-sm" variant="ghost" className="text-muted-foreground" onClick={onClose}><X /></Button>
  </div>
}
