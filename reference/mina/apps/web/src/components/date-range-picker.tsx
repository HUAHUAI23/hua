import { useEffect, useState } from 'react'
import { CalendarIcon, XIcon } from 'lucide-react'
import { endOfMonth, startOfDay, startOfMonth, subDays, subMonths } from 'date-fns'
import { enUS, zhCN } from 'date-fns/locale'
import type { DateRange } from 'react-day-picker'
import { formatDate, type MinaLocale } from '@mina/i18n'

import { Button } from '@mina/ui/components/button'
import { Calendar } from '@mina/ui/components/calendar'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../app/i18n-provider'

type DateRangePickerMessages = {
  clearLabel: string
  placeholder: string
}

interface DateRangePickerProps {
  compact?: boolean
  className?: string
  disabled?: boolean
  locale: MinaLocale
  messages: DateRangePickerMessages
  onChange(value: DateRange | undefined): void
  value: DateRange | undefined
}

const calendarLocales: Record<MinaLocale, typeof enUS> = {
  en: enUS,
  'zh-Hans': zhCN,
}

type PresetId = 'today' | 'last7' | 'last30' | 'thisMonth' | 'lastMonth' | 'last90'
const PRESETS: PresetId[] = ['today', 'last7', 'last30', 'thisMonth', 'lastMonth', 'last90']

const presetRange = (id: PresetId, now = new Date()): DateRange => {
  const today = startOfDay(now)
  switch (id) {
    case 'today': return { from: today, to: today }
    case 'last7': return { from: subDays(today, 6), to: today }
    case 'last30': return { from: subDays(today, 29), to: today }
    case 'thisMonth': return { from: startOfMonth(today), to: today }
    case 'lastMonth': { const month = subMonths(today, 1); return { from: startOfMonth(month), to: startOfDay(endOfMonth(month)) } }
    case 'last90': return { from: subDays(today, 89), to: today }
  }
}

const sameDay = (left: Date | undefined, right: Date | undefined) => Boolean(left && right && left.toDateString() === right.toDateString())

/** Two months side by side need room; a phone gets one month and the presets as a row. */
const useWide = () => {
  const [wide, setWide] = useState(() => typeof window === 'undefined' || window.matchMedia('(min-width: 768px)').matches)
  useEffect(() => {
    const query = window.matchMedia('(min-width: 768px)')
    const update = () => setWide(query.matches)
    query.addEventListener('change', update)
    return () => query.removeEventListener('change', update)
  }, [])
  return wide
}

/**
 * A date range in two columns: the common ranges as one-click presets on the left, two months side
 * by side on the right for anything else, and the chosen range spelled out at the foot.
 */
export function DateRangePicker({
  className,
  compact = false,
  disabled,
  locale,
  messages,
  onChange,
  value,
}: DateRangePickerProps) {
  const m = useMessages()
  const wide = useWide()
  const displayText = formatDateRange(value, locale, messages.placeholder)
  const presetLabel: Record<PresetId, string> = {
    today: m.date_range_preset_today(),
    last7: m.date_range_preset_last_7(),
    last30: m.date_range_preset_last_30(),
    thisMonth: m.date_range_preset_this_month(),
    lastMonth: m.date_range_preset_last_month(),
    last90: m.date_range_preset_last_90(),
  }
  const activePreset = PRESETS.find(id => { const range = presetRange(id); return sameDay(range.from, value?.from) && sameDay(range.to, value?.to) })
  // A fresh range opens on last month beside this one, where most ranges end.
  const defaultMonth = value?.from ?? (wide ? subMonths(new Date(), 1) : new Date())

  return (
    <div className={cn('grid gap-2', className)}>
      <Popover>
        <PopoverTrigger asChild>
          <Button
            className={cn(
              'h-10 w-full justify-start rounded-md border-border bg-surface-container-high px-3 text-left font-normal text-foreground',
              !value?.from && 'text-muted-foreground',
              // Compact sits in a filter bar: the same borderless chip as the filters beside it.
              compact && 'h-8 w-auto gap-1.5 border-transparent bg-muted px-2.5 text-xs text-foreground-secondary shadow-none hover:bg-accent [&_svg]:size-3.5',
              compact && value?.from && 'bg-accent text-foreground',
            )}
            disabled={disabled}
            type="button"
            variant="outline"
          >
            <CalendarIcon className="size-4 text-muted-foreground" data-icon="inline-start" />
            <span className="min-w-0 truncate">{displayText}</span>
          </Button>
        </PopoverTrigger>
        <PopoverContent align="start" className="w-auto max-w-[calc(100vw-2rem)] rounded-md bg-surface-container-lowest p-0 shadow-floating">
          <div className="flex max-md:flex-col">
            <div role="group" aria-label={m.date_range_presets()}
              className="flex shrink-0 gap-0.5 p-2 max-md:overflow-x-auto max-md:border-b max-md:border-border md:w-36 md:flex-col md:border-r md:border-border">
              {PRESETS.map(id => (
                <button key={id} type="button" aria-pressed={activePreset === id} onClick={() => onChange(presetRange(id))}
                  className={cn('flex h-8 shrink-0 items-center rounded-md px-2.5 text-left text-sm whitespace-nowrap transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
                    activePreset === id ? 'bg-accent font-medium text-foreground' : 'text-foreground-secondary')}>
                  {presetLabel[id]}
                </button>
              ))}
            </div>
            <div className="grid min-w-0">
              <Calendar
                className="p-3"
                defaultMonth={defaultMonth}
                locale={calendarLocales[locale]}
                mode="range"
                numberOfMonths={wide ? 2 : 1}
                showOutsideDays={!wide}
                onSelect={onChange}
                selected={value}
              />
              <div className="flex min-h-11 items-center justify-between gap-3 border-t border-border px-3 py-1.5">
                <span className={cn('min-w-0 truncate text-xs tabular-nums', value?.from ? 'text-foreground' : 'text-muted-foreground')}>
                  {value?.from ? displayText : m.date_range_pick_hint()}
                </span>
                {value?.from ? (
                  <Button onClick={() => onChange(undefined)} size="sm" type="button" variant="ghost">
                    <XIcon data-icon="inline-start" />
                    {messages.clearLabel}
                  </Button>
                ) : null}
              </div>
            </div>
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}

function formatDateRange(value: DateRange | undefined, locale: MinaLocale, placeholder: string): string {
  if (!value?.from) {
    return placeholder
  }
  if (!value.to || sameDay(value.from, value.to)) {
    return formatDate(value.from, locale)
  }
  return `${formatDate(value.from, locale)} – ${formatDate(value.to, locale)}`
}
