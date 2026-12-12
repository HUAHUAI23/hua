import { useEffect, useState, type ReactNode } from 'react'
import { SlidersHorizontal } from 'lucide-react'

import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { cn } from '@mina/ui/lib/utils'

/**
 * Every administration list filters the same way, on one line: search first, then the filters as
 * compact chips, rarely used ones folded behind "more", and a reset that appears only once something
 * is narrowed. Page actions (create, export) sit at the far right of the same line.
 */
export function AdminFilterBar({ search, children, more, moreLabel, moreActive = 0, active, onReset, resetLabel, actions }: {
  search?: ReactNode
  children?: ReactNode
  /** Filters most searches never need, shown on a second line on request. */
  more?: ReactNode
  moreLabel?: string
  /** How many of the folded filters are set, so a folded filter is never forgotten. */
  moreActive?: number
  active: boolean
  onReset(): void
  resetLabel: string
  actions?: ReactNode
}) {
  const [open, setOpen] = useState(moreActive > 0)
  // A folded filter set from elsewhere (a click on a chart, a deep link) opens the row, so it is never hidden.
  useEffect(() => { if (moreActive > 0) setOpen(true) }, [moreActive])
  return <section className="grid gap-2 border-b border-border px-3 py-2.5">
    <div className="flex flex-wrap items-center gap-2">
      {search}
      {children}
      {more ? <Button type="button" size="sm" variant="ghost" aria-expanded={open} onClick={() => setOpen(value => !value)}
        className={cn('h-8 gap-1.5 text-xs', (open || moreActive > 0) ? 'text-foreground' : 'text-muted-foreground')}>
        <SlidersHorizontal aria-hidden="true" className="size-3.5" />{moreLabel}
        {moreActive > 0 ? <span className="rounded-sm bg-foreground px-1 text-micro leading-4 text-background tabular-nums">{moreActive}</span> : null}
      </Button> : null}
      {active ? <Button type="button" size="sm" variant="ghost" className="h-8 text-xs text-muted-foreground hover:text-foreground" onClick={onReset}>{resetLabel}</Button> : null}
      {actions ? <div className="ml-auto flex items-center gap-2">{actions}</div> : null}
    </div>
    {more && open ? <div className="flex flex-wrap items-center gap-2">{more}</div> : null}
  </section>
}

/** A small text filter whose name sits inside the field, matching the filter chips beside it. */
export function AdminFilterInput({ label, value, onChange, placeholder, numeric = false, className }: {
  label: string
  value: string
  onChange(value: string): void
  placeholder?: string
  numeric?: boolean
  className?: string
}) {
  return <label className={cn('relative flex h-8 w-44 items-center', className)}>
    <span className="pointer-events-none absolute left-2.5 text-xs text-muted-foreground">{label}</span>
    <Input aria-label={label} className="h-8 pl-[calc(0.625rem+var(--label-width,3.5em))] text-xs tabular-nums" style={{ ['--label-width' as string]: `${label.length + 0.75}em` }}
      {...(numeric ? { inputMode: 'decimal' as const, min: 0, type: 'number' } : {})}
      onChange={(event) => onChange(event.target.value)} placeholder={placeholder} value={value} />
  </label>
}
