import type { ReactNode } from 'react'

import { cn } from '@mina/ui/lib/utils'

import { MarketShelfGeometry, type MarketMark } from './market-geometry'

export interface MarketEmptyStep {
  title: string
  description: string
}

/**
 * The market's empty pages. An empty page is where people learn what the page is for, so it says what
 * will appear, offers the one or two ways to make it appear, and — on pages new to most people — shows
 * how the whole loop works in three numbered steps. No frame around it: the page itself is the frame.
 */
export function MarketEmptyState({ actions, className, compact = false, description, mark, steps, title }: {
  actions?: ReactNode
  className?: string
  /** Inside a section or a step: smaller drawing, less air. */
  compact?: boolean
  description: ReactNode
  mark: MarketMark
  steps?: MarketEmptyStep[]
  title: string
}) {
  return (
    <div className={cn('grid justify-items-center text-center', compact ? 'gap-4 px-4 py-8' : 'gap-5 px-6 py-12 max-md:py-8', className)}>
      <MarketShelfGeometry mark={mark} className={compact ? 'h-20 w-auto' : 'h-28 w-auto'} />
      <div className="grid max-w-md gap-1.5">
        <h2 className="m-0 text-sm font-semibold text-foreground">{title}</h2>
        <p className="m-0 text-caption leading-5 text-pretty text-muted-foreground">{description}</p>
      </div>
      {actions ? <div className="flex flex-wrap items-center justify-center gap-2">{actions}</div> : null}
      {steps?.length ? (
        <ol className="m-0 mt-4 grid w-full max-w-3xl list-none gap-px overflow-hidden rounded-md border border-border-subtle bg-border-subtle p-0 text-left sm:grid-cols-3">
          {steps.map((step, index) => (
            <li key={step.title} className="grid content-start gap-1.5 bg-background px-4 py-3.5">
              <span className="text-micro font-medium text-foreground-quaternary tabular-nums">{String(index + 1).padStart(2, '0')}</span>
              <span className="text-caption font-medium text-foreground">{step.title}</span>
              <span className="text-xs leading-5 text-muted-foreground">{step.description}</span>
            </li>
          ))}
        </ol>
      ) : null}
    </div>
  )
}
