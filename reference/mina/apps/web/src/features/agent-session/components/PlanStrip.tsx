import { useState, type ReactNode } from 'react'
import { Check, ChevronRight, Minus } from 'lucide-react'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { useSessionController } from './session-context'

/**
 * The agent's own plan, always in view above the composer: where the work is and what is left.
 * One line; expands to the full list.
 */
export function PlanStrip({ trailing }: { trailing?: ReactNode }) {
  const m = useMessages()
  const items = useSessionController().session?.planItems ?? []
  const [open, setOpen] = useState(false)
  if (!items.length) return trailing ? <div className="flex min-h-7 items-center justify-end px-1 text-xs text-muted-foreground">{trailing}</div> : null
  const done = items.filter(item => item.status === 'done' || item.status === 'skipped').length
  const active = items.find(item => item.status === 'active') ?? items.find(item => item.status === 'pending')
  return <div className="grid min-w-0 gap-1 text-xs text-muted-foreground">
    <div className="flex min-w-0 items-center gap-3">
      <button type="button" aria-expanded={open} onClick={() => setOpen(value => !value)}
        className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-md px-1 text-left hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
        <ChevronRight aria-hidden="true" className={cn('size-3 flex-none transition-transform motion-reduce:transition-none', open && 'rotate-90')} />
        <span className="flex-none tabular-nums">{m.agent_plan_progress({ done, total: items.length })}</span>
        {active ? <span className="min-w-0 truncate text-foreground-secondary">{active.title}</span> : null}
      </button>
      {trailing ? <div className="flex flex-none items-center pr-1">{trailing}</div> : null}
    </div>
    {open ? <ol className="m-0 grid list-none gap-1 py-0.5 pr-1 pl-5">
      {items.map(item => <li key={item.id} className={cn('flex min-w-0 items-center gap-2', item.status === 'active' && 'text-foreground')}>
        {item.status === 'done' ? <Check aria-hidden="true" className="size-3 flex-none" />
          : item.status === 'skipped' ? <Minus aria-hidden="true" className="size-3 flex-none" />
            : <span aria-hidden="true" className={cn('mx-0.5 size-2 flex-none rounded-full border border-border', item.status === 'active' && 'border-foreground bg-foreground')} />}
        <span className={cn('min-w-0 truncate', item.status === 'skipped' && 'line-through')}>{item.title}</span>
      </li>)}
    </ol> : null}
  </div>
}
