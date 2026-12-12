import { useEffect,useRef } from 'react'
import { Check } from 'lucide-react'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import type { ScriptStepRailItem } from '../domain/session-presentation'

interface StepRailProps {
  items: readonly ScriptStepRailItem[]
  running?: boolean
  onSelect?(step: number): void
  selectedStep?: number | undefined
}

const rowClassName = 'flex min-w-0 flex-none items-center gap-2 rounded-md px-2 py-1 text-xs'
const markClassName = 'grid size-4 flex-none place-items-center rounded-full text-micro tabular-nums'

/**
 * The stage's checkpoints, named. A step is the unit the writer confirms, so
 * the rail says what each one does rather than counting anonymous dots.
 */
export function StepRail({ items, running, onSelect, selectedStep }: StepRailProps) {
  const m = useMessages()
  const currentItemRef = useRef<HTMLDivElement | null>(null)
  const currentStep = items.find((item) => item.state === 'current')?.no

  useEffect(() => {
    currentItemRef.current?.scrollIntoView({ block: 'nearest', inline: 'center' })
  }, [currentStep])

  return (
    <nav
      aria-label={m.script_workbench_steps()}
      className="flex min-w-0 flex-1 flex-nowrap items-center gap-0.5 overflow-x-auto overscroll-x-contain [scrollbar-width:none] [&::-webkit-scrollbar]:hidden"
    >
      {items.map((item) => (
        <div
          aria-current={item.state === 'current' ? 'step' : undefined}
          className={cn(
            rowClassName,
            item.state === 'current' ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground',
          )}
          key={item.no}
          ref={item.state === 'current' ? currentItemRef : undefined}
          title={item.title}
        >
          <span className={cn(
            markClassName,
            item.state === 'done' ? 'bg-foreground text-background'
              : item.state === 'current' ? 'bg-primary text-background' : 'bg-muted text-foreground-quaternary',
            item.state === 'current' && running && 'motion-safe:animate-pulse',
          )}>
            {item.state === 'done' ? <Check aria-hidden="true" className="size-2.5" /> : item.no}
          </span>
          {onSelect ? <button type="button" disabled={item.readable === undefined ? item.state === 'pending' : !item.readable} aria-pressed={selectedStep === item.no} onClick={() => onSelect(item.no)} className={cn('max-w-40 truncate rounded-sm text-left hover:underline focus-visible:ring-2 focus-visible:ring-(--ring-soft) disabled:cursor-default disabled:no-underline', item.state === 'pending' && !item.readable && 'max-lg:hidden')}>{item.title}</button>
            : <span className={cn('max-w-40 truncate', item.state === 'pending' && 'max-lg:hidden')}>{item.title}</span>}
        </div>
      ))}
    </nav>
  )
}
