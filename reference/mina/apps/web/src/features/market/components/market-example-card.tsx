import { useLayoutEffect, useRef, useState, type ReactNode } from 'react'
import type { MarketExample } from '@mina/contracts/modules/market'
import { ChevronDown } from 'lucide-react'

import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { MarketMarkdown } from './market-markdown'

/**
 * One example as a reader scans it: what was asked, then what the package produced, each under a
 * quiet label. Long text is cut to a few lines with a way to read the rest, so three examples never
 * turn a page into a wall.
 */
export function MarketExampleCard({ example, index }: { example: MarketExample; index: number }) {
  const { messages: m } = useI18n()
  return <article className="overflow-hidden rounded-md border border-border">
    <header className="flex items-center justify-between border-b border-border px-4 py-2">
      <span className="text-xs font-medium text-foreground-secondary">{m.market_editor_example_number({ no: index + 1 })}</span>
    </header>
    <section className="grid gap-1.5 bg-surface-container-low px-4 py-3">
      <span className="text-xs text-muted-foreground">{m.market_editor_example_input()}</span>
      <Clamped lines="max-h-24"><p className="m-0 text-caption leading-6 whitespace-pre-wrap text-foreground">{example.input}</p></Clamped>
    </section>
    <section className="grid gap-1.5 border-t border-border px-4 py-3">
      <span className="text-xs text-muted-foreground">{m.market_editor_example_output()}</span>
      <Clamped lines="max-h-60"><MarketMarkdown className="text-caption leading-6">{example.output}</MarketMarkdown></Clamped>
    </section>
  </article>
}

/** Cuts content to a height and offers the rest only when there is more to read. */
function Clamped({ children, lines }: { children: ReactNode; lines: string }) {
  const { messages: m } = useI18n()
  const ref = useRef<HTMLDivElement>(null)
  const [open, setOpen] = useState(false)
  const [overflows, setOverflows] = useState(false)
  // Measured only while clamped: opened, the content always fits and the toggle must stay.
  useLayoutEffect(() => {
    const node = ref.current
    if (node && !open) setOverflows(node.scrollHeight > node.clientHeight + 1)
  })
  return <div className="grid gap-1">
    <div ref={ref} className={cn('min-w-0 overflow-hidden', !open && lines)}>{children}</div>
    {overflows ? <button type="button" onClick={() => setOpen(value => !value)}
      className="flex w-fit items-center gap-1 rounded-sm text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
      {open ? m.market_collapse() : m.market_expand()}<ChevronDown aria-hidden="true" className={cn('size-3.5 transition-transform', open && 'rotate-180')} />
    </button> : null}
  </div>
}
