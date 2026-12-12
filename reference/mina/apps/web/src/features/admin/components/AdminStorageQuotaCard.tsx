import type { AdminUserStorageOverview } from '@mina/contracts/modules/admin'
import { formatDate, formatNumber, type MinaLocale } from '@mina/i18n'
import { SlidersHorizontal } from 'lucide-react'

import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { Skeleton } from '@mina/ui/components/skeleton'
import { cn } from '@mina/ui/lib/utils'

import type { WebMessages } from '../../../lib/i18n-messages'
import {
  formatBytes,
  mediaKindLabel,
  mediaPurposeLabel,
  usageToneClassName,
} from '../../storage/domain/storage-domain'

interface AdminStorageQuotaCardProps {
  isLoading: boolean
  locale: MinaLocale
  m: WebMessages
  onEditQuota(): void
  overview: AdminUserStorageOverview | undefined
}

/**
 * Usage against the ceiling, then what the usage is made of. The breakdown is
 * the actionable half: an account at 98% on task outputs is a different
 * conversation from one at 98% on uploads it could clear itself.
 */
export function AdminStorageQuotaCard({
  isLoading,
  locale,
  m,
  onEditQuota,
  overview,
}: AdminStorageQuotaCardProps) {
  if (isLoading || !overview) {
    return <Skeleton className="h-44 rounded-md" />
  }

  const percent = overview.quotaBytes > 0
    ? Math.min((overview.usedBytes / overview.quotaBytes) * 100, 100)
    : 100

  return (
    <section className="grid gap-4 rounded-md border border-border p-5">
      <header className="flex flex-wrap items-start justify-between gap-3">
        <div className="grid gap-1.5">
          <div className="flex flex-wrap items-center gap-2">
            <h2 className="m-0 text-sm font-semibold text-foreground">{overview.planName}</h2>
            <Badge
              className={cn(
                'rounded-md',
                overview.quotaSource === 'account'
                  ? 'border-primary/30 bg-primary/10 text-primary'
                  : 'border-border bg-surface-container-high text-foreground-secondary',
              )}
              variant="outline"
            >
              {overview.quotaSource === 'account'
                ? m.storage_quota_source_account()
                : overview.quotaSource === 'tier'
                  ? m.storage_quota_source_tier()
                  : m.storage_quota_source_platform()}
            </Badge>
          </div>
          <p className="m-0 text-sm text-muted-foreground">
            {m.storage_usage_percent({ percent: formatNumber(Math.round(percent), locale) })}
          </p>
          {overview.overage
            ? (
                <p className="m-0 text-xs text-destructive tabular-nums">
                  {m.account_storage_overage_title({ excess: formatBytes(overview.overage.excessBytes, locale) })}
                  {overview.overage.cleanupAt ? ` · ${formatDate(overview.overage.cleanupAt, locale)}` : ''}
                </p>
              )
            : null}
        </div>
        <Button onClick={onEditQuota} size="sm" type="button" variant="ghost">
          <SlidersHorizontal aria-hidden="true" />
          {m.storage_quota_edit()}
        </Button>
      </header>

      <div className="h-1.5 overflow-hidden rounded-full bg-surface-container-highest">
        <div
          aria-hidden="true"
          className={cn('h-full rounded-full transition-[width]', usageToneClassName(percent))}
          style={{ width: `${percent}%` }}
        />
      </div>

      <dl className="grid grid-cols-4 gap-3 max-sm:grid-cols-2">
        <Stat label={m.storage_used()} value={formatBytes(overview.usedBytes, locale)} />
        <Stat label={m.storage_quota()} value={formatBytes(overview.quotaBytes, locale)} />
        <Stat label={m.storage_objects()} value={formatNumber(overview.objectCount, locale)} />
        <Stat
          label={m.storage_deleted_bytes()}
          value={formatBytes(overview.deletedBytes, locale)}
        />
      </dl>

      <div className="grid grid-cols-2 gap-4 border-t border-border-subtle pt-4 max-sm:grid-cols-1">
        <Breakdown
          items={overview.byKind.map((item) => ({ ...item, label: mediaKindLabel(item.key, m) }))}
          locale={locale}
          m={m}
          title={m.storage_breakdown_kind()}
          total={overview.usedBytes}
        />
        <Breakdown
          items={overview.byPurpose.map((item) => ({ ...item, label: mediaPurposeLabel(item.key, m) }))}
          locale={locale}
          m={m}
          title={m.storage_breakdown_purpose()}
          total={overview.usedBytes}
        />
      </div>
    </section>
  )
}

function Stat({ label, value }: { label: string; value: string }) {
  return (
    <div className="grid gap-0.5">
      <dt className="text-micro text-muted-foreground">{label}</dt>
      <dd className="m-0 text-sm font-semibold tabular-nums text-foreground">{value}</dd>
    </div>
  )
}

function Breakdown({
  items,
  locale,
  m,
  title,
  total,
}: {
  items: Array<{ byteSize: number; key: string; label: string; objectCount: number }>
  locale: MinaLocale
  m: WebMessages
  title: string
  total: number
}) {
  return (
    <section className="grid content-start gap-2">
      <h3 className="m-0 text-xs font-medium text-foreground-secondary">{title}</h3>
      {items.length === 0 ? (
        <p className="m-0 text-xs text-muted-foreground">{m.storage_breakdown_empty()}</p>
      ) : (
        <ul className="m-0 grid list-none gap-1.5 p-0">
          {items.map((item) => (
            <li className="grid gap-1" key={item.key}>
              <div className="flex items-baseline justify-between gap-3">
                <span className="truncate text-xs text-foreground-secondary">{item.label}</span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  {formatBytes(item.byteSize, locale)}
                </span>
              </div>
              <div className="h-1 overflow-hidden rounded-full bg-surface-container-high">
                <div
                  aria-hidden="true"
                  className="h-full rounded-full bg-foreground-quaternary"
                  style={{ width: `${total > 0 ? Math.min((item.byteSize / total) * 100, 100) : 0}%` }}
                />
              </div>
            </li>
          ))}
        </ul>
      )}
    </section>
  )
}
