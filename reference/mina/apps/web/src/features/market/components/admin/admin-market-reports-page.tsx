import { useState } from 'react'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { AdminMarketReport, ResolveMarketReport } from '@mina/contracts/modules/market'
import { formatDate, formatDateTime, formatRelativeTime } from '@mina/i18n'
import { ChevronRight, Loader2, Star } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'
import { Label } from '@mina/ui/components/label'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@mina/ui/components/sheet'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@mina/ui/components/table'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { AdminFilterBar } from '../../../admin/components/AdminFilterBar'
import { AdminFilterSelect } from '../../../admin/components/AdminFilterSelect'
import { AdminPageShell } from '../../../admin/components/AdminPageShell'
import { DetailFacts, DetailSection } from '../../../admin/components/AdminDetailSheet'
import { listAdminReports, resolveAdminReport } from '../../api/market.client'
import { marketKeys } from '../../api/market-keys'
import { reportReasonLabel, reportStatusLabel, versionStatusLabel } from '../../domain/market-format'
import { useIsAdmin } from '../../hooks/use-market'
import { MarketEmptyState } from '../market-empty-state'
import { ReportStatusLabel, StatusDot } from '../market-status'

/** Reports, open ones first. A plagiarism report shows both sides' publication history side by side. */
export function AdminMarketReportsPage() {
  const { messages: m, locale } = useI18n()
  const admin = useIsAdmin()
  const [status, setStatus] = useState('open')
  const [targetType, setTargetType] = useState('')
  const query = { status: status || undefined, targetType: targetType || undefined }
  const reports = useInfiniteQuery({
    queryKey: marketKeys.adminReports(query),
    queryFn: ({ pageParam }) => listAdminReports(query, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor,
    enabled: admin,
  })
  const [selected, setSelected] = useState<AdminMarketReport>()
  const items = reports.data?.pages.flatMap(page => page.items) ?? []
  return <AdminPageShell access="operate" title={m.admin_market_reports_title()} description={m.admin_market_reports_description()}>
    <section className="min-w-0 overflow-hidden rounded-md border border-border">
      <AdminFilterBar active={status !== 'open' || Boolean(targetType)} resetLabel={m.market_clear_filters()} onReset={() => { setStatus('open'); setTargetType('') }}>
        <AdminFilterSelect label={m.market_col_status()} allLabel={m.market_tags_all()} value={status} options={(['open', 'dismissed', 'actioned'] as const).map(value => ({ value, label: reportStatusLabel(value, m) }))} onChange={setStatus} />
        <AdminFilterSelect label={m.admin_market_report_target()} allLabel={m.market_tags_all()} value={targetType} options={[{ value: 'listing', label: m.admin_market_target_listing() }, { value: 'review', label: m.admin_market_target_review() }]} onChange={setTargetType} />
      </AdminFilterBar>
      {reports.isPending ? <div className="grid gap-2 p-4"><Skeleton className="h-9" /></div> : null}
      {reports.isError ? <p role="alert" className="m-0 p-4 text-sm text-destructive">{getErrorMessage(reports.error)}</p> : null}
      {reports.data && !items.length ? <MarketEmptyState compact mark="flag" title={status === 'open' ? m.admin_market_reports_empty_open() : m.admin_market_reports_empty()} description={m.admin_market_reports_empty_hint()} /> : null}
      {items.length ? <div className="overflow-x-auto"><Table className="min-w-[52rem]">
        <TableHeader><TableRow className="hover:bg-transparent">
          {[m.admin_market_report_subject(), m.market_report_reason(), m.admin_market_reporter(), m.market_col_status(), m.market_col_date(), ''].map((label, index) =>
            <TableHead key={index} className="h-9 px-4 text-xs font-normal text-muted-foreground">{label}</TableHead>)}
        </TableRow></TableHeader>
        <TableBody>
          {items.map(report => <TableRow key={report.id} className="group cursor-pointer hover:bg-accent" onClick={() => setSelected(report)}>
            <TableCell className="max-w-80 px-4 py-2.5">
              <span className="grid min-w-0 gap-0.5">
                <span className="truncate text-sm font-medium text-foreground">{report.listing.title}</span>
                <span className="truncate text-xs text-muted-foreground">{report.targetType === 'review'
                  ? m.admin_market_report_on_review({ excerpt: report.review?.body || '—' })
                  : m.admin_market_target_listing()}</span>
              </span>
            </TableCell>
            <TableCell className="px-4 text-caption text-foreground">{reportReasonLabel(report.reason, m)}</TableCell>
            <TableCell className="max-w-40 truncate px-4 text-caption text-foreground-secondary">{report.reporter.name}</TableCell>
            <TableCell className="px-4"><ReportStatusLabel status={report.status} /></TableCell>
            <TableCell className="px-4 text-caption text-muted-foreground tabular-nums" title={formatDateTime(report.createdAt, locale)}>{formatRelativeTime(report.createdAt, locale)}</TableCell>
            <TableCell className="w-10 px-3"><ChevronRight aria-hidden="true" className="ml-auto size-4 text-foreground-quaternary transition-colors group-hover:text-foreground" /></TableCell>
          </TableRow>)}
        </TableBody>
      </Table></div> : null}
      {reports.hasNextPage ? <div className="flex justify-center border-t border-border p-2"><Button size="sm" variant="ghost" onClick={() => void reports.fetchNextPage()}>{m.market_load_more()}</Button></div> : null}
    </section>
    <ReportSheet report={selected} onClose={() => setSelected(undefined)} />
  </AdminPageShell>
}

function ReportSheet({ report, onClose }: { report: AdminMarketReport | undefined; onClose(): void }) {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const [action, setAction] = useState<ResolveMarketReport['action']>('dismiss')
  const [resolution, setResolution] = useState('')
  const [revoke, setRevoke] = useState(true)
  const [refund, setRefund] = useState(true)
  const resolve = useMutation({
    mutationFn: () => {
      const text = resolution.trim()
      const input: ResolveMarketReport = action === 'remove' ? { action, resolution: text, revokeLicenses: revoke, refund } : { action, resolution: text }
      return resolveAdminReport(report!.id, input)
    },
    onSuccess: async () => { toast.success(m.admin_market_action_done()); setResolution(''); await queryClient.invalidateQueries({ queryKey: marketKeys.admin() }); onClose() },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const actions = report?.targetType === 'review' ? (['dismiss', 'hide_review'] as const) : (['dismiss', 'suspend', 'remove'] as const)
  const actionLabel = (value: ResolveMarketReport['action']) => ({ dismiss: m.admin_market_dismiss(), suspend: m.admin_market_suspend(), remove: m.admin_market_remove(), hide_review: m.admin_market_hide_review() })[value]
  const actionHint = (value: ResolveMarketReport['action']) => ({ dismiss: m.admin_market_dismiss_hint(), suspend: m.admin_market_suspend_hint(), remove: m.admin_market_remove_hint(), hide_review: m.admin_market_hide_review_hint() })[value]
  return <Sheet open={Boolean(report)} onOpenChange={open => { if (!open) onClose() }}>
    <SheetContent side="right" className="flex flex-col gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
      <SheetHeader className="border-b border-border">
        <SheetTitle>{report?.listing.title}</SheetTitle>
        <SheetDescription>{report ? `${reportReasonLabel(report.reason, m)} · ${report.targetType === 'listing' ? m.admin_market_target_listing() : m.admin_market_target_review()}` : ''}</SheetDescription>
      </SheetHeader>
      {report ? <div className="min-h-0 flex-1 overflow-y-auto">
        <section className="px-5 py-4">
          <DetailFacts items={[
            { label: m.admin_market_report_target(), value: report.targetType === 'listing' ? m.admin_market_target_listing() : m.admin_market_target_review() },
            { label: m.admin_market_reporter(), value: report.reporter.name },
            { label: m.market_col_date(), value: formatDateTime(report.createdAt, locale) },
            { label: m.market_col_status(), value: <ReportStatusLabel status={report.status} /> },
            ...(report.details ? [{ label: m.market_report_details(), value: <span className="whitespace-pre-wrap">{report.details}</span>, wide: true }] : []),
          ]} />
        </section>
        {report.review ? <div className="border-t border-border"><DetailSection title={m.admin_market_target_review()}>
          <div className="grid gap-1.5 rounded-md bg-muted px-3 py-2.5">
            <span className="flex items-center gap-0.5 text-foreground-secondary" aria-label={m.market_rating_label({ rating: report.review.rating })}>
              {Array.from({ length: 5 }, (_, index) => <Star key={index} aria-hidden="true" className={cn('size-3.5', index < report.review!.rating ? 'fill-current' : 'text-foreground-faint')} />)}
            </span>
            <p className="m-0 text-caption leading-6 whitespace-pre-wrap text-foreground">{report.review.body || '—'}</p>
          </div>
        </DetailSection></div> : null}
        {report.timeline.length ? <div className="border-t border-border"><DetailSection title={m.admin_market_timeline()}>
          <p className="m-0 -mt-1 text-xs leading-5 text-muted-foreground">{m.admin_market_timeline_hint()}</p>
          <div className="grid gap-3 sm:grid-cols-2">
            {report.timeline.map(side => <TimelineSide key={side.listingId} side={side} reported={side.listingId === report.listing.id}
              earliest={earliestSide(report.timeline) === side.listingId} />)}
          </div>
        </DetailSection></div> : null}
        {report.resolution ? <div className="border-t border-border"><DetailSection title={m.admin_market_resolution()}>
          <p className="m-0 text-caption leading-6 text-foreground">{report.resolution}</p>
        </DetailSection></div> : null}
      </div> : null}
      {report?.status === 'open' ? <div className="grid gap-3 border-t border-border bg-background px-5 py-4">
        <div role="radiogroup" aria-label={m.admin_market_resolve()} className="grid gap-2 sm:grid-cols-3">
          {actions.map(value => <button key={value} type="button" role="radio" aria-checked={action === value} onClick={() => setAction(value)}
            className={cn('grid gap-0.5 rounded-md border px-3 py-2 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
              action === value ? 'border-primary' : 'border-border')}>
            <span className={cn('text-caption font-medium', value === 'remove' ? 'text-destructive' : 'text-foreground')}>{actionLabel(value)}</span>
            <span className="text-xs leading-5 text-muted-foreground">{actionHint(value)}</span>
          </button>)}
        </div>
        {action === 'remove' ? <div className="flex flex-wrap gap-x-5 gap-y-1.5 text-sm">
          <Label className="flex items-center gap-2 font-normal"><Checkbox checked={revoke} onCheckedChange={value => setRevoke(value === true)} />{m.admin_market_revoke()}</Label>
          <Label className="flex items-center gap-2 font-normal"><Checkbox checked={refund} onCheckedChange={value => setRefund(value === true)} />{m.admin_market_refund_all()}</Label>
        </div> : null}
        <Textarea aria-label={m.admin_market_resolution()} placeholder={m.admin_market_resolution_placeholder()} value={resolution} maxLength={500} onChange={event => setResolution(event.target.value)} className="min-h-20" />
        <div className="flex justify-end">
          <Button variant={action === 'remove' ? 'destructive' : 'default'} disabled={!resolution.trim() || resolve.isPending} onClick={() => resolve.mutate()}>
            {resolve.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.admin_market_resolve_with({ action: actionLabel(action) })}
          </Button>
        </div>
      </div> : null}
    </SheetContent>
  </Sheet>
}

type TimelineEntry = AdminMarketReport['timeline'][number]

/** The listing that went live first, the usual evidence of whose work came first. */
const earliestSide = (sides: TimelineEntry[]): string | undefined =>
  sides.filter(side => side.firstPublishedAt).sort((a, b) => a.firstPublishedAt!.localeCompare(b.firstPublishedAt!))[0]?.listingId

function TimelineSide({ side, reported, earliest }: { side: TimelineEntry; reported: boolean; earliest: boolean }) {
  const { messages: m, locale } = useI18n()
  return <div className={cn('grid content-start gap-2.5 rounded-md border p-3.5', earliest ? 'border-input' : 'border-border')}>
    <div className="flex items-center justify-between gap-2">
      <span className="text-xs text-muted-foreground">{reported ? m.admin_market_side_reported() : m.admin_market_side_other()}</span>
      {earliest ? <StatusDot className="text-xs" tone="success" label={m.admin_market_side_earliest()} /> : null}
    </div>
    <div className="grid gap-0.5">
      <span className="truncate text-sm font-medium text-foreground">{side.title}</span>
      <span className="truncate text-xs text-muted-foreground">{side.seller.name}</span>
    </div>
    <div className="grid gap-0.5">
      <span className="text-xs text-muted-foreground">{m.admin_market_first_published()}</span>
      <span className="text-caption text-foreground tabular-nums">{side.firstPublishedAt ? formatDateTime(side.firstPublishedAt, locale) : m.admin_market_never_published()}</span>
    </div>
    <ol className="m-0 grid list-none gap-1 border-t border-border-subtle p-0 pt-2">
      {side.versions.map(version => <li key={version.versionNo} className="flex items-center justify-between gap-2 text-xs">
        <span className="text-foreground-secondary">{m.market_version_no({ no: version.versionNo })} · {versionStatusLabel(version.status, m)}</span>
        <span className="text-muted-foreground tabular-nums">{formatDate(version.submittedAt, locale)}</span>
      </li>)}
    </ol>
  </div>
}
