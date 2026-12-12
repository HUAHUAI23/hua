import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../app/i18n-provider'
import type { WebMessages } from '../../lib/i18n-messages'
import { NumberStepper } from './NumberStepper'

export const SECONDS_PER_MINUTE = 60

/** Reads a duration the way a person says it: "3 分 30 秒", not "210". */
export const formatDurationText = (totalSeconds: number, m: WebMessages): string => {
  // Whole hours read as hours: "2 小时", not "120 分钟".
  if (totalSeconds >= 3600 && totalSeconds % 3600 === 0) return m.form_duration_hours({ hours: totalSeconds / 3600 })
  const minutes = Math.floor(totalSeconds / SECONDS_PER_MINUTE)
  const seconds = totalSeconds % SECONDS_PER_MINUTE
  if (minutes === 0) {
    return m.form_duration_seconds({ seconds })
  }
  if (seconds === 0) {
    return m.form_duration_minutes({ minutes })
  }
  return m.form_duration_minutes_seconds({ minutes, seconds })
}

interface DurationFieldProps {
  /** Names the pair of fields, so the two steppers read as one value. */
  ariaLabel?: string | undefined
  className?: string | undefined
  id?: string | undefined
  maxSeconds?: number
  minSeconds?: number
  onChange(totalSeconds: number): void
  /** Common lengths, in seconds. One click is faster than two steppers. */
  presets?: number[]
  value: number
}

const presetClassName = 'rounded-md border px-2.5 py-1 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none'
const activePresetClassName = 'border-input bg-background font-medium text-foreground'
const inactivePresetClassName = 'border-transparent bg-muted text-muted-foreground hover:bg-accent hover:text-foreground'

/**
 * Minutes and seconds as two steppers over one value.
 *
 * A single "minutes" box cannot say 90 seconds, and a single "seconds" box
 * makes a reader do arithmetic to see that 210 is three and a half minutes.
 * Two fields plus the common presets keep both the coarse and the exact case to
 * one gesture, and the value handed back is always plain seconds.
 */
export function DurationField({
  ariaLabel,
  className,
  id,
  maxSeconds = 180 * SECONDS_PER_MINUTE,
  minSeconds = 5,
  onChange,
  presets = [],
  value,
}: DurationFieldProps) {
  const m = useMessages()
  const minutes = Math.floor(value / SECONDS_PER_MINUTE)
  const seconds = value % SECONDS_PER_MINUTE
  const maxMinutes = Math.floor(maxSeconds / SECONDS_PER_MINUTE)

  const change = (totalSeconds: number) => {
    onChange(Math.min(Math.max(totalSeconds, minSeconds), maxSeconds))
  }

  return (
    <div className={cn('grid gap-2', className)}>
      <div {...(ariaLabel ? { 'aria-label': ariaLabel } : {})} className="grid grid-cols-2 gap-2" role="group">
        <NumberStepper
          ariaLabel={m.form_duration_minutes_label()}
          {...(id ? { id } : {})}
          max={maxMinutes}
          min={0}
          onChange={(next) => change((next ?? 0) * SECONDS_PER_MINUTE + seconds)}
          suffix={m.form_duration_minutes_unit()}
          value={minutes}
        />
        <NumberStepper
          ariaLabel={m.form_duration_seconds_label()}
          max={59}
          min={0}
          onChange={(next) => change(minutes * SECONDS_PER_MINUTE + (next ?? 0))}
          step={5}
          suffix={m.form_duration_seconds_unit()}
          value={seconds}
        />
      </div>
      {presets.length > 0 ? (
        <div className="flex flex-wrap items-center gap-1.5">
          {presets.map((preset) => (
            <button
              aria-pressed={preset === value}
              className={cn(presetClassName, preset === value ? activePresetClassName : inactivePresetClassName)}
              key={preset}
              onClick={() => change(preset)}
              type="button"
            >
              {formatDurationText(preset, m)}
            </button>
          ))}
        </div>
      ) : null}
    </div>
  )
}
