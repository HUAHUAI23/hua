import { cn } from '@mina/ui/lib/utils'

/**
 * A two- or three-way choice drawn as one muted track with the chosen segment
 * lifted, the way step settings show a mode at a glance and change it in one click.
 * The small size matches 32px controls, so it lines up with inputs and selects in a row.
 */
export function SegmentedChoice<T extends string>({ ariaLabel, className, disabled, onChange, options, size = 'sm', value }: {
  ariaLabel: string
  className?: string | undefined
  disabled?: boolean | undefined
  onChange(value: T): void
  options: ReadonlyArray<{ value: T; label: string; title?: string }>
  size?: 'xs' | 'sm'
  value: T
}) {
  return <div aria-label={ariaLabel} role="radiogroup"
    className={cn('inline-flex w-fit max-w-full flex-none items-center rounded-md bg-muted p-0.5', size === 'xs' ? 'h-6' : 'h-8', className)}>
    {options.map(option => <button
      aria-checked={value === option.value}
      className={cn(
        'inline-flex h-full min-w-0 items-center justify-center truncate rounded-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft) disabled:cursor-not-allowed disabled:opacity-50',
        size === 'xs' ? 'px-1.5 text-micro' : 'px-2.5 text-xs',
        value === option.value ? 'bg-raised font-medium text-foreground shadow-sm' : 'text-muted-foreground hover:text-foreground',
      )}
      disabled={disabled}
      key={option.value}
      onClick={() => { if (option.value !== value) onChange(option.value) }}
      role="radio"
      title={option.title}
      type="button"
    >{option.label}</button>)}
  </div>
}
