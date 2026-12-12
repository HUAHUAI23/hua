import { useId } from 'react'
import { Link } from '@tanstack/react-router'
import { Check, ScanFace } from 'lucide-react'
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from '@mina/ui/components/select'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { useOptionalAuth } from '../../auth/components/auth-provider'
import { realPersonAvailabilityText } from '../domain/media-review-copy'
import type { useRealPersonAvailability } from '../hooks/use-media-review'

type AvailabilityQuery = ReturnType<typeof useRealPersonAvailability>

type Choice = 'inherit' | 'on' | 'off'

const choiceOf = (value: boolean | null): Choice => value === null ? 'inherit' : value ? 'on' : 'off'

/**
 * 真人模式 for a project or canvas: follow the level above, on, or off. Turning it on is offered only
 * while it can run, and the line beneath says why not and where to fix it — the person never finds out
 * from a failed video. Settings already on stay on when it breaks; the line then warns instead.
 */
export function RealPersonModeControl({
  availability,
  disabled = false,
  inherited,
  inheritsFromProject,
  onChange,
  value,
  variant = 'section',
}: {
  availability: AvailabilityQuery
  disabled?: boolean
  /** What following resolves to right now. */
  inherited: boolean
  /** Whether a project sets what is followed; otherwise following means the default, off. */
  inheritsFromProject: boolean
  onChange(next: boolean | null): void
  value: boolean | null
  /** A settings section, one compact row among the new canvas's defaults, or just the select (a settings row supplies the words). */
  variant?: 'section' | 'row' | 'select'
}) {
  const m = useMessages()
  const titleId = useId()
  const effective = value ?? inherited
  const canTurnOn = availability.data?.available === true
  const followLabel = inheritsFromProject
    ? m.real_person_mode_follow({ state: inherited ? m.real_person_mode_on() : m.real_person_mode_off() })
    : m.real_person_mode_default()

  const select = (
    <Select
      disabled={disabled}
      onValueChange={(next) => onChange(next === 'inherit' ? null : next === 'on')}
      value={choiceOf(value)}
    >
      <SelectTrigger {...(variant === 'select' ? { 'aria-label': m.real_person_mode_title() } : { 'aria-labelledby': titleId })}
        className={cn('h-8 rounded-md bg-muted shadow-none', variant === 'row' ? 'w-40' : 'w-48')}>
        <SelectValue />
      </SelectTrigger>
      <SelectContent align="end" className="p-1" position="popper">
        <SelectItem className="text-sm" value="inherit">{followLabel}</SelectItem>
        {/* Off is always offered; on only while it can run, unless it is already on. */}
        <SelectItem className="text-sm" disabled={!canTurnOn && value !== true} value="on">{m.real_person_mode_on()}</SelectItem>
        <SelectItem className="text-sm" value="off">{m.real_person_mode_off()}</SelectItem>
      </SelectContent>
    </Select>
  )

  if (variant === 'select') return select
  if (variant === 'row') {
    return (
      <div className="grid gap-1.5 px-3 py-2">
        <div className="flex min-w-0 items-center gap-2.5 text-sm">
          <ScanFace aria-hidden className="size-4 shrink-0 text-foreground-secondary" />
          <span className="min-w-0 truncate font-medium text-foreground" id={titleId}>{m.real_person_mode_title()}</span>
          <span className="ml-auto shrink-0">{select}</span>
        </div>
        <AvailabilityNote availability={availability} effective={effective} />
      </div>
    )
  }
  return (
    <div className="grid gap-2.5">
      <div className="flex items-start justify-between gap-4">
        <div className="grid min-w-0 gap-1">
          <h3 className="m-0 text-sm font-semibold" id={titleId}>{m.real_person_mode_title()}</h3>
          <p className="m-0 text-xs leading-5 text-foreground-secondary">{m.real_person_mode_hint()}</p>
        </div>
        <div className="shrink-0">{select}</div>
      </div>
      <AvailabilityNote availability={availability} effective={effective} />
    </div>
  )
}

/** Whether real-person mode can run, with the way to make it run when it cannot. */
export function AvailabilityNote({ availability, effective }: {
  availability: AvailabilityQuery
  effective: boolean
}) {
  const m = useMessages()
  const user = useOptionalAuth()?.user
  const data = availability.data
  if (!data) return null
  if (data.available) {
    return (
      <p className={cn('m-0 flex items-center gap-1.5 text-xs leading-5', effective ? 'text-success' : 'text-muted-foreground')}>
        <Check aria-hidden className="size-3.5 shrink-0" />{realPersonAvailabilityText(data, m)}
      </p>
    )
  }
  const fixHere = data.source === 'account' ? '/account/ai-credentials' : user?.role === 'admin' ? '/admin/ai-services' : undefined
  return (
    <p className={cn('m-0 text-xs leading-5', effective ? 'text-warning' : 'text-muted-foreground')} role={effective ? 'alert' : undefined}>
      {realPersonAvailabilityText(data, m)}{' '}
      {fixHere
        ? <Link className="text-foreground underline underline-offset-2 hover:text-foreground-secondary" to={fixHere}>{m.real_person_go_configure()}</Link>
        : m.real_person_ask_admin()}
    </p>
  )
}
