import { useEffect, useRef, useState } from 'react'
import { Minus, Plus } from 'lucide-react'

import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../app/i18n-provider'

interface NumberStepperProps {
  /** Lets the field be cleared, for an optional value the AI may decide. */
  allowEmpty?: boolean
  ariaLabel?: string | undefined
  'aria-describedby'?: string | undefined
  className?: string | undefined
  disabled?: boolean
  id?: string | undefined
  /** Step used by PageUp/PageDown and Shift+Arrow; defaults to `step`. */
  largeStep?: number
  max: number
  min: number
  onChange(value: number | undefined): void
  placeholder?: string | undefined
  /** Decimal places for scaled units; ordinary count fields stay integer-only. */
  precision?: number
  step?: number
  /** A unit printed inside the field, so the number is never bare. */
  suffix?: string | undefined
  value: number | undefined
}

const buttonClassName = 'flex size-6 flex-none items-center justify-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none disabled:pointer-events-none disabled:text-foreground-faint'

const wellClassName = 'flex h-8 items-center gap-0.5 rounded-md border border-transparent bg-muted px-1 transition-colors hover:bg-accent focus-within:border-input focus-within:bg-background focus-within:ring-2 focus-within:ring-(--ring-soft) focus-within:hover:bg-background'

const clamp = (value: number, min: number, max: number): number => Math.min(Math.max(value, min), max)

/**
 * A number field with its own stepper.
 *
 * It is deliberately not `<input type="number">`: that control changes value on
 * a stray scroll wheel, hides its spinners on touch, and silently accepts `e`
 * and `-`. A text input with `inputMode="numeric"` plus explicit buttons keeps
 * typing, tapping and the arrow keys all working the same way, and the buttons
 * disable at the ends of the range rather than disappearing.
 */
export function NumberStepper({
  allowEmpty = false,
  ariaLabel,
  'aria-describedby': describedBy,
  className,
  disabled = false,
  id,
  largeStep,
  max,
  min,
  onChange,
  placeholder,
  precision = 0,
  step = 1,
  suffix,
  value,
}: NumberStepperProps) {
  const m = useMessages()
  const [draft, setDraft] = useState(value === undefined ? '' : String(value))
  const focused = useRef(false)
  const normalize = (text: string) => {
    if (precision === 0) return text.replace(/[^\d]/g, '')
    const [whole = '', ...fraction] = text.replace(/[^\d.]/g, '').split('.')
    return fraction.length ? `${whole}.${fraction.join('').slice(0, precision)}` : whole
  }
  const rounded = (number: number) => Number(number.toFixed(precision))

  // While the field has focus the draft is the truth, so a half-typed "1" on
  // the way to "12" is never rewritten under the caret.
  useEffect(() => {
    if (!focused.current) {
      setDraft(value === undefined ? '' : String(value))
    }
  }, [value])

  const commit = (next: string) => {
    const digits = normalize(next)
    if (digits.length === 0 || digits === '.') {
      onChange(allowEmpty ? undefined : min)
      setDraft(allowEmpty ? '' : String(min))
      return
    }
    const parsed = clamp(rounded(Number(digits)), min, max)
    onChange(parsed)
    setDraft(String(parsed))
  }

  const nudge = (delta: number) => {
    const base = value ?? (delta > 0 ? min - step : min)
    const next = clamp(rounded(base + delta), min, max)
    onChange(next)
    setDraft(String(next))
  }

  const atMin = value !== undefined && value <= min
  const atMax = value !== undefined && value >= max
  const jump = largeStep ?? step

  return (
    <div className={cn(wellClassName, disabled && 'pointer-events-none opacity-60', className)}>
      <button
        aria-label={m.form_stepper_decrease()}
        className={buttonClassName}
        disabled={disabled || atMin}
        onClick={() => nudge(-step)}
        tabIndex={-1}
        type="button"
      >
        <Minus aria-hidden="true" className="size-3.5" />
      </button>
      <span className="flex min-w-0 flex-1 items-baseline justify-center gap-1">
        <input
          {...(ariaLabel ? { 'aria-label': ariaLabel } : {})}
          aria-describedby={describedBy}
          aria-valuemax={max}
          aria-valuemin={min}
          {...(value === undefined ? {} : { 'aria-valuenow': value })}
          {...(value !== undefined && suffix ? { 'aria-valuetext': `${value} ${suffix}` } : {})}
          autoComplete="off"
          disabled={disabled}
          className="w-full min-w-0 border-0 bg-transparent p-0 text-center text-sm font-medium tabular-nums text-foreground outline-none placeholder:font-normal placeholder:text-muted-foreground"
          {...(id ? { id } : {})}
          inputMode={precision > 0 ? 'decimal' : 'numeric'}
          onBlur={(event) => {
            focused.current = false
            commit(event.target.value)
          }}
          onChange={(event) => {
            const next = normalize(event.target.value)
            setDraft(next)
            if (next.length > 0 && next !== '.') {
              onChange(clamp(Number(next), min, max))
            } else if (allowEmpty) {
              onChange(undefined)
            }
          }}
          onFocus={() => {
            focused.current = true
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowUp' || event.key === 'ArrowDown') {
              event.preventDefault()
              const amount = event.shiftKey ? jump : step
              nudge(event.key === 'ArrowUp' ? amount : -amount)
              return
            }
            if (event.key === 'PageUp' || event.key === 'PageDown') {
              event.preventDefault()
              nudge(event.key === 'PageUp' ? jump : -jump)
            }
          }}
          placeholder={placeholder ?? ''}
          role="spinbutton"
          type="text"
          value={draft}
        />
        {suffix && draft.length > 0 ? (
          <span aria-hidden="true" className="flex-none text-xs text-muted-foreground">{suffix}</span>
        ) : null}
      </span>
      <button
        aria-label={m.form_stepper_increase()}
        className={buttonClassName}
        disabled={disabled || atMax}
        onClick={() => nudge(step)}
        tabIndex={-1}
        type="button"
      >
        <Plus aria-hidden="true" className="size-3.5" />
      </button>
    </div>
  )
}
