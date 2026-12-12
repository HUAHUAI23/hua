import { useEffect, useState } from 'react'
import type { AccountMembership, QuotaMeter } from '@mina/contracts/modules/growth'
import { formatDate, formatDateTime } from '@mina/i18n'
import { Link } from '@tanstack/react-router'
import { ChevronRight, Clock3, HardDrive } from 'lucide-react'

import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { formatBytes, usageToneClassName } from '../../storage/domain/storage-domain'
import { useStorageUsage } from '../../storage/hooks/use-storage-queries'
import { daysUntil } from '../domain/membership-format'
import { formatLimit, formatQuotaAmount, formatRemaining, formatWindow, meterToneClassName, quotaKindIcon, quotaKindLabel } from '../domain/quota-format'

/** Re-renders twice a minute, so a countdown never needs a refetch to move. */
const useMinuteClock = () => {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30_000)
    return () => clearInterval(timer)
  }, [])
  return now
}

/**
 * Half of a circle cut out of the pass at its perforation: a circle the colour of the page,
 * centred on the pass's edge, drawing only the half of its outline that falls inside the pass.
 */
function Notch({ edge }: { edge: 'top' | 'bottom' }) {
  return <span aria-hidden="true" className={cn(
    'absolute -left-[7.5px] size-3.5 rotate-45 rounded-full border border-border bg-surface-container-lowest max-md:hidden',
    edge === 'top' ? '-top-2 border-t-transparent border-l-transparent' : '-bottom-2 border-b-transparent border-r-transparent',
  )} />
}

/**
 * The membership as a pass: what it is on the left, until when on the stub, torn off along a
 * perforation. A pass is what a membership is — admission to a place to work — so it reads as
 * one, drawn only in hairlines, with the period's allowance printed along its foot.
 */
export function MembershipPass({ membership, hasPlans, onChoose }: { membership: AccountMembership; hasPlans: boolean; onChoose(): void }) {
  const { messages: m, locale } = useI18n()
  const now = useMinuteClock()
  const { access, tier, expiresAt } = membership
  const days = expiresAt ? daysUntil(expiresAt, now) : undefined
  const subtitle = access === 'none' ? m.membership_status_none()
    : access === 'default' ? m.membership_status_default()
      : access === 'trial' && membership.requireMembership ? m.membership_pass_trial_required()
        : tier?.description
  const action = !hasPlans ? undefined
    : access === 'member' ? { label: m.membership_status_renew(), ink: false }
      : access === 'default' ? { label: m.membership_pass_upgrade(), ink: true }
        : { label: m.membership_status_choose(), ink: true }

  return <section aria-label={m.growth_membership_tier()} className="relative grid rounded-md border border-border md:grid-cols-[minmax(0,1fr)_13.5rem]">
    <div className="grid min-w-0 content-start gap-5 px-6 pt-5 pb-5 max-md:px-5">
      <div className="grid gap-2">
        <span className="text-micro font-medium uppercase tracking-[0.2em] text-muted-foreground">{m.membership_pass_eyebrow()}</span>
        <h2 className="m-0 truncate text-xl font-semibold tracking-tight text-foreground">{tier?.name ?? m.membership_pass_none()}</h2>
        {subtitle ? <p className={cn('m-0 text-xs leading-5', access === 'none' || (access === 'trial' && membership.requireMembership) ? 'text-warning' : 'text-muted-foreground')}>{subtitle}</p> : null}
      </div>
      {tier && membership.meters.length ? <PassUsage membership={membership} now={now} /> : null}
      <PassStorage />
    </div>

    <div className="relative grid content-between gap-4 border-border px-6 py-5 max-md:border-t max-md:border-dashed max-md:px-5 md:border-l md:border-dashed">
      <Notch edge="top" />
      <Notch edge="bottom" />
      <div className="grid gap-1">
        {access === 'none' ? <span className="text-sm text-foreground-secondary">{m.membership_pass_none_hint()}</span> : access === 'default' ? <>
          <span className="text-xs text-muted-foreground">{m.membership_pass_default()}</span>
          <span className="text-sm text-foreground-secondary">{m.membership_pass_default_hint()}</span>
        </> : expiresAt ? <>
          <span className="text-xs text-muted-foreground">{access === 'trial' ? m.membership_pass_trial_until() : m.membership_pass_valid_until()}</span>
          <span className="text-base font-semibold tabular-nums text-foreground" title={formatDateTime(expiresAt, locale)}>{formatDate(expiresAt, locale)}</span>
          <span className={cn('text-xs tabular-nums', access === 'trial' || (days ?? 99) <= 7 ? 'text-warning' : 'text-muted-foreground')}>{m.membership_pass_days_left({ days: days ?? 0 })}</span>
        </> : <>
          <span className="text-xs text-muted-foreground">{m.membership_pass_valid_until()}</span>
          <span className="text-base font-semibold text-foreground">{m.membership_pass_forever()}</span>
        </>}
      </div>
      {action ? <Button className="w-full" variant={action.ink ? 'default' : 'outline'} onClick={onChoose}>{action.label}</Button> : null}
    </div>
  </section>
}

