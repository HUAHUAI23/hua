import type { ComponentType } from 'react'
import { Check, ChevronDown } from 'lucide-react'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'

const triggerClassName = 'group flex items-center gap-1.5 rounded-md px-2.5 py-1.5 text-sm font-medium text-foreground transition-colors hover:bg-accent focus:outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft)'
const contentClassName = 'min-w-32 rounded-md bg-surface-container-lowest p-1.5 text-foreground shadow-floating'
const itemClassName = 'relative mb-0.5 flex cursor-pointer items-center rounded-md py-2 pr-8 pl-2.5 text-caption last:mb-0 hover:bg-accent'

interface ToolbarChoiceFieldProps {
  ariaLabel: string
  icon: ComponentType<{ className?: string; 'aria-hidden'?: boolean }>
  onChange(value: string): void
  options: readonly { label: string; value: string }[]
  value: unknown
}

/**
 * A single-choice toolbar control drawn like the frame and count triggers: icon, current value,
 * chevron, no filled well. The icon carries what the value means, so the trigger stays one word.
 */
export function ToolbarChoiceField({ ariaLabel, icon: Icon, onChange, options, value }: ToolbarChoiceFieldProps) {
  const selected = options.find((option) => option.value === value)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger aria-label={ariaLabel} className={triggerClassName}>
        <Icon aria-hidden className="size-4 shrink-0 text-foreground-secondary" />
        <span>{selected?.label ?? String(value ?? '')}</span>
        <ChevronDown aria-hidden className="size-3.5 text-muted-foreground" />
      </DropdownMenuTrigger>
      <DropdownMenuContent align="center" className={contentClassName} sideOffset={12}>
        <div className="px-2.5 pt-1 pb-1.5 text-micro font-medium text-muted-foreground">{ariaLabel}</div>
        {options.map((option) => (
          <DropdownMenuItem className={itemClassName} key={option.value} onClick={() => onChange(option.value)}>
            <span>{option.label}</span>
            {option.value === value ? <Check aria-hidden className="absolute right-2.5 size-3.5" /> : null}
          </DropdownMenuItem>
        ))}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}
