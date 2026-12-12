import type { ReactNode } from 'react'

import { cn } from '@mina/ui/lib/utils'

/**
 * A titled group of settings: one line saying what the group is for, then its rows in a single
 * hairline card. Every account settings page reads the same way, so a newcomer learns it once.
 */
export function SettingsSection({ title, description, action, children, className }: {
  title: ReactNode
  description?: ReactNode
  action?: ReactNode
  children: ReactNode
  className?: string
}) {
  return <section className={cn('grid min-w-0 gap-3', className)}>
    <header className="flex flex-wrap items-end justify-between gap-3">
      <div className="grid min-w-0 gap-1">
        <h2 className="m-0 text-sm font-semibold text-foreground">{title}</h2>
        {description ? <p className="m-0 max-w-2xl text-xs leading-5 text-muted-foreground">{description}</p> : null}
      </div>
      {action}
    </header>
    {/* Rows lay out by the card's own width: two columns where there is room, stacked in a narrow sheet. */}
    <div className="@container min-w-0 divide-y divide-border rounded-md border border-border">{children}</div>
  </section>
}

/**
 * One setting: what it is and why on the left, the control on the right. `stacked` puts a wide
 * control (a text area, a list) under its words instead.
 */
export function SettingsRow({ label, description, children, stacked = false, inlineControl = false, className }: {
  label: ReactNode
  description?: ReactNode
  children: ReactNode
  stacked?: boolean
  /** Keep a compact control (for example a switch) at the row's right edge at every width. */
  inlineControl?: boolean
  className?: string
}) {
  return <div className={cn('grid gap-x-8 gap-y-3 px-4 py-3.5',
    inlineControl
      ? 'grid-cols-[minmax(0,1fr)_auto] items-center gap-x-4'
      : !stacked && '@2xl:grid-cols-[minmax(0,1fr)_minmax(0,20rem)] @2xl:items-center', className)}>
    <div className="grid min-w-0 gap-0.5">
      <span className="text-sm text-foreground">{label}</span>
      {description ? <span className="text-xs leading-5 text-muted-foreground">{description}</span> : null}
    </div>
    <div className={cn('min-w-0', inlineControl && 'flex justify-end', !stacked && '@2xl:flex @2xl:justify-end')}>{children}</div>
  </div>
}
