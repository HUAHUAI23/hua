import { useId, type ComponentType } from 'react'
import { Label } from '@mina/ui/components/label'
import { Switch } from '@mina/ui/components/switch'
import { cn } from '@mina/ui/lib/utils'

/** A compact, consistently labelled switch used inside generation-default editors. */
export function SettingsToggleCard({
  checked,
  description,
  disabled = false,
  className,
  icon: Icon,
  label,
  onCheckedChange,
}: {
  checked: boolean
  description: string
  disabled?: boolean
  className?: string
  icon: ComponentType<{ 'aria-hidden'?: boolean; className?: string }>
  label: string
  onCheckedChange(checked: boolean): void
}) {
  const id = useId()
  const descriptionId = `${id}-description`

  return (
    <div className={cn('flex min-w-0 items-center gap-3 border-t border-border px-1 py-3 first:border-t-0', className)}>
      <span aria-hidden="true" className="grid size-8 shrink-0 place-items-center rounded-md bg-muted/60 text-foreground-secondary">
        <Icon className="size-4" />
      </span>
      <div className="grid min-w-0 flex-1 gap-0.5">
        <Label className="cursor-pointer text-sm font-medium leading-5" htmlFor={id}>{label}</Label>
        <p className="m-0 text-xs leading-4 text-muted-foreground" id={descriptionId}>{description}</p>
      </div>
      <Switch
        aria-describedby={descriptionId}
        aria-label={label}
        checked={checked}
        className="ml-1"
        disabled={disabled}
        id={id}
        onCheckedChange={(next) => onCheckedChange(next === true)}
      />
    </div>
  )
}