/** This period's allowance along the foot of the pass: one column per kind, calm until nearly gone. */
function PassUsage({ membership, now }: { membership: AccountMembership; now: number }) {
  const { messages: m } = useI18n()
  const windowOpen = membership.window && Date.parse(membership.window.endsAt) > now
  return <div className="grid gap-3 border-t border-border pt-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="m-0 text-xs font-medium text-foreground-secondary">{m.membership_pass_usage()}</h3>
      <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
        <Clock3 aria-hidden="true" className="size-3.5" />
        {windowOpen
          ? <span className="tabular-nums">{m.growth_window_resets_in({ time: formatRemaining(membership.window!.endsAt, now, m) })}</span>
          : <span>{m.growth_window_idle({ window: formatWindow(membership.tier!.windowHours, m) })}</span>}
      </span>
    </div>
    {!membership.enforced ? <p role="status" className="m-0 text-xs leading-5 text-muted-foreground">{m.growth_enforcement_off_note()}</p> : null}
    <div aria-label={m.growth_meters_label()} className="grid gap-x-6 gap-y-4 sm:grid-cols-3">
      {membership.meters.map(meter => <PassMeter key={meter.kind} meter={meter} counted={Boolean(windowOpen)} />)}
    </div>
  </div>
}

function PassMeter({ meter, counted }: { meter: QuotaMeter; counted: boolean }) {
  const { messages: m, locale } = useI18n()
  const Icon = quotaKindIcon[meter.kind]
  const used = counted ? meter.used : 0
  const percent = meter.limit === null ? 0 : meter.limit === 0 ? 100 : Math.min((used / meter.limit) * 100, 100)
  return <div className="grid min-w-0 gap-1.5">
    <span className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Icon aria-hidden="true" className="size-3.5" />{quotaKindLabel(meter.kind, m)}
    </span>
    <span className="flex items-baseline gap-1 tabular-nums">
      <span className="text-sm font-medium text-foreground">{formatQuotaAmount(meter.kind, used, locale)}</span>
      <span className="text-xs text-muted-foreground">/ {formatLimit(meter.kind, meter.limit, locale, m)}</span>
    </span>
    {meter.limit === null
      ? <div aria-hidden="true" className="h-1 rounded-full bg-surface-container-high" />
      : <div role="meter" aria-label={quotaKindLabel(meter.kind, m)} aria-valuemin={0} aria-valuemax={meter.limit} aria-valuenow={used}
          className="h-1 overflow-hidden rounded-full bg-surface-container-highest">
        <div className={cn('h-full rounded-full transition-[width]', meterToneClassName(percent))} style={{ width: `${percent}%` }} />
      </div>}
    {meter.bonusRemaining > 0
      ? <span className="text-micro text-foreground-secondary tabular-nums">{m.growth_meter_bonus({ amount: formatQuotaAmount(meter.kind, meter.bonusRemaining, locale) })}</span>
      : null}
  </div>
}

/**
 * The space this membership gives, and — while it has an end date and the account holds more than
 * it would fall back to — what that end will mean for its files, said before it happens.
 */
function PassStorage() {
  const { messages: m, locale } = useI18n()
  const usage = useStorageUsage().data
  if (!usage) return null
  const percent = usage.quotaBytes > 0 ? Math.min((usage.usedBytes / usage.quotaBytes) * 100, 100) : 0
  const fallbackExcess = usage.fallback ? usage.usedBytes - usage.fallback.quotaBytes : 0
  const note = usage.overage
    ? { tone: 'warning', text: usage.overage.cleanupAt
      ? m.account_storage_overage_body({ date: formatDate(usage.overage.cleanupAt, locale) })
      : m.account_storage_overage_body_no_cleanup() }
    : usage.fallback && fallbackExcess > 0
      ? { tone: 'warning', text: usage.overageGraceDays
        ? m.membership_pass_storage_fallback_over({ size: formatBytes(usage.fallback.quotaBytes, locale), excess: formatBytes(fallbackExcess, locale), days: usage.overageGraceDays })
        : m.membership_pass_storage_fallback_over_no_cleanup({ size: formatBytes(usage.fallback.quotaBytes, locale), excess: formatBytes(fallbackExcess, locale) }) }
      : usage.fallback
        ? { tone: 'quiet', text: m.membership_pass_storage_fallback({ size: formatBytes(usage.fallback.quotaBytes, locale) }) }
        : undefined
  return <div className="grid gap-2 border-t border-border pt-4">
    <div className="flex flex-wrap items-center justify-between gap-2">
      <h3 className="m-0 flex items-center gap-1.5 text-xs font-medium text-foreground-secondary">
        <HardDrive aria-hidden="true" className="size-3.5 text-muted-foreground" />{m.membership_pass_storage()}
      </h3>
      <Link to="/account/storage" className="group flex items-center gap-0.5 rounded-sm text-xs text-muted-foreground transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
        {m.membership_pass_storage_manage()}<ChevronRight aria-hidden="true" className="size-3 transition-transform group-hover:translate-x-0.5" />
      </Link>
    </div>
    <div className="grid gap-1.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center sm:gap-4">
      <div role="meter" aria-label={m.membership_pass_storage()} aria-valuemin={0} aria-valuemax={usage.quotaBytes} aria-valuenow={usage.usedBytes}
        className="h-1 overflow-hidden rounded-full bg-surface-container-highest max-sm:order-2">
        <div className={cn('h-full rounded-full transition-[width]', percent >= 80 ? usageToneClassName(percent) : 'bg-foreground-quaternary')} style={{ width: `${percent}%` }} />
      </div>
      <span className="flex items-baseline gap-1 tabular-nums">
        <span className={cn('text-sm font-medium', usage.overage ? 'text-warning' : 'text-foreground')}>{formatBytes(usage.usedBytes, locale)}</span>
        <span className="text-xs text-muted-foreground">/ {formatBytes(usage.quotaBytes, locale)}</span>
      </span>
    </div>
    {note ? <p className={cn('m-0 text-xs leading-5', note.tone === 'warning' ? 'text-warning' : 'text-muted-foreground')}>{note.text}</p> : null}
  </div>
}
