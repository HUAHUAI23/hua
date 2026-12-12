import { formatDate } from '@mina/i18n'
import { Link } from '@tanstack/react-router'
import { ArrowRight } from 'lucide-react'

import { Button } from '@mina/ui/components/button'
import { Skeleton } from '@mina/ui/components/skeleton'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { AccountPageShell } from '../../account/components/account-page-shell'
import { reportReasonLabel } from '../domain/market-format'
import { useMyMarketReports } from '../hooks/use-market'
import { MarketEmptyState } from './market-empty-state'
import { ReportStatusLabel } from './market-status'

/** The reader's reports and what became of them: one row each, the outcome under the reason. */
export function MarketMyReportsPage() {
  const { messages: m, locale } = useI18n()
  const reports = useMyMarketReports()
  const items = reports.data?.pages.flatMap(page => page.items) ?? []
  return <AccountPageShell title={m.market_reports_title()} contentClassName="max-w-4xl gap-4">
    <h1 className="sr-only">{m.market_reports_title()}</h1>
    {reports.isPending ? <div className="grid gap-2"><Skeleton className="h-16" /><Skeleton className="h-16" /></div> : null}
    {reports.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(reports.error)}</p> : null}
    {!reports.isPending && !reports.isError && !items.length ? <MarketEmptyState
      mark="flag"
      title={m.market_reports_empty()}
      description={m.market_reports_empty_hint()}
      actions={<Button asChild variant="outline"><Link to="/market">{m.market_browse()}<ArrowRight aria-hidden="true" /></Link></Button>}
    /> : null}
    {items.length ? <ol className="m-0 grid list-none divide-y divide-border overflow-hidden rounded-md border border-border p-0">
      {items.map(report => <li key={report.id} className="grid gap-1.5 px-4 py-3.5">
        <div className="flex min-w-0 items-center gap-3">
          <Link to="/market/$listingId" params={{ listingId: report.listing.id }}
            className="min-w-0 truncate rounded-sm text-sm font-medium text-foreground hover:underline hover:underline-offset-2 focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">{report.listing.title}</Link>
          <span className="ml-auto shrink-0"><ReportStatusLabel status={report.status} /></span>
        </div>
        <p className="m-0 flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">
          <span>{report.targetType === 'review' ? m.market_report_target_review() : m.market_report_target_listing()} · {reportReasonLabel(report.reason, m)}</span>
          <span className="tabular-nums">{formatDate(report.createdAt, locale)}</span>
        </p>
        {report.resolution ? <p className="m-0 rounded-md bg-muted px-3 py-2 text-xs leading-5 text-foreground-secondary">{report.resolution}</p> : null}
      </li>)}
    </ol> : null}
    {reports.hasNextPage ? <Button variant="ghost" className="w-fit" disabled={reports.isFetchingNextPage} onClick={() => void reports.fetchNextPage()}>{m.market_load_more()}</Button> : null}
  </AccountPageShell>
}
