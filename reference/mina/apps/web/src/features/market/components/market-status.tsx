import type { MarketListingStatus, MarketReportStatus } from '@mina/contracts/modules/market'

import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { listingStatusLabel, reportStatusLabel } from '../domain/market-format'

export type StatusTone = 'success' | 'warning' | 'destructive' | 'neutral'

const dotClassName: Record<StatusTone, string> = {
  success: 'bg-success',
  warning: 'bg-warning',
  destructive: 'bg-destructive',
  neutral: 'bg-foreground-quaternary',
}

/** A status as the rest of the product writes it: a 6px dot and plain text, never a pill. */
export function StatusDot({ className, label, tone }: { className?: string | undefined; label: string; tone: StatusTone }) {
  return (
    <span className={cn('inline-flex min-w-0 items-center gap-1.5 text-caption text-foreground', className)}>
      <span aria-hidden="true" className={cn('size-1.5 shrink-0 rounded-full', dotClassName[tone])} />
      <span className="truncate">{label}</span>
    </span>
  )
}

export const listingTone = (status: MarketListingStatus): StatusTone =>
  status === 'published' ? 'success'
    : status === 'pending' ? 'warning'
      : status === 'suspended' || status === 'removed' ? 'destructive'
        : 'neutral'

export function ListingStatusLabel({ className, status }: { className?: string; status: MarketListingStatus }) {
  const { messages: m } = useI18n()
  return <StatusDot className={className} label={listingStatusLabel(status, m)} tone={listingTone(status)} />
}

export function ReportStatusLabel({ status }: { status: MarketReportStatus }) {
  const { messages: m } = useI18n()
  return <StatusDot label={reportStatusLabel(status, m)} tone={status === 'open' ? 'warning' : status === 'actioned' ? 'success' : 'neutral'} />
}
