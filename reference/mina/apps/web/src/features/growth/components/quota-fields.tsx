import { useEffect, useRef, useState } from 'react'
import type { QuotaKind } from '@mina/contracts/modules/growth'
import { formatNumber, type MinaLocale } from '@mina/i18n'

import { Switch } from '@mina/ui/components/switch'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { NumberStepper } from '../../../components/form/NumberStepper'

const wellClassName = 'flex h-8 items-center gap-1 rounded-md border border-transparent bg-muted pl-2.5 pr-0.5 transition-colors hover:bg-accent focus-within:border-input focus-within:bg-background focus-within:ring-2 focus-within:ring-(--ring-soft) focus-within:hover:bg-background'

interface TokenUnit { label: string; factor: number }
const tokenUnits = (locale: MinaLocale): TokenUnit[] => locale === 'zh-Hans'
  ? [{ label: '万', factor: 1e4 }, { label: '亿', factor: 1e8 }]
  : [{ label: 'K', factor: 1e3 }, { label: 'M', factor: 1e6 }, { label: 'B', factor: 1e9 }]
const unitFor = (value: number, units: TokenUnit[]): TokenUnit =>
  [...units].reverse().find(unit => value >= unit.factor) ?? units[0]!
const draftFor = (value: number, unit: TokenUnit): string => String(Math.round((value / unit.factor) * 10_000) / 10_000)

interface TokenAmountFieldProps {
  id?: string
  ariaLabel: string
  value: number
  max: number
  onChange(value: number): void
}

/**
 * Token budgets run to hundreds of millions, so they are typed in the unit people say them
 * in — 万/亿 in Chinese, K/M/B in English — and echoed back as the exact count stored.
 */
export function TokenAmountField({ id, ariaLabel, value, max, onChange }: TokenAmountFieldProps) {
  const { locale, messages: m } = useI18n()
  const units = tokenUnits(locale)
  const [unit, setUnit] = useState(() => unitFor(value, units))
  const [draft, setDraft] = useState(() => draftFor(value, unit))
  const focused = useRef(false)

  // While the field has focus the draft is the truth; otherwise follow the value.
  useEffect(() => {
    if (focused.current) return
    const next = unitFor(value, units)
    setUnit(next)
    setDraft(draftFor(value, next))
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [value, locale])

  const commit = (text: string, factor: number) => {
    const parsed = Number(text.replaceAll(',', '').trim())
    if (text.trim() === '' || !Number.isFinite(parsed) || parsed < 0) return
    onChange(Math.min(Math.round(parsed * factor), max))
  }

  return <div className="grid min-w-0 gap-1">
    <div className={wellClassName}>
      <input id={id} aria-label={ariaLabel} inputMode="decimal" autoComplete="off"
        className="h-full w-0 min-w-0 flex-1 bg-transparent text-right text-sm tabular-nums text-foreground outline-none placeholder:text-muted-foreground"
        value={draft}
        onFocus={() => { focused.current = true }}
        onBlur={() => { focused.current = false; setDraft(draftFor(value, unit)) }}
        onChange={event => { setDraft(event.target.value); commit(event.target.value, unit.factor) }} />
      <div role="radiogroup" aria-label={m.growth_token_unit()} className="flex h-7 items-center gap-0.5 rounded-sm p-0.5">
        {units.map(option => <button key={option.label} type="button" role="radio" aria-checked={option.factor === unit.factor}
          className={cn('h-6 min-w-6 rounded-sm px-1.5 text-xs transition-colors focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
            option.factor === unit.factor ? 'bg-raised font-medium text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}
          onClick={() => { setUnit(option); setDraft(draftFor(value, option)) }}>{option.label}</button>)}
      </div>
    </div>
    <span className="text-right text-micro text-muted-foreground tabular-nums">{m.growth_token_exact({ count: formatNumber(value, locale) })}</span>
  </div>
}

interface LimitFieldProps {
  id: string
  kind: QuotaKind
  label: string
  value: number | null
  max: number
  /** Allowed to be "no limit"; a reward amount is always a number. */
  nullable?: boolean
  onChange(value: number | null): void
}

/** A quota amount, with "no limit" as its own explicit state rather than a very large number. */
export function LimitField({ id, kind, label, value, max, nullable = true, onChange }: LimitFieldProps) {
  const { messages: m } = useI18n()
  const unlimited = value === null
  const remembered = useRef(value ?? (kind === 'token' ? 1_000_000 : 100))
  if (value !== null) remembered.current = value
  return <div className="grid min-w-0 gap-1.5">
    <div className="flex items-center justify-between gap-3">
      <label htmlFor={id} className="text-xs text-foreground-secondary">{label}</label>
      {nullable ? <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Switch size="sm" checked={unlimited} onCheckedChange={checked => onChange(checked ? null : remembered.current)} aria-label={m.growth_unlimited_toggle({ field: label })} />
        {m.growth_unlimited()}
      </label> : null}
    </div>
    {unlimited
      ? <div className="flex h-8 items-center justify-end rounded-md bg-muted px-2.5 text-sm text-muted-foreground">{m.growth_unlimited()}</div>
      : kind === 'token'
        ? <TokenAmountField id={id} ariaLabel={label} value={value} max={max} onChange={onChange} />
        : <NumberStepper id={id} ariaLabel={label} min={0} max={max} largeStep={10} value={value}
            suffix={kind === 'image' ? m.growth_unit_images() : m.growth_unit_videos()} onChange={next => onChange(next ?? 0)} />}
  </div>
}
