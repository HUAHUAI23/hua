import type { ReactNode } from 'react'
import { Dialog, DialogContent, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'

// One vocabulary for every surface of the method editor, so pages and dialogs
// line up: small muted field labels over 32px controls, semibold section titles,
// and wells (not bordered boxes) for every input, select included.

/** A field's label: small and quiet, so the value under it carries the eye. */
export const fieldLabelClassName = 'text-xs font-medium leading-5 text-muted-foreground'
/** A section's title on a page. */
export const sectionTitleClassName = 'text-sm font-semibold'
/** A select drawn as the same well as inputs and text areas. */
export const wellSelectClassName = 'w-full border-transparent bg-muted hover:bg-accent focus-visible:border-input focus-visible:bg-background'

/** A labelled group whose header carries an action on the right, its text flush with the column edge. */
export function FieldHeader({ action, children, id }: { action?: ReactNode; children: ReactNode; id?: string }) {
  return <div className="flex min-h-6 items-center gap-2">
    <h3 className={cn(fieldLabelClassName, 'flex-1')} id={id}>{children}</h3>
    {action ? <div className="-mr-2 flex flex-none items-center">{action}</div> : null}
  </div>
}

/**
 * The method editor's dialog: a title bar, a scrolling body and a footer bar,
 * each separated by a hairline. Nothing explains itself in a subtitle; the
 * fields carry their own names.
 */
export function MethodDialog({ bodyClassName, children, className, footer, onOpenChange, title }: {
  bodyClassName?: string | undefined
  children: ReactNode
  className?: string | undefined
  footer?: ReactNode
  onOpenChange(open: boolean): void
  title: ReactNode
}) {
  const m = useMessages()
  return <Dialog open onOpenChange={onOpenChange}>
    <DialogContent aria-describedby={undefined} closeLabel={m.help_guide_close()}
      className={cn('flex max-h-[85dvh] flex-col gap-0 overflow-hidden p-0 sm:max-w-xl', className)}>
      <DialogHeader className="shrink-0 border-b border-border px-5 py-3.5 pr-12">
        <DialogTitle className="text-sm font-semibold leading-6">{title}</DialogTitle>
      </DialogHeader>
      <div className={cn('min-h-0 flex-1 overflow-y-auto overscroll-contain px-5 py-4', bodyClassName)}>{children}</div>
      {footer ? <footer className="flex shrink-0 flex-wrap items-center justify-end gap-2 border-t border-border px-5 py-3">{footer}</footer> : null}
    </DialogContent>
  </Dialog>
}
