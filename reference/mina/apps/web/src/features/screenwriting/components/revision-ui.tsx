import type { ComponentProps, ReactNode } from 'react'
import { Loader2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

/**
 * The visual vocabulary of revision and sync (docs/design/script-revision-sync §6.5).
 * One dot language for state everywhere, quiet text for secondary actions, and at
 * most one ink action per line. Icons stay with icon-only controls.
 */
export type StatusTone = 'adopted' | 'draft' | 'empty' | 'attention' | 'failed'

/** Solid ink: settled. Ring: written, not settled. Faint: nothing yet. Warm: needs you. */
export function StatusDot({ tone, label, className }: { tone: StatusTone; label?: string | undefined; className?: string }) {
  return <span {...(label ? { role: 'img', 'aria-label': label, title: label } : { 'aria-hidden': true })}
    className={cn('inline-block size-1.5 flex-none rounded-full', {
      adopted: 'bg-foreground-secondary',
      draft: 'border border-foreground-quaternary',
      empty: 'bg-border',
      attention: 'bg-warning',
      failed: 'bg-destructive',
    }[tone], className)} />
}

/** A secondary action: text only, muted until hovered. */
export function QuietAction({ className, ...props }: ComponentProps<typeof Button>) {
  return <Button size="sm" variant="ghost" className={cn('px-2 font-normal text-muted-foreground hover:text-foreground', className)} {...props} />
}

/** The one decision of a line, in ink; shows progress in place of its label's lead. */
export function PrimaryAction({ pending, children, ...props }: ComponentProps<typeof Button> & { pending?: boolean }) {
  return <Button size="sm" className="px-3" {...props}>{pending ? <Loader2 aria-hidden="true" className="size-3.5 motion-safe:animate-spin" /> : null}{children}</Button>
}

/** A state line under the manuscript header: dot, what is true, what it means, then the actions. */
export function NoticeLine({ tone, title, detail, children, ...props }: { tone: StatusTone; title: string; detail: string; children: ReactNode } & ComponentProps<'div'>) {
  return <div className="flex min-h-10 min-w-0 flex-wrap items-center gap-x-4 gap-y-1 border-b border-border px-4 py-1" {...props}>
    <p className="m-0 flex min-w-0 flex-1 basis-60 items-center gap-2.5 text-xs" title={`${title} — ${detail}`}>
      <StatusDot tone={tone} />
      <span className="min-w-0 truncate"><span className="font-medium text-foreground">{title}</span>
        <span className="text-muted-foreground"> — {detail}</span></span>
    </p>
    <div className="ml-auto flex min-w-0 flex-wrap items-center justify-end gap-0.5">{children}</div>
  </div>
}
