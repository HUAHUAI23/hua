import { useEffect, useState } from 'react'
import { CalendarClock, X } from 'lucide-react'
import { enUS, zhCN } from 'date-fns/locale'
import { formatDateTime, type MinaLocale } from '@mina/i18n'
import { Button } from '@mina/ui/components/button'
import { Calendar } from '@mina/ui/components/calendar'
import { Input } from '@mina/ui/components/input'
import { Popover, PopoverContent, PopoverTrigger } from '@mina/ui/components/popover'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../app/i18n-provider'

const calendarLocales: Record<MinaLocale, typeof enUS> = { en: enUS, 'zh-Hans': zhCN }
const TIME_PATTERN = /^([01]?\d|2[0-3]):([0-5]\d)$/

const pad = (value: number): string => String(value).padStart(2, '0')
const datePart = (date: Date): string => `${date.getFullYear()}-${pad(date.getMonth() + 1)}-${pad(date.getDate())}`
const timePart = (date: Date): string => `${pad(date.getHours())}:${pad(date.getMinutes())}`
const parseLocal = (value: string): Date | undefined => {
  const parsed = value ? new Date(value) : undefined
  return parsed && Number.isFinite(parsed.getTime()) ? parsed : undefined
}

interface DateTimeFieldProps {
  ariaLabel: string
  className?: string | undefined
  disabled?: boolean | undefined
  /** What an empty value means here, e.g. "starts now" or "no end" — shown instead of a blank. */
  emptyLabel: string
  onChange(value: string): void
  /** A local `YYYY-MM-DDTHH:mm` string, the same shape `datetime-local` used, or '' for none. */
  value: string
}

/**
 * A date and time in one field: the shared calendar for the day and a typed
 * `HH:mm` for the time, instead of the browser's `datetime-local`, whose
 * placeholder ("yyyy/mm/日 --:--"), icon and picker differ per browser and
 * ignore the product's type, color and locale. Empty is a real choice and
 * reads as {@link DateTimeFieldProps.emptyLabel}.
 */
export function DateTimeField({ ariaLabel, className, disabled, emptyLabel, onChange, value }: DateTimeFieldProps) {
  const { locale, messages: m } = useI18n()
  const date = parseLocal(value)
  const [time, setTime] = useState(date ? timePart(date) : '00:00')
  const [timeInvalid, setTimeInvalid] = useState(false)
  useEffect(() => {
    const current = parseLocal(value)
    setTime(current ? timePart(current) : '00:00')
    setTimeInvalid(false)
  }, [value])

  const commitTime = () => {
    const match = TIME_PATTERN.exec(time.trim())
    if (!match) {
      setTimeInvalid(true)
      return
    }
    const normalized = `${pad(Number(match[1]))}:${match[2]}`
    setTime(normalized)
    setTimeInvalid(false)
    onChange(`${datePart(date ?? new Date())}T${normalized}`)
  }

  return (
    <Popover>
      <PopoverTrigger asChild>
        <Button
          aria-label={`${ariaLabel}：${date ? formatDateTime(date, locale) : emptyLabel}`}
          className={cn(
            'h-8 w-full justify-start gap-2 border-transparent bg-muted px-2.5 font-normal hover:bg-accent data-[state=open]:bg-accent',
            !date && 'text-muted-foreground',
            className,
          )}
          disabled={disabled}
          type="button"
          variant="outline"
        >
          <CalendarClock aria-hidden className="text-muted-foreground" />
          <span className="min-w-0 truncate tabular-nums">{date ? formatDateTime(date, locale) : emptyLabel}</span>
        </Button>
      </PopoverTrigger>
      <PopoverContent align="start" className="w-auto p-0">
        <Calendar
          locale={calendarLocales[locale]}
          mode="single"
          onSelect={(day) => {
            if (day) onChange(`${datePart(day)}T${TIME_PATTERN.test(time) ? time : '00:00'}`)
          }}
          selected={date}
          {...(date ? { defaultMonth: date } : {})}
        />
        <div className="flex items-center gap-2 border-t border-border px-3 py-2">
          <span className="text-xs text-foreground-secondary">{m.form_datetime_time()}</span>
          <Input
            aria-invalid={timeInvalid}
            aria-label={m.form_datetime_time()}
            className="h-7 w-20 text-center tabular-nums"
            inputMode="numeric"
            maxLength={5}
            onBlur={commitTime}
            onChange={(event) => { setTime(event.target.value); setTimeInvalid(false) }}
            onKeyDown={(event) => {
              if (event.key === 'Enter') {
                event.preventDefault()
                commitTime()
              }
            }}
            placeholder="HH:mm"
            value={time}
          />
          {date ? (
            <Button className="ml-auto" onClick={() => onChange('')} size="sm" type="button" variant="ghost">
              <X aria-hidden data-icon="inline-start" />
              {emptyLabel}
            </Button>
          ) : null}
        </div>
      </PopoverContent>
    </Popover>
  )
}
