import { useState, type ReactNode } from 'react'
import { ChevronDown, Loader2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { SelectField } from '@mina/ui/components/select-field'
import { NumberStepper } from '../../../components/form/NumberStepper'
import type { WebMessages } from '../../../lib/i18n-messages'

/** Presets and exact values share one control without duplicating every option in each row. */
export function StorageDurationField({ id, label, m, value, onChange, presets = [1, 7, 30, 90, 180, 365],
  min = 1, max = 3650, allowForever = false, disabled = false }: {
  id: string
  label: string
  m: WebMessages
  value: number | 'forever'
  onChange(value: number | 'forever'): void
  presets?: readonly number[]
  min?: number
  max?: number
  allowForever?: boolean
  disabled?: boolean
}) {
  const [custom, setCustom] = useState(false)
  const isCustom = value !== 'forever' && (custom || !presets.includes(value))
  return <fieldset className="m-0 flex min-w-0 flex-wrap items-center gap-2 border-0 p-0" disabled={disabled}>
    <SelectField
      aria-label={m.admin_storage_duration_label({ label })}
      className="w-36"
      disabled={disabled}
      id={`${id}-preset`}
      value={isCustom ? 'custom' : String(value)}
      options={[
        ...presets.filter(days => days >= min && days <= max).map(days => ({ value: String(days), label: m.admin_storage_overage_days({ days }) })),
        ...(allowForever ? [{ value: 'forever', label: m.admin_retention_forever() }] : []),
        { value: 'custom', label: m.admin_storage_duration_custom() },
      ]}
      onValueChange={next => {
        setCustom(next === 'custom')
        if (next !== 'custom') onChange(next === 'forever' ? 'forever' : Number(next))
        else if (value === 'forever') onChange(30)
      }}
    />
    {isCustom ? <NumberStepper ariaLabel={label} className="w-32" id={id}
      min={min} max={max} largeStep={7} suffix={m.admin_storage_overage_days_unit()} value={value}
      onChange={next => onChange(next ?? min)} /> : null}
  </fieldset>
}

export function StorageAdvancedSettings({ title, children }: { title: string; children: ReactNode }) {
  return <Collapsible className="grid gap-3">
    <CollapsibleTrigger asChild>
      <Button className="group w-fit text-muted-foreground" size="sm" variant="ghost">
        <ChevronDown aria-hidden="true" className="transition-transform group-data-[state=open]:rotate-180 motion-reduce:transition-none" />
        {title}
      </Button>
    </CollapsibleTrigger>
    <CollapsibleContent>
      <div className="grid gap-4 rounded-md bg-muted p-4 sm:grid-cols-3">{children}</div>
    </CollapsibleContent>
  </Collapsible>
}

export function StoragePolicySaveBar({ m, dirty, pending, stale, onSave, onReset, children }: {
  m: WebMessages
  dirty: boolean
  pending: boolean
  stale: boolean
  onSave(): void
  onReset(): void
  children?: ReactNode
}) {
  return <div className="grid gap-3">
    {stale ? <div className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-muted px-3 py-2 text-xs leading-5 text-muted-foreground" role="status">
      <span>{m.admin_retention_changed()}</span>
      <Button disabled={pending} onClick={onReset} size="sm" variant="outline">{m.admin_retention_reload()}</Button>
    </div> : null}
    <footer className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
      <div className="grid gap-1 text-xs leading-5 text-muted-foreground" aria-live="polite">
        <span className={dirty ? 'text-foreground' : undefined}>{dirty ? m.admin_storage_unsaved() : m.admin_storage_settings_saved()}</span>
        {children}
      </div>
      <div className="flex items-center gap-2">
        {dirty && !stale ? <Button disabled={pending} onClick={onReset} size="sm" variant="ghost">{m.admin_storage_discard()}</Button> : null}
        <Button disabled={!dirty || pending || stale} onClick={onSave} size="sm">
          {pending ? <Loader2 aria-hidden="true" className="size-4 animate-spin motion-reduce:animate-none" /> : null}
          {m.admin_storage_policy_save()}
        </Button>
      </div>
    </footer>
  </div>
}
