import { useState, type ReactNode } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AdminMarketReviewQueueItem, AdminMarketVersionDetail } from '@mina/contracts/modules/market'
import { formatDateTime, formatRelativeTime } from '@mina/i18n'
import { ChevronRight, Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@mina/ui/components/sheet'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@mina/ui/components/table'
import { Textarea } from '@mina/ui/components/textarea'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { AdminPageShell } from '../../../admin/components/AdminPageShell'
import { DetailSection } from '../../../admin/components/AdminDetailSheet'
import { decideAdminVersion, getAdminVersion, listReviewQueue } from '../../api/market.client'
import { marketKeys } from '../../api/market-keys'
import { compareSections, contentSections } from '../../domain/content-diff'
import { chainLabel, kindLabel, localeLabel, priceLabel, visibilityLabel } from '../../domain/market-format'
import { useIsAdmin } from '../../hooks/use-market'
import { MarketThumb } from '../market-cover-card'
import { MarketEmptyState } from '../market-empty-state'
import { MarketExampleCard } from '../market-example-card'
import { MarketMarkdown } from '../market-markdown'
import { ListingStatusLabel, StatusDot } from '../market-status'

const REJECT_PRESETS = ['incomplete', 'misleading', 'prohibited', 'plagiarism'] as const
const DAY_MS = 86_400_000

/** New listings and new versions waiting for review, oldest first, each with how long it has waited. */
export function AdminMarketReviewPage() {
  const { messages: m, locale } = useI18n()
  const admin = useIsAdmin()
  const queue = useInfiniteQuery({
    queryKey: marketKeys.adminQueue(),
    queryFn: ({ pageParam }) => listReviewQueue(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor,
    enabled: admin,
  })
  const [selected, setSelected] = useState<AdminMarketReviewQueueItem>()
  const items = queue.data?.pages.flatMap(page => page.items) ?? []
  const oldest = items.reduce<string | undefined>((earliest, item) => !earliest || item.submittedAt < earliest ? item.submittedAt : earliest, undefined)
  return <AdminPageShell access="operate" title={m.admin_market_review_title()} description={m.admin_market_review_description()}>
    {items.length && oldest ? <p className="m-0 text-caption text-muted-foreground">
      {m.admin_market_review_summary({ count: queue.hasNextPage ? `${items.length}+` : String(items.length), time: formatRelativeTime(oldest, locale) })}
    </p> : null}
    <section className="min-w-0 overflow-hidden rounded-md border border-border">
      {queue.isPending ? <div className="grid gap-2 p-3"><Skeleton className="h-12" /><Skeleton className="h-12" /></div> : null}
      {queue.isError ? <p role="alert" className="m-0 p-4 text-sm text-destructive">{getErrorMessage(queue.error)}</p> : null}
      {queue.data && !items.length ? <MarketEmptyState compact mark="listing" title={m.admin_market_review_empty()} description={m.admin_market_review_empty_hint()} /> : null}
      {items.length ? <div className="overflow-x-auto"><Table className="min-w-[46rem]">
        <TableHeader><TableRow className="hover:bg-transparent">
          {[m.market_col_package(), m.market_col_kind(), m.admin_market_col_seller(), m.admin_market_col_waiting(), ''].map((label, index) =>
            <TableHead key={index} className="h-9 px-4 text-xs font-normal text-muted-foreground">{label}</TableHead>)}
        </TableRow></TableHeader>
        <TableBody>
          {items.map(item => {
            const overdue = Date.now() - Date.parse(item.submittedAt) > DAY_MS
            return <TableRow key={item.versionId} className="group cursor-pointer hover:bg-accent" onClick={() => setSelected(item)}>
              <TableCell className="px-4 py-2.5">
                <span className="flex min-w-0 items-center gap-3">
                  <MarketThumb cover={item.cover} kind={item.kind} className="w-14" />
                  <span className="grid min-w-0 gap-0.5">
                    <span className="truncate text-sm font-medium text-foreground">{item.title}</span>
                    <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                      <span>{item.versionNo === 1 ? m.admin_market_review_first() : m.admin_market_review_update({ no: item.versionNo })}</span>
                      {item.originListingId ? <span className="text-warning">{m.admin_market_copied_hint()}</span> : null}
                    </span>
                  </span>
                </span>
              </TableCell>
              <TableCell className="px-4 text-caption text-foreground-secondary">{kindLabel(item.kind, m)} · {localeLabel(item.locale, m)}</TableCell>
              <TableCell className="max-w-48 truncate px-4 text-caption text-foreground-secondary">{item.seller.name}</TableCell>
              <TableCell className={cn('px-4 text-caption tabular-nums', overdue ? 'text-warning' : 'text-muted-foreground')} title={formatDateTime(item.submittedAt, locale)}>
                {formatRelativeTime(item.submittedAt, locale)}
              </TableCell>
              <TableCell className="w-10 px-3"><ChevronRight aria-hidden="true" className="ml-auto size-4 text-foreground-quaternary transition-colors group-hover:text-foreground" /></TableCell>
            </TableRow>
          })}
        </TableBody>
      </Table></div> : null}
      {queue.hasNextPage ? <div className="flex justify-center border-t border-border p-2"><Button size="sm" variant="ghost" disabled={queue.isFetchingNextPage} onClick={() => void queue.fetchNextPage()}>{m.market_load_more()}</Button></div> : null}
    </section>
    <ReviewSheet item={selected} onClose={() => setSelected(undefined)} />
  </AdminPageShell>
}

function ReviewSheet({ item, onClose }: { item: AdminMarketReviewQueueItem | undefined; onClose(): void }) {
  const { messages: m } = useI18n()
  const queryClient = useQueryClient()
  const detail = useQuery({ queryKey: marketKeys.adminVersion(item?.versionId ?? ''), queryFn: () => getAdminVersion(item!.versionId), enabled: Boolean(item) })
  const [reason, setReason] = useState('')
  const [rejecting, setRejecting] = useState(false)
  const decide = useMutation({
    mutationFn: (decision: 'approve' | 'reject') => decideAdminVersion(item!.versionId, decision === 'approve' ? { decision } : { decision, reason: reason.trim() }),
    onSuccess: async () => {
      toast.success(m.admin_market_decided())
      setReason(''); setRejecting(false)
      await queryClient.invalidateQueries({ queryKey: marketKeys.admin() })
      await queryClient.invalidateQueries({ queryKey: marketKeys.listings() })
      onClose()
    },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const data = detail.data
  const presetLabel = (preset: typeof REJECT_PRESETS[number]) => ({ incomplete: m.admin_market_reject_incomplete(), misleading: m.admin_market_reject_misleading(), prohibited: m.admin_market_reject_prohibited(), plagiarism: m.admin_market_reject_plagiarism() })[preset]
  return <Sheet open={Boolean(item)} onOpenChange={open => { if (!open) { setRejecting(false); onClose() } }}>
    <SheetContent side="right" className="flex flex-col gap-0 data-[side=right]:w-full data-[side=right]:sm:max-w-2xl">
      <SheetHeader className="border-b border-border">
        <SheetTitle>{item?.title}</SheetTitle>
        <SheetDescription>{item ? [kindLabel(item.kind, m), localeLabel(item.locale, m), item.versionNo === 1 ? m.admin_market_review_first() : m.admin_market_review_update({ no: item.versionNo })].join(' · ') : ''}</SheetDescription>
      </SheetHeader>
      <div className="min-h-0 flex-1 overflow-y-auto">
        {detail.isPending ? <div className="grid gap-3 p-5"><Skeleton className="h-40" /><Skeleton className="h-24" /></div> : null}
        {detail.isError ? <p role="alert" className="m-0 p-5 text-sm text-destructive">{getErrorMessage(detail.error)}</p> : null}
        {data ? <VersionDetail data={data} /> : null}
      </div>
      {data ? <div className="grid gap-3 border-t border-border bg-background px-5 py-4">
        {rejecting ? <>
          <div role="group" aria-label={m.admin_market_reject_reason()} className="flex flex-wrap gap-1.5">
            {REJECT_PRESETS.map(preset => {
              const on = reason === presetLabel(preset)
              return <Button key={preset} size="sm" variant="outline" aria-pressed={on} className={cn(on && 'border-input bg-accent')} onClick={() => setReason(presetLabel(preset))}>{presetLabel(preset)}</Button>
            })}
          </div>
          <Textarea aria-label={m.admin_market_reject_reason()} placeholder={m.admin_market_reject_reason_placeholder()} value={reason} maxLength={500} onChange={event => setReason(event.target.value)} className="min-h-20" />
        </> : null}
        <div className="flex items-center justify-end gap-2">
          {rejecting ? <>
            <span className="mr-auto text-xs text-muted-foreground">{m.admin_market_reject_note()}</span>
            <Button variant="ghost" onClick={() => setRejecting(false)}>{m.market_cancel()}</Button>
            <Button variant="destructive" disabled={!reason.trim() || decide.isPending} onClick={() => decide.mutate('reject')}>{m.admin_market_reject_confirm()}</Button>
          </> : <>
            <Button variant="outline" onClick={() => setRejecting(true)}>{m.admin_market_reject()}</Button>
            <Button disabled={decide.isPending} onClick={() => decide.mutate('approve')}>{decide.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.admin_market_approve()}</Button>
          </>}
        </div>
      </div> : null}
    </SheetContent>
  </Sheet>
}

/** One submitted version as a reviewer reads it: what buyers will see, then the prompts with what changed. */
function VersionDetail({ data }: { data: AdminMarketVersionDetail }) {
  const { messages: m, locale } = useI18n()
  const [showAll, setShowAll] = useState(false)
  const labels = { chain: (key: string) => chainLabel(key, m), stage: (stage: number, title: string) => m.market_content_stage({ stage, title }) }
  const diff = compareSections(contentSections(data.content, labels), data.previousContent ? contentSections(data.previousContent, labels) : undefined)
  const changed = diff.changes.filter(section => section.change !== 'same')
  const shown = data.previousContent && !showAll ? changed : diff.changes
  const groups = groupSections(shown)
  const trial = data.listing.kind === 'script'
    ? (data.version.trialScope.stages ?? []).map(stage => data.coverage.stages?.find(item => item.stage === stage)?.title || m.market_stage_number({ stage }))
    : (data.version.trialScope.chains ?? []).map(chain => chainLabel(chain, m))
  const facts: Array<{ label: string; value: ReactNode; wide?: boolean }> = [
    { label: m.admin_market_col_seller(), value: data.listing.seller.name },
    { label: m.market_col_status(), value: <ListingStatusLabel status={data.listing.status} /> },
    { label: m.market_col_price(), value: priceLabel(data.listing.price, locale, m) },
    { label: m.market_editor_visibility_label(), value: visibilityLabel(data.listing.visibility, m) },
    { label: m.admin_market_language(), value: localeLabel(data.listing.locale, m) },
    { label: m.admin_market_first_published(), value: data.listing.firstPublishedAt ? formatDateTime(data.listing.firstPublishedAt, locale) : m.admin_market_never_published() },
    { label: m.market_editor_trial_label(), value: trial.length ? trial.join(m.market_list_separator()) : '—', wide: true },
  ]
  return <div className="grid">
    <section className="grid gap-5 px-5 py-5">
      <div className="grid gap-4 sm:grid-cols-[11rem_minmax(0,1fr)]">
        <MarketThumb cover={data.version.cover} kind={data.listing.kind} className="w-full rounded-md" />
        <div className="grid min-w-0 content-start gap-2.5">
          <p className="m-0 text-caption leading-6 text-foreground">{data.version.summary || <span className="text-muted-foreground">—</span>}</p>
          {data.version.tags.length ? <div className="flex flex-wrap gap-1">{data.version.tags.map(tag => <Badge key={tag.id} variant="secondary">{tag.label}</Badge>)}</div> : null}
          {data.version.changelog ? <div className="grid gap-0.5 border-l-2 border-border pl-3">
            <span className="text-xs text-muted-foreground">{m.market_editor_changelog()}</span>
            <p className="m-0 text-caption leading-6 whitespace-pre-wrap text-foreground-secondary">{data.version.changelog}</p>
          </div> : null}
        </div>
      </div>
      <dl className="m-0 grid grid-cols-3 gap-x-6 gap-y-3.5 border-t border-border pt-4 max-sm:grid-cols-2">
        {facts.map(fact => <div key={fact.label} className={cn('grid min-w-0 gap-0.5', fact.wide && 'col-span-full')}>
          <dt className="text-xs text-muted-foreground">{fact.label}</dt>
          <dd className="m-0 min-w-0 truncate text-caption text-foreground">{fact.value}</dd>
        </div>)}
      </dl>
      {data.origin ? <div className="flex items-start gap-2 rounded-md bg-muted px-3 py-2.5 text-xs leading-5 text-foreground-secondary">
        <span aria-hidden="true" className="mt-1.5 size-1.5 shrink-0 rounded-full bg-warning" />
        {m.admin_market_origin({ title: data.origin.title, date: data.origin.firstPublishedAt ? formatDateTime(data.origin.firstPublishedAt, locale) : '—' })}
      </div> : null}
    </section>

    <section aria-labelledby="review-content-title" className="grid gap-3 border-t border-border px-5 py-4">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 id="review-content-title" className="m-0 text-xs font-medium text-foreground-secondary">{m.admin_market_content()}</h3>
        {data.previousContent ? <span className="flex items-center gap-2 text-xs text-muted-foreground">
          {m.admin_market_changed_count({ changed: changed.length, total: diff.changes.length })}
          <Button size="xs" variant="ghost" onClick={() => setShowAll(value => !value)}>{showAll ? m.admin_market_show_changed() : m.admin_market_show_all()}</Button>
        </span> : <span className="text-xs text-muted-foreground">{m.admin_market_sections_count({ count: diff.changes.length })}</span>}
      </div>
      {groups.map(group => <div key={group.title} className="grid gap-1">
        {group.title ? <span className="px-1 pt-1 text-xs text-muted-foreground">{group.title}</span> : null}
        <div className="grid overflow-hidden rounded-md border border-border">
          {group.sections.map((section, index) => <details key={section.key} open={section.change !== 'same'} className={cn('group', index > 0 && 'border-t border-border')}>
            <summary className="flex cursor-pointer list-none items-center gap-2 px-3 py-2 text-caption transition-colors hover:bg-accent [&::-webkit-details-marker]:hidden">
              <ChevronRight aria-hidden="true" className="size-3.5 shrink-0 text-muted-foreground transition-transform group-open:rotate-90" />
              <span className="min-w-0 flex-1 truncate text-foreground">{section.name}</span>
              {section.change === 'added' ? <StatusDot className="text-xs" tone="success" label={m.admin_market_added()} />
                : section.change === 'changed' ? <StatusDot className="text-xs" tone="warning" label={m.admin_market_changed()} /> : null}
              <span className="shrink-0 text-xs text-muted-foreground tabular-nums">{m.admin_market_chars({ count: section.text.length })}</span>
            </summary>
            <div className="grid gap-2 px-3 pb-3 pl-8">
              <pre className="m-0 max-h-72 overflow-y-auto rounded-md bg-muted px-3 py-2.5 font-sans text-caption leading-6 whitespace-pre-wrap text-foreground">{section.text}</pre>
              {section.previousText !== undefined ? <details className="group/previous">
                <summary className="w-fit cursor-pointer rounded-sm text-xs text-muted-foreground hover:text-foreground">{m.admin_market_show_previous()}</summary>
                <pre className="m-0 mt-1.5 max-h-48 overflow-y-auto rounded-md border border-border px-3 py-2.5 font-sans text-caption leading-6 whitespace-pre-wrap text-muted-foreground">{section.previousText}</pre>
              </details> : null}
            </div>
          </details>)}
        </div>
      </div>)}
      {data.previousContent && !shown.length ? <p className="m-0 text-caption text-muted-foreground">{m.admin_market_no_prompt_changes()}</p> : null}
      {diff.removed.length ? <p className="m-0 flex items-start gap-2 text-xs leading-5 text-muted-foreground">
        <span aria-hidden="true" className="mt-1.5 size-1.5 shrink-0 rounded-full bg-destructive" />
        {m.admin_market_removed({ titles: diff.removed.map(section => section.title).join(m.market_list_separator()) })}
      </p> : null}
    </section>

    <div className="border-t border-border py-1">
      <DetailSection title={m.market_tab_about()} collapsible>
        {data.version.description ? <MarketMarkdown>{data.version.description}</MarketMarkdown> : <span className="text-sm text-muted-foreground">—</span>}
      </DetailSection>
      {data.version.examples.length ? <DetailSection title={m.market_tab_examples()} count={data.version.examples.length} collapsible>
        <div className="grid gap-3">{data.version.examples.map((example, index) => <MarketExampleCard key={index} example={example} index={index} />)}</div>
      </DetailSection> : null}
      {data.sellerListings.length ? <DetailSection title={m.admin_market_seller_listings()} count={data.sellerListings.length} collapsible>
        <ul className="m-0 grid list-none gap-1 p-0">{data.sellerListings.map(listing => <li key={listing.id} className="flex items-center justify-between gap-3 py-1">
          <span className="min-w-0 truncate text-caption">{listing.title}</span><ListingStatusLabel status={listing.status} className="text-xs" />
        </li>)}</ul>
      </DetailSection> : null}
    </div>
  </div>
}

/** Sections titled "Chain · module" fall under their chain; script stages stand on their own. */
function groupSections<T extends { title: string }>(sections: T[]): Array<{ title: string; sections: Array<T & { name: string }> }> {
  const groups = new Map<string, Array<T & { name: string }>>()
  for (const section of sections) {
    const split = section.title.indexOf(' · ')
    const group = split > 0 ? section.title.slice(0, split) : ''
    const name = split > 0 ? section.title.slice(split + 3) : section.title
    groups.set(group, [...(groups.get(group) ?? []), { ...section, name }])
  }
  return [...groups].map(([title, items]) => ({ title, sections: items }))
}
