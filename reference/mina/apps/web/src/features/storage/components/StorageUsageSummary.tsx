import type { StorageUsage } from '@mina/contracts/modules/storage'
import { formatDate, formatNumber, type MinaLocale } from '@mina/i18n'
import { Link } from '@tanstack/react-router'
import { ArrowUpRight, CalendarClock, TriangleAlert } from 'lucide-react'

import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import type { WebMessages } from '../../../lib/i18n-messages'
import { daysUntil } from '../../growth/domain/membership-format'
import { formatBytes, usageToneClassName } from '../domain/storage-domain'

interface StorageUsageSummaryProps {
  locale: MinaLocale
  m: WebMessages
  usage: StorageUsage
  /** Membership is on sale, so "more space" has somewhere to go. */
  canUpgrade: boolean
  onShowLargest(): void
}

const sourceLabel = (usage: StorageUsage, m: WebMessages): string =>
  usage.quotaSource === 'tier' ? m.account_storage_source_tier({ plan: usage.planName })
    : usage.quotaSource === 'account' ? m.account_storage_source_account()
      : m.account_storage_source_platform()

/**
 * The quota meter measures the live set only, which is what an upload is
 * checked against. The bin is reported next to it rather than inside it, so
 * "deleted" visibly frees space while the platform's own holding cost stays on
 * screen instead of disappearing. Over the quota, the notice above it says
 * what is blocked, until when, and the two ways out.
 */
export function StorageUsageSummary({ locale, m, usage, canUpgrade, onShowLargest }: StorageUsageSummaryProps) {
  const percent = usage.quotaBytes > 0 ? Math.min((usage.usedBytes / usage.quotaBytes) * 100, 100) : 0
  const fallbackExcess = usage.fallback ? usage.usedBytes - usage.fallback.quotaBytes : 0

  return (
    <div className="grid gap-3">
      {usage.overage
        ? <OverageNotice canUpgrade={canUpgrade} locale={locale} m={m} onShowLargest={onShowLargest} overage={usage.overage} />
        : usage.fallback && fallbackExcess > 0
          ? (
              <p className="m-0 flex items-start gap-2.5 rounded-md bg-muted px-4 py-3 text-xs leading-5 text-foreground-secondary">
                <CalendarClock aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
                <span>
                  {m.account_storage_fallback_notice({
                    date: formatDate(usage.fallback.at, locale),
                    excess: formatBytes(fallbackExcess, locale),
                    size: formatBytes(usage.fallback.quotaBytes, locale),
                  })}
                </span>
              </p>
            )
          : null}

      <section aria-label={m.account_storage_used_label()} className="grid gap-5 rounded-md border border-border p-5 max-md:p-4">
        <div className="grid gap-2.5">
          <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
            <span className="flex items-baseline gap-1.5 tabular-nums">
              <span className="text-2xl font-semibold tracking-tight text-foreground">
                {formatBytes(usage.usedBytes, locale)}
              </span>
              <span className="text-sm text-muted-foreground">/ {formatBytes(usage.quotaBytes, locale)}</span>
            </span>
            <span className="text-xs text-muted-foreground">{sourceLabel(usage, m)}</span>
          </div>
          <div
            aria-label={m.account_storage_used_label()}
            aria-valuemax={usage.quotaBytes}
            aria-valuemin={0}
            aria-valuenow={usage.usedBytes}
            className="h-1.5 overflow-hidden rounded-full bg-surface-container-highest"
            role="meter"
          >
            <div className={cn('h-full rounded-full transition-[width]', usageToneClassName(percent))} style={{ width: `${percent}%` }} />
          </div>
          <div className="flex flex-wrap items-center justify-between gap-2 text-xs text-muted-foreground">
            <span className="tabular-nums">{m.account_storage_percent_used({ percent: formatNumber(Math.round((usage.usedBytes / Math.max(usage.quotaBytes, 1)) * 100), locale) })}</span>
            {canUpgrade && !usage.overage
              ? (
                  <span className="flex items-center gap-1">
                    {m.account_storage_more_space()}
                    <Link className="group inline-flex items-center gap-0.5 text-foreground-secondary transition-colors hover:text-foreground" to="/account/membership">
                      {m.membership_recovery_upgrade()}
                      <ArrowUpRight aria-hidden="true" className="size-3 transition-transform group-hover:-translate-y-px group-hover:translate-x-px" />
                    </Link>
                  </span>
                )
              : null}
          </div>
        </div>

        <dl className="m-0 grid grid-cols-3 gap-px overflow-hidden rounded-md border border-border bg-border max-md:grid-cols-1">
          <SummaryTile bytes={usage.usedBytes} count={usage.objectCount} label={m.account_storage_summary_used()} locale={locale} m={m} />
          <SummaryTile bytes={usage.trashBytes} count={usage.trashObjectCount} label={m.account_storage_summary_trash()} locale={locale} m={m} />
          <SummaryTile bytes={usage.pendingPurgeBytes} count={usage.pendingPurgeObjectCount} label={m.account_storage_summary_pending()} locale={locale} m={m} />
        </dl>

        <p className="m-0 text-xs leading-5 text-muted-foreground">
          {usage.graceDays > 0
            ? m.account_storage_grace_note({ days: usage.graceDays })
            : m.account_storage_grace_note_immediate()}
        </p>
      </section>
    </div>
  )
}

