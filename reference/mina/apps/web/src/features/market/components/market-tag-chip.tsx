import type { ComponentProps } from 'react'
import { Check, Plus } from 'lucide-react'

import { cn } from '@mina/ui/lib/utils'

/**
 * A tag as buyers meet it in the market's filter row: quiet text that gains a tonal fill when chosen,
 * so the row reads as one light strip under the kind tabs rather than a line of buttons. The tag
 * manager's preview uses the same chip, so an administrator sees exactly what buyers will.
 */
export function MarketTagChip({ active = false, className, ...props }: ComponentProps<'button'> & { active?: boolean }) {
  return <button type="button" aria-pressed={active} {...props}
    className={cn('inline-flex h-7 shrink-0 items-center rounded-md px-2.5 text-caption whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
      active ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground',
      className)} />
}

/**
 * A tag a seller picks for a listing: a bordered choice with an add mark that turns into a check on a
 * neutral fill once chosen — ink, not blue, so the chosen tags read as part of the form.
 */
export function MarketTagOption({ selected, className, children, ...props }: ComponentProps<'button'> & { selected: boolean }) {
  return <button type="button" role="checkbox" aria-checked={selected} {...props}
    className={cn('inline-flex h-8 shrink-0 items-center gap-1.5 rounded-md border bg-background px-3 text-caption whitespace-nowrap transition-colors focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none disabled:pointer-events-none disabled:opacity-40',
      selected ? 'border-foreground-quaternary bg-accent font-medium text-foreground' : 'border-border text-foreground-secondary hover:bg-accent hover:text-foreground',
      className)}>
    {selected ? <Check aria-hidden="true" className="size-3.5 text-foreground" /> : <Plus aria-hidden="true" className="size-3.5 text-muted-foreground" />}
    {children}
  </button>
}
