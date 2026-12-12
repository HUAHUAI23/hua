import { useEffect, useId, useRef, useState } from 'react'
import type { TaskModelField } from '@mina/contracts/modules/tasks/model-catalog'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { useMessages } from '../../../app/i18n-provider'
import { durationChoices } from '../domain/duration-options'

export function DurationPicker({ field, value, disabled, onChange, compact = false }: {
  field: TaskModelField | undefined
  value: number
  disabled: boolean
  onChange(value: number): void
  /** Inside a settings row, whose words already name and explain the field. */
  compact?: boolean
}) {
  const m = useMessages()
  const id = useId()
  const inputRef = useRef<HTMLInputElement>(null)
  const choices = durationChoices(field)
  const [text, setText] = useState(String(value))
  const [custom, setCustom] = useState(!choices.presets.includes(value))
  const [invalid, setInvalid] = useState(false)
  useEffect(() => { setText(String(value)); setInvalid(false) }, [value])
  const commit = () => {
    const seconds = Number(text)
    if (!text.trim() || !choices.accepts(seconds)) { setInvalid(true); return }
    setInvalid(false)
    setText(String(seconds))
    setCustom(!choices.presets.includes(seconds))
    onChange(seconds)
  }
  return <fieldset disabled={disabled} className="grid min-w-0 content-start gap-1.5">
    <legend className={compact ? 'sr-only' : 'mb-1.5 text-xs font-medium text-foreground-secondary'}>{m.agent_settings_default_duration()}</legend>
    <div className="flex flex-wrap gap-1" role="group" aria-label={m.agent_settings_default_duration()}>
      {choices.presets.map(seconds => <Button key={seconds} type="button" size="sm" variant={!custom && value === seconds ? 'secondary' : 'outline'}
        aria-pressed={!custom && value === seconds} aria-label={m.agent_settings_duration_seconds({ seconds })}
        onClick={() => { setText(String(seconds)); setInvalid(false); setCustom(false); onChange(seconds) }}>{seconds}</Button>)}
      {choices.custom ? <Button type="button" size="sm" variant={custom ? 'secondary' : 'outline'} aria-pressed={custom}
        onClick={() => { setCustom(true); requestAnimationFrame(() => { inputRef.current?.focus(); inputRef.current?.select() }) }}>{m.agent_settings_duration_custom()}</Button> : null}
    </div>
    {custom && choices.custom ? <Input ref={inputRef} aria-label={m.agent_settings_default_duration()} aria-describedby={`${id}-hint${invalid ? ` ${id}-error` : ''}`}
      aria-invalid={invalid} type="number" inputMode="numeric" min={choices.min} max={choices.max} step={choices.step} value={text}
      onChange={event => { setText(event.target.value); setInvalid(false) }} onBlur={commit}
      onKeyDown={event => {
        if (event.key === 'Enter') { event.preventDefault(); commit() }
        if (event.key === 'Escape') { setText(String(value)); setInvalid(false); setCustom(!choices.presets.includes(value)) }
      }} /> : null}
    {choices.custom && (!compact || custom) ? <p id={`${id}-hint`} className="m-0 text-xs font-normal text-muted-foreground">{m.agent_settings_duration_range({ min: choices.min, max: choices.max })}</p> : null}
    {invalid ? <p id={`${id}-error`} className="m-0 text-xs text-destructive" role="alert">{m.agent_settings_duration_invalid({ min: choices.min, max: choices.max })}</p> : null}
    {compact ? null : <p className="m-0 text-xs font-normal leading-5 text-muted-foreground">{m.agent_settings_duration_hint()}</p>}
  </fieldset>
}
