import { useState, type ReactNode } from 'react'
import { Check, ChevronRight, Copy } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { copyTextToClipboard } from '../../../lib/clipboard'

/**
 * The building blocks of every administration detail sheet, so a user, a task and an order read
 * alike: who or what it is up top, the few numbers that matter in one strip, facts in a quiet grid,
 * history folded until asked for, and raw identifiers last, each one a click away from the clipboard.
 */

/**
 * A row of headline figures, divided by hairlines. A figure may carry the one place to go for more
 * (the ledger behind a balance, the console behind a storage bar), as a quiet link under it.
 */
export function DetailStats({ items }: { items: Array<{ label: string; value: ReactNode; tone?: 'warning' | 'destructive' | undefined; action?: { label: string; onClick(): void } | undefined }> }) {
  return <dl className="m-0 grid border-b border-border" style={{ gridTemplateColumns: `repeat(${items.length}, minmax(0, 1fr))` }}>
    {items.map((item, index) => <div key={item.label} className={cn('grid min-w-0 content-start gap-1 px-5 py-3.5', index > 0 && 'border-l border-border')}>
      <dt className="text-xs text-muted-foreground">{item.label}</dt>
      <dd className={cn('m-0 truncate text-base font-semibold tabular-nums',
        item.tone === 'warning' ? 'text-warning' : item.tone === 'destructive' ? 'text-destructive' : 'text-foreground')}>{item.value}</dd>
      {item.action ? <button type="button" onClick={item.action.onClick}
        className="group flex w-fit items-center gap-0.5 rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
        {item.action.label}<ChevronRight aria-hidden="true" className="size-3 transition-transform group-hover:translate-x-0.5" />
      </button> : null}
    </div>)}
  </dl>
}

/** Plain facts as a two-column grid: label above value, nothing louder than the value itself. */
export function DetailFacts({ items }: { items: Array<{ label: string; value: ReactNode; wide?: boolean }> }) {
  return <dl className="m-0 grid grid-cols-2 gap-x-6 gap-y-3">
    {items.map(item => <div key={item.label} className={cn('grid min-w-0 gap-0.5', item.wide && 'col-span-2')}>
      <dt className="text-xs text-muted-foreground">{item.label}</dt>
      <dd className="m-0 min-w-0 text-caption break-words text-foreground tabular-nums">{item.value ?? '—'}</dd>
    </div>)}
  </dl>
}

/**
 * A titled block. `collapsible` folds it (history, raw data) behind its title, with the count of
 * what is inside so the reader knows whether opening it is worth it.
 */
export function DetailSection({ title, count, collapsible = false, defaultOpen = false, action, children }: {
  title: string
  count?: number | undefined
  collapsible?: boolean
  defaultOpen?: boolean
  action?: ReactNode
  children: ReactNode
}) {
  const [open, setOpen] = useState(defaultOpen)
  if (!collapsible) {
    return <section className="grid gap-3 px-5 py-4">
      <div className="flex items-center justify-between gap-3">
        <h3 className="m-0 text-xs font-medium text-foreground-secondary">{title}</h3>
        {action}
      </div>
      {children}
    </section>
  }
  return <Collapsible open={open} onOpenChange={setOpen} className="px-3 py-1">
    <CollapsibleTrigger className="group flex h-10 w-full items-center gap-1.5 rounded-md px-2 text-left text-xs font-medium text-foreground-secondary transition-colors hover:bg-accent hover:text-foreground">
      <ChevronRight aria-hidden="true" className="size-3.5 text-muted-foreground transition-transform group-data-[state=open]:rotate-90" />
      {title}
      {count !== undefined ? <span className="ml-auto font-normal tabular-nums text-muted-foreground">{count}</span> : null}
    </CollapsibleTrigger>
    <CollapsibleContent className="px-2 pb-3">{children}</CollapsibleContent>
  </Collapsible>
}

/** One raw identifier with a copy button: kept out of the way, but never retyped by hand. */
export function DetailIdentifier({ label, value }: { label: string; value: string | undefined }) {
  const m = useMessages()
  const [copied, setCopied] = useState(false)
  if (!value) return null
  return <div className="flex min-w-0 items-center gap-3 py-1">
    <span className="w-20 shrink-0 text-xs text-muted-foreground">{label}</span>
    <span className="min-w-0 flex-1 truncate font-mono text-xs text-foreground-secondary" title={value}>{value}</span>
    <Button aria-label={m.admin_detail_copy({ label })} size="icon-xs" type="button" variant="ghost" onClick={() => {
      void copyTextToClipboard(value).then(() => { setCopied(true); setTimeout(() => setCopied(false), 1400) }, () => toast.error(m.growth_invite_copy_failed()))
    }}>{copied ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}</Button>
  </div>
}

/** One line of a history list: what happened, where, and when — the when pushed right. */
export function DetailHistoryRow({ primary, secondary, meta, tone }: { primary: ReactNode; secondary?: ReactNode; meta?: ReactNode; tone?: 'live' | undefined }) {
  return <div className="grid gap-0.5 border-b border-border-subtle py-2 last:border-0">
    <div className="flex items-baseline justify-between gap-3">
      <span className="min-w-0 truncate text-caption text-foreground">{primary}</span>
      {meta ? <span className={cn('shrink-0 text-xs tabular-nums', tone === 'live' ? 'text-success' : 'text-muted-foreground')}>{meta}</span> : null}
    </div>
    {secondary ? <span className="truncate text-xs text-muted-foreground">{secondary}</span> : null}
  </div>
}
