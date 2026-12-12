import { PasswordInput } from '@mina/ui/components/password-input'
import { Children, cloneElement, isValidElement, useId, useState, type ReactElement, type PropsWithChildren } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../app/i18n-provider'
import { ModelChoicePicker, type ModelChoice } from './model-choice-picker'

export function ConnectionField({ label, hint, children }: PropsWithChildren<{ label: string; hint?: string }>) {
  const id = useId()
  const controls = Children.toArray(children)
  return <div className="grid min-w-0 content-start gap-1.5 text-sm font-medium"><label htmlFor={id}>{label}</label>{controls.map((child, index) => index === 0 && isValidElement(child) ? cloneElement(child as ReactElement<{ id: string; 'aria-describedby'?: string }>, { id, ...(hint ? { 'aria-describedby': `${id}-hint` } : {}) }) : child)}{hint ? <span id={`${id}-hint`} className="text-xs font-normal leading-5 text-muted-foreground">{hint}</span> : null}</div>
}
export function SecretField({ value, onChange, required = false, placeholder, id, 'aria-describedby': describedBy }: { value: string; onChange(value: string): void; required?: boolean; placeholder?: string; id?: string; 'aria-describedby'?: string }) {
  const m = useMessages(); const [visible, setVisible] = useState(false)
  return <PasswordInput id={id} aria-describedby={describedBy} aria-label={m.ai_credentials_api_key()} visible={visible} onVisibleChange={setVisible}
    toggleLabel={visible ? m.auth_hide_password() : m.auth_show_password()} autoComplete="new-password" autoCapitalize="none" spellCheck={false}
    className="h-8 font-mono text-sm" required={required} minLength={8} maxLength={2048} value={value} onChange={event => onChange(event.target.value)} {...(placeholder ? { placeholder } : {})} />
}
export type MappingRow = { key: string; value: string }
export const mappingRows = (value: Record<string, string>): MappingRow[] => Object.entries(value).map(([key, value]) => ({ key, value }))
export function mappingRecord(rows: MappingRow[]): Record<string, string> | undefined {
  const keys = rows.map(row => row.key.trim())
  if (keys.some(key => !key) || new Set(keys).size !== keys.length) return undefined
  return Object.fromEntries(rows.map(row => [row.key.trim(), row.value.trim()]))
}
/**
 * Key → value rows. With `keyOptions`, the key is chosen from the platform's own models by name
 * (custom ids still allowed); the value stays free text because it names the upstream's model,
 * key or deployment, which only the user knows.
 */
export function MappingFields({ rows, onChange, secret = false, keyOptions, valuePlaceholder }: {
  rows: MappingRow[]; onChange(rows: MappingRow[]): void; secret?: boolean
  keyOptions?: readonly ModelChoice[]; valuePlaceholder?: string
}) {
  const m = useMessages()
  const update = (index: number, patch: Partial<MappingRow>) => onChange(rows.map((item, i) => i === index ? { ...item, ...patch } : item))
  const valueLabel = secret ? m.ai_credentials_api_key() : valuePlaceholder ?? m.system_map_value()
  return <div className="grid gap-2">{rows.map((row, index) => <div className="grid grid-cols-[minmax(0,1fr)_minmax(0,1fr)_auto] items-start gap-2" key={index}>
    {keyOptions
      ? <ModelChoicePicker allowCustom clearable={false} label={`${m.ai_mapping_platform_model()} ${index + 1}`} emptyLabel={m.ai_mapping_pick_model()}
          options={keyOptions.filter(option => option.value === row.key || !rows.some(other => other.key === option.value))}
          value={row.key ? [row.key] : []} onChange={next => update(index, { key: next[0] ?? '' })} />
      : <Input aria-label={`${m.system_map_model()} ${index + 1}`} placeholder={m.system_map_model()} value={row.key} required maxLength={300} onChange={event => update(index, { key: event.target.value })} />}
    <Input aria-label={`${valueLabel} ${index + 1}`} placeholder={secret ? m.system_secret_keep() : valueLabel} type={secret ? 'password' : 'text'} autoComplete="new-password" value={row.value} required={!secret} maxLength={secret ? 2048 : 300} className={cn('h-8', !secret && 'font-mono')} onChange={event => update(index, { value: event.target.value })} />
    <Button type="button" variant="ghost" size="icon" className="size-8" aria-label={`${m.system_remove_row()} ${index + 1}`} onClick={() => onChange(rows.filter((_, i) => i !== index))}><Trash2 size={15} /></Button>
  </div>)}<Button type="button" variant="outline" className="h-8 w-fit" disabled={rows.length >= 32} onClick={() => onChange([...rows, { key: '', value: '' }])}><Plus size={14} />{m.system_add_row()}</Button></div>
}