function OverageNotice({ canUpgrade, locale, m, onShowLargest, overage }: {
  canUpgrade: boolean
  locale: MinaLocale
  m: WebMessages
  onShowLargest(): void
  overage: NonNullable<StorageUsage['overage']>
}) {
  const days = overage.cleanupAt ? daysUntil(overage.cleanupAt, Date.now()) : undefined
  return (
    <div className="grid gap-3 rounded-md border border-warning/30 bg-warning/5 px-4 py-3.5 sm:grid-cols-[minmax(0,1fr)_auto] sm:items-center" role="alert">
      <div className="grid min-w-0 gap-1">
        <p className="m-0 flex flex-wrap items-center gap-x-2 gap-y-0.5 text-sm font-medium text-foreground">
          <TriangleAlert aria-hidden="true" className="size-4 shrink-0 text-warning" />
          {m.account_storage_overage_title({ excess: formatBytes(overage.excessBytes, locale) })}
          {days !== undefined
            ? (
                <span className="text-xs font-normal text-warning tabular-nums">
                  {days > 0 ? m.account_storage_overage_days_left({ days }) : m.account_storage_overage_today()}
                </span>
              )
            : null}
        </p>
        <p className="m-0 text-xs leading-5 text-foreground-secondary">
          {overage.cleanupAt
            ? m.account_storage_overage_body({ date: formatDate(overage.cleanupAt, locale) })
            : m.account_storage_overage_body_no_cleanup()}
        </p>
      </div>
      <div className="flex flex-wrap gap-2">
        <Button onClick={onShowLargest} size="sm" type="button" variant="outline">{m.account_storage_overage_largest()}</Button>
        {canUpgrade
          ? <Button asChild size="sm"><Link to="/account/membership">{m.membership_recovery_upgrade()}</Link></Button>
          : null}
      </div>
    </div>
  )
}

function SummaryTile({ bytes, count, label, locale, m }: { bytes: number; count: number; label: string; locale: MinaLocale; m: WebMessages }) {
  return (
    <div className="grid gap-1 bg-background px-4 py-3">
      <dt className="text-xs text-muted-foreground">{label}</dt>
      <dd className="m-0 flex items-baseline justify-between gap-2">
        <span className="text-sm font-medium tabular-nums text-foreground">{formatBytes(bytes, locale)}</span>
        <span className="text-xs tabular-nums text-muted-foreground">{m.account_storage_summary_objects({ count: formatNumber(count, locale) })}</span>
      </dd>
    </div>
  )
}
