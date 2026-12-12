import { useState, type ReactNode } from 'react'

import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../app/i18n-provider'
import { DurationField, formatDurationText } from './DurationField'
import { NumberStepper } from './NumberStepper'

export interface NumberPreset {
  value: number
  label: string
}

interface PresetNumberFieldProps {
  ariaLabel: string
  id?: string | undefined
  'aria-describedby'?: string | undefined
  value: number | undefined
  onChange(value: number | undefined): void
  presets: readonly NumberPreset[]
  /**
   * The label of "no value": the field stays optional and the system decides. Absent, the field
   * always holds a number.
   */
  unsetLabel?: string
  min: number
  max: number
  step?: number
  largeStep?: number
  suffix?: string
  /** What the custom stepper starts from when the author leaves the presets. */
  customStart?: number
  /** Replaces the plain stepper for values that read better split up, such as durations. */
  renderCustom?(value: number, onChange: (value: number) => void): ReactNode
}

const UNSET = 'unset'
const CUSTOM = 'custom'
const itemClassName = 'h-6 min-w-fit flex-1 px-2.5 text-xs font-normal text-muted-foreground tabular-nums data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground'

/**
 * The common answers as one segmented choice, the exact value one click further.
 *
 * Most people pick "automatic" or a familiar size; the stepper only appears for the few who know a
 * precise number, so the field reads as a decision, not as a form to fill.
 */
export function PresetNumberField({
  ariaLabel, id, 'aria-describedby': describedBy, value, onChange, presets, unsetLabel,
  min, max, step, largeStep, suffix, customStart, renderCustom,
}: PresetNumberFieldProps) {
  const m = useMessages()
  const matched = value === undefined ? (unsetLabel ? UNSET : undefined) : presets.find(preset => preset.value === value) ? String(value) : undefined
  // Custom stays open while the author types a number that happens to equal a preset.
  const [customOpen, setCustomOpen] = useState(value !== undefined && matched === undefined)
  const selected = customOpen ? CUSTOM : matched ?? CUSTOM
  return <div className="grid gap-2">
    <ToggleGroup type="single" size="sm" aria-label={ariaLabel} {...(id ? { id } : {})} {...(describedBy ? { 'aria-describedby': describedBy } : {})}
      className="w-full flex-wrap gap-0.5 rounded-md bg-muted p-0.5" value={selected}
      onValueChange={next => {
        if (!next) return
        if (next === CUSTOM) { setCustomOpen(true); if (value === undefined) onChange(customStart ?? presets[0]?.value ?? min); return }
        setCustomOpen(false)
        onChange(next === UNSET ? undefined : Number(next))
      }}>
      {unsetLabel ? <ToggleGroupItem value={UNSET} className={itemClassName}>{unsetLabel}</ToggleGroupItem> : null}
      {presets.map(preset => <ToggleGroupItem key={preset.value} value={String(preset.value)} className={itemClassName}>{preset.label}</ToggleGroupItem>)}
      <ToggleGroupItem value={CUSTOM} className={cn(itemClassName)}>{m.form_preset_custom()}</ToggleGroupItem>
    </ToggleGroup>
    {selected === CUSTOM ? renderCustom
      ? renderCustom(value ?? customStart ?? min, onChange)
      : <NumberStepper ariaLabel={ariaLabel} min={min} max={max} value={value} suffix={suffix}
        {...(step ? { step } : {})} {...(largeStep ? { largeStep } : {})}
        onChange={next => onChange(next ?? customStart ?? min)} /> : null}
  </div>
}

/**
 * Token counts the way model cards print them: 128K for 128,000 (windows are decimal), 64K for
 * 65,536 (output limits are powers of two), 1M for a million.
 */
export const formatTokenCount = (value: number): string => {
  if (value >= 1_000_000 && value % 1_000_000 === 0) return `${value / 1_000_000}M`
  if (value >= 1000 && value % 1000 === 0) return `${value / 1000}K`
  if (value >= 1024 && value % 1024 === 0) return `${value / 1024}K`
  return value.toLocaleString()
}

/** A duration in seconds chosen from common lengths, with minutes and seconds for the exact case. */
export function PresetDurationField({ ariaLabel, id, 'aria-describedby': describedBy, seconds, onChange, presets, unsetLabel, minSeconds, maxSeconds }: {
  ariaLabel: string
  id?: string | undefined
  'aria-describedby'?: string | undefined
  seconds: number | undefined
  onChange(seconds: number | undefined): void
  /** Common lengths, in seconds. */
  presets: readonly number[]
  unsetLabel?: string
  minSeconds: number
  maxSeconds: number
}) {
  const m = useMessages()
  return <PresetNumberField ariaLabel={ariaLabel} id={id} aria-describedby={describedBy} value={seconds} onChange={onChange}
    {...(unsetLabel ? { unsetLabel } : {})} min={minSeconds} max={maxSeconds}
    presets={presets.map(value => ({ value, label: formatDurationText(value, m) }))}
    renderCustom={(value, change) => <DurationField ariaLabel={ariaLabel} minSeconds={minSeconds} maxSeconds={maxSeconds} value={value} onChange={change} />} />
}
