import { Search, X } from 'lucide-react'

import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from '@mina/ui/components/select'
import { cn } from '@mina/ui/lib/utils'

import { allFilterValue } from '../domain/admin-user-domain'

interface AdminFilterSelectProps {
  /** Omit to make the control a required choice, such as a sort order. */
  allLabel?: string | undefined
  label: string
  onChange(value: string): void
  options: Array<{ label: string; value: string }>
  value: string
}

/**
 * One filter as a compact chip, its name inside the trigger ("角色 全部"), so a whole filter bar
 * fits on one line. A chip that narrows the list reads darker than one left on "all".
 */
export function AdminFilterSelect({
  allLabel,
  label,
  onChange,
  options,
  value,
}: AdminFilterSelectProps) {
  const narrowed = Boolean(allLabel) && Boolean(value) && value !== allFilterValue
  return (
    <Select onValueChange={onChange} value={value || allFilterValue}>
      <SelectTrigger aria-label={label} size="sm"
        className={cn('h-8 w-auto gap-1.5 rounded-md border-transparent px-2.5 text-xs shadow-none focus-visible:ring-2 focus-visible:ring-(--ring-soft)',
          narrowed ? 'bg-accent text-foreground' : 'bg-muted text-foreground-secondary hover:bg-accent')}>
        <span className="text-muted-foreground">{label}</span>
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="start" className="min-w-40 p-1" position="popper">
        {allLabel ? (
          <SelectItem className="h-8 px-2 text-sm font-normal focus:bg-accent" value={allFilterValue}>
            {allLabel}
          </SelectItem>
        ) : null}
        {options.map((option) => (
          <SelectItem className="h-8 px-2 text-sm font-normal focus:bg-accent" key={option.value} value={option.value}>
            {option.label}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  )
}

/** The search box that leads every administration filter bar, with a way to clear it. */
export function AdminSearchInput({ value, placeholder, clearLabel, onChange, className }: {
  value: string
  placeholder: string
  clearLabel: string
  onChange(value: string): void
  className?: string
}) {
  return (
    <div className={cn('relative min-w-0 flex-1 basis-64', className)}>
      <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
      <Input aria-label={placeholder} className="h-8 pr-8 pl-8 text-sm" onChange={(event) => onChange(event.target.value)} placeholder={placeholder} value={value} />
      {value ? <Button aria-label={clearLabel} className="absolute top-1/2 right-1 -translate-y-1/2" onClick={() => onChange('')} size="icon-xs" type="button" variant="ghost">
        <X aria-hidden="true" />
      </Button> : null}
    </div>
  )
}
