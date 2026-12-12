import type { ReactNode } from 'react'
import { cn } from '@mina/ui/lib/utils'

export interface PanelEmptyStep {
  icon: ReactNode
  text: string
}

/**
 * The empty state of a free chat surface: a small flat illustration, what is missing, and — where
 * the way forward is not obvious — the two or three steps that fill it, so nobody has to guess.
 */
export function PanelEmpty({ icon, title, description, steps, action, className }: {
  icon: ReactNode
  title: string
  description?: string | undefined
  steps?: readonly PanelEmptyStep[] | undefined
  action?: ReactNode
  className?: string
}) {
  return <div className={cn('grid justify-items-center gap-4 px-6 py-10 text-center', className)}>
    <div className="grid justify-items-center gap-2">
      <SheetStack icon={icon} />
      <p className="text-sm font-medium text-foreground">{title}</p>
      {description ? <p className="max-w-72 text-xs leading-5 text-balance text-muted-foreground">{description}</p> : null}
    </div>
    {steps?.length ? <ol className="grid w-full max-w-72 gap-1 text-left">
      {/* Steps hang on one hairline, so they read as a sequence rather than a list of tips. */}
      {steps.map((step, index) => <li key={step.text} className="relative flex min-h-8 items-center gap-2.5 text-xs leading-5 text-foreground-secondary not-last:before:absolute not-last:before:top-7 not-last:before:left-3 not-last:before:h-3 not-last:before:w-px not-last:before:bg-border">
        <span aria-hidden="true" className="grid size-6 flex-none place-items-center rounded-sm border border-border bg-background text-muted-foreground [&_svg]:size-3.5">{step.icon}</span>
        <span className="sr-only">{index + 1}. </span><span className="min-w-0">{step.text}</span>
      </li>)}
    </ol> : null}
    {action}
  </div>
}

/**
 * Three aligned, offset sheets on solid tokens (docs/ui-design.md: the group-cover motif) — no
 * tilt, gradient or glow. The front sheet carries the surface's icon over two placeholder lines.
 */
function SheetStack({ icon }: { icon: ReactNode }) {
  return <span aria-hidden="true" className="relative mb-2 block h-[4.5rem] w-24">
    <span className="absolute top-0 left-6 h-14 w-16 rounded-md border border-border-subtle bg-muted" />
    <span className="absolute top-2 left-3 h-14 w-16 rounded-md border border-border bg-sidebar" />
    <span className="absolute top-4 left-0 grid h-14 w-16 content-start gap-1.5 rounded-md border border-border bg-background p-2 text-muted-foreground [&_svg]:size-4">
      {icon}
      <span className="mt-0.5 h-1 w-9 rounded-full bg-muted" />
      <span className="h-1 w-6 rounded-full bg-muted" />
    </span>
  </span>
}
