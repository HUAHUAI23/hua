import { useState } from 'react'
import type { MarketListingDetail } from '@mina/contracts/modules/market'
import { formatDate } from '@mina/i18n'
import { Link } from '@tanstack/react-router'
import { ArrowLeft, ArrowRight, Check, Eye, Flag, Lock, MoreHorizontal, SquarePen, Star } from 'lucide-react'

import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@mina/ui/components/tabs'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { MediaImage } from '../../../components/media/MediaImage'
import { getErrorMessage } from '../../../lib/http'
import { useMarketListing } from '../hooks/use-market'
import { chainLabel, groupChainsByFamily, kindLabel, localeLabel, priceLabel, versionStatusLabel } from '../domain/market-format'
import { marketUseLink } from '../domain/market-links'
import { MarketContentDialog } from './market-content-dialog'
import { CoverFallback } from './market-cover-card'
import { MarketExampleCard } from './market-example-card'
import { MarketMarkdown } from './market-markdown'
import { MarketPurchaseDialog } from './market-purchase-dialog'
import { MarketReportDialog } from './market-report-dialog'
import { MarketReviews } from './market-reviews'
import { ListingStatusLabel } from './market-status'
import { MarketTrialPanel } from './market-trial-panel'

/**
 * A listing: the cover and the facts on the left with the reading tabs below, the trial on the
 * right, and one action bar along the bottom whose single main button follows the reader's state
 * (buy, claim, use).
 */
export function MarketListingPage({ listingId }: { listingId: string }) {
  const { messages: m, locale } = useI18n()
  const listing = useMarketListing(listingId)
  const [buying, setBuying] = useState(false)
  const [reading, setReading] = useState(false)
  const [report, setReport] = useState<{ type: 'listing' | 'review'; id: string }>()

  if (listing.isPending) return <PageFrame><Skeleton className="aspect-[3/2] w-full max-w-3xl" /><Skeleton className="h-6 w-64" /></PageFrame>
  if (listing.isError) return <PageFrame><p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(listing.error)}</p></PageFrame>
  const item = listing.data
  const actions = { onBuy: () => setBuying(true), onRead: () => setReading(true), onReport: () => setReport({ type: 'listing', id: item.id }) }
  return <div className="flex h-full min-h-0 flex-col bg-surface-container-lowest">
    <div className="min-h-0 flex-1 overflow-y-auto px-6 py-5 [scrollbar-gutter:stable] max-md:px-4 max-md:py-4">
      <div className="mx-auto grid w-full max-w-7xl gap-5 pb-8">
        <Link to="/market" className="flex w-fit items-center gap-1.5 rounded-md px-1 text-xs text-muted-foreground hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
          <ArrowLeft aria-hidden="true" className="size-3.5" />{m.market_back()}
        </Link>
        <div className="grid items-start gap-8 lg:grid-cols-[minmax(0,1fr)_21rem]">
          <div className="grid min-w-0 gap-5">
            <div className="aspect-[3/2] overflow-hidden rounded-md border border-border bg-muted">
              {item.cover ? <MediaImage source={{ type: 'url', url: item.cover.hero }} alt="" className="size-full object-cover" fallback={<CoverFallback kind={item.kind} />} /> : <CoverFallback kind={item.kind} />}
            </div>
            <header className="grid gap-2">
              {item.status !== 'published' ? <ListingStatusLabel status={item.status} /> : null}
              <h1 className="m-0 text-xl font-semibold leading-7 text-foreground">{item.title}</h1>
              <p className="m-0 text-sm leading-6 text-foreground-secondary">{item.summary}</p>
              <p className="m-0 flex flex-wrap items-center gap-x-3 gap-y-1 text-xs text-muted-foreground">
                <span className="font-medium text-foreground">{item.seller.name}</span>
                <span>{kindLabel(item.kind, m)} · {localeLabel(item.locale, m)}</span>
                {item.ratingCount ? <span className="flex items-center gap-1 tabular-nums"><Star aria-hidden="true" className="size-3" />{item.ratingAvg.toFixed(1)} ({item.ratingCount})</span> : null}
                <span className="tabular-nums">{m.market_sales({ count: item.salesCount })}</span>
                {item.lastVersionAt ? <span className="tabular-nums">{m.market_updated_at({ date: formatDate(item.lastVersionAt, locale) })}</span> : null}
                {item.visibility === 'hidden' ? <span className="flex items-center gap-1"><Lock aria-hidden="true" className="size-3" />{m.market_hidden_short()}</span> : null}
              </p>
              {item.tags.length ? <div className="flex flex-wrap gap-1">{item.tags.map(tag => <Badge key={tag.id} variant="secondary">{tag.label}</Badge>)}</div> : null}
            </header>
            <ListingTabs item={item} onReportReview={id => setReport({ type: 'review', id })} />
          </div>
          <div className="grid gap-4 lg:sticky lg:top-0">
            <PurchaseCard item={item} {...actions} />
            <MarketTrialPanel listing={item} />
          </div>
        </div>
      </div>
    </div>

    <MobileActionBar item={item} {...actions} />
    <MarketPurchaseDialog listing={item} open={buying} onClose={() => setBuying(false)} />
    <MarketContentDialog listing={{ id: item.id, title: item.title, ...(item.purchase?.status === 'active' && !item.isSeller ? { purchaseId: item.purchase.id } : {}) }} open={reading} onClose={() => setReading(false)} />
    <MarketReportDialog target={report} onClose={() => setReport(undefined)} />
  </div>
}

function PageFrame({ children }: { children: React.ReactNode }) {
  return <div className="h-full overflow-y-auto bg-surface-container-lowest px-6 py-5 max-md:px-4"><div className="mx-auto grid w-full max-w-7xl gap-4">{children}</div></div>
}

function ListingTabs({ item, onReportReview }: { item: MarketListingDetail; onReportReview(id: string): void }) {
  const { messages: m, locale } = useI18n()
  const trigger = 'h-8 px-3 text-caption font-medium'
  return <Tabs defaultValue="about" className="min-w-0 gap-4">
    <TabsList variant="line" className="gap-1 border-b border-border p-0">
      <TabsTrigger value="about" className={trigger}>{m.market_tab_about()}</TabsTrigger>
      <TabsTrigger value="examples" className={trigger}>{m.market_tab_examples()}</TabsTrigger>
      <TabsTrigger value="coverage" className={trigger}>{m.market_tab_coverage()}</TabsTrigger>
      <TabsTrigger value="versions" className={trigger}>{m.market_tab_versions()}</TabsTrigger>
      <TabsTrigger value="reviews" className={trigger}>{m.market_tab_reviews({ count: item.ratingCount })}</TabsTrigger>
    </TabsList>
    <TabsContent value="about" className="min-w-0 max-w-3xl">
      {item.description ? <MarketMarkdown>{item.description}</MarketMarkdown>
        : <p className="m-0 text-muted-foreground">{m.market_no_description()}</p>}
    </TabsContent>
    <TabsContent value="examples" className="grid gap-3">
      {item.examples.length ? item.examples.map((example, index) => <MarketExampleCard key={index} example={example} index={index} />)
        : <p className="m-0 text-sm text-muted-foreground">{m.market_no_examples()}</p>}
    </TabsContent>
    <TabsContent value="coverage" className="grid max-w-3xl gap-4">
      <p className="m-0 text-xs leading-5 text-muted-foreground">{m.market_coverage_hint()}</p>
      {item.kind === 'script'
        ? <ol className="m-0 grid list-none gap-0 overflow-hidden rounded-md border border-border p-0">
            {(item.coverage.stages ?? []).map((stage, index) => <li key={stage.stage} className={cn('flex items-center gap-3 px-4 py-2.5', index > 0 && 'border-t border-border')}>
              <span className="grid size-6 shrink-0 place-items-center rounded-full bg-muted text-xs font-medium text-foreground-secondary tabular-nums">{stage.stage}</span>
              <span className="min-w-0 flex-1 truncate text-sm text-foreground">{stage.title || m.market_stage_number({ stage: stage.stage })}</span>
              {item.trialScope.stages?.includes(stage.stage) ? <span className="shrink-0 text-xs text-muted-foreground">{m.market_coverage_trial()}</span> : null}
            </li>)}
          </ol>
        : <div className="grid gap-4">
            {groupChainsByFamily(item.coverage.chains ?? [], m).map(group => <section key={group.family} className="grid gap-2">
              <h3 className="m-0 text-xs font-medium text-muted-foreground">{group.label}</h3>
              <div className="flex flex-wrap gap-1.5">
                {group.chains.map(chain => <span key={chain} className="inline-flex h-8 items-center gap-1.5 rounded-md border border-border px-3 text-caption text-foreground">
                  <Check aria-hidden="true" className="size-3.5 text-success" />{chainLabel(chain, m)}
                  {item.trialScope.chains?.includes(chain as never) ? <span className="text-xs text-muted-foreground">· {m.market_coverage_trial()}</span> : null}
                </span>)}
              </div>
            </section>)}
          </div>}
    </TabsContent>
    <TabsContent value="versions" className="max-w-3xl">
      <ol className="m-0 ml-2 grid list-none gap-0 border-l border-border p-0">
        {item.versions.map((version, index) => <li key={version.id} className="relative grid gap-1 py-3 pl-6">
          <span aria-hidden="true" className={cn('absolute top-[1.1rem] -left-[5px] size-2.5 rounded-full ring-4 ring-surface-container-lowest',
            version.status === 'approved' && index === 0 ? 'bg-success' : version.status === 'pending' ? 'bg-warning' : version.status === 'rejected' ? 'bg-destructive' : 'bg-foreground-faint')} />
          <span className="flex flex-wrap items-baseline gap-x-2 gap-y-0.5">
            <span className="text-sm font-medium text-foreground">{m.market_version_no({ no: version.versionNo })}</span>
            {version.status === 'approved' && index === 0 ? <span className="text-xs text-success">{m.market_version_current()}</span>
              : version.status !== 'approved' ? <span className="text-xs text-muted-foreground">{versionStatusLabel(version.status, m)}</span> : null}
            <span className="ml-auto text-xs text-muted-foreground tabular-nums">{formatDate(version.reviewedAt ?? version.submittedAt, locale)}</span>
          </span>
          {version.changelog ? <p className="m-0 text-caption leading-6 whitespace-pre-wrap text-foreground-secondary">{version.changelog}</p>
            : <p className="m-0 text-caption text-muted-foreground">{m.market_version_no_notes()}</p>}
          {version.rejectReason && item.isSeller ? <p className="m-0 text-xs text-destructive">{version.rejectReason}</p> : null}
        </li>)}
      </ol>
    </TabsContent>
    <TabsContent value="reviews"><MarketReviews listing={item} onReport={onReportReview} /></TabsContent>
  </Tabs>
}

interface ListingActions { onBuy(): void; onRead(): void; onReport(): void }

/** The one main action, which follows the reader's state: buy or claim, use once owned, edit for the seller. */
function MainAction({ item, onBuy, className }: { item: MarketListingDetail; onBuy(): void; className?: string }) {
  const { messages: m } = useI18n()
  if (item.isSeller) return <Button asChild className={className}><Link to="/account/market/listings/$listingId" params={{ listingId: item.id }}><SquarePen aria-hidden="true" />{m.market_edit_listing()}</Link></Button>
  if (item.purchase?.status === 'active') return <Button asChild className={className}><Link {...marketUseLink(item.kind)}>{m.market_use()}<ArrowRight aria-hidden="true" /></Link></Button>
  return <Button className={className} disabled={item.status !== 'published'} onClick={onBuy}>{item.price ? m.market_buy() : m.market_claim()}</Button>
}

/** Price, the main action and what buying gets you, at the top of the side column. */
function PurchaseCard({ item, onBuy, onRead, onReport }: { item: MarketListingDetail } & ListingActions) {
  const { messages: m, locale } = useI18n()
  const owned = item.purchase?.status === 'active'
  const facts = [
    m.market_sales({ count: item.salesCount }),
    item.ratingCount ? m.market_rating_short({ rating: item.ratingAvg.toFixed(1), count: item.ratingCount }) : m.market_no_ratings(),
  ]
  return <section aria-label={m.market_purchase_section()} className="grid overflow-hidden rounded-md border border-border bg-background max-lg:hidden">
    <div className="grid gap-4 p-5">
      <div className="flex items-start justify-between gap-3">
        <div className="grid gap-1">
          <span className="text-xs text-muted-foreground">{item.isSeller ? m.market_your_listing() : owned ? m.market_owned_label() : m.market_purchase_price()}</span>
          <span className="flex items-center gap-2 text-2xl leading-8 font-semibold text-foreground tabular-nums">
            {owned && !item.isSeller ? <><Check aria-hidden="true" className="size-5 text-success" />{m.market_owned_badge()}</> : priceLabel(item.price, locale, m)}
          </span>
        </div>
        {item.isSeller ? <ListingStatusLabel status={item.status} className="mt-0.5 text-xs" /> : null}
      </div>
      <p className="m-0 text-xs text-muted-foreground tabular-nums">{facts.join(' · ')}</p>
      <div className="grid gap-2">
        <MainAction item={item} onBuy={onBuy} className="w-full" />
        {item.canViewContent && !item.isSeller ? <Button variant="outline" className="w-full" onClick={onRead}><Eye aria-hidden="true" />{m.market_view_prompts()}</Button> : null}
        {item.isSeller ? <Button asChild variant="ghost" className="w-full text-muted-foreground"><Link to="/account/market/listings">{m.market_seller_open_center()}</Link></Button> : null}
      </div>
      {item.membershipRequired ? <p className="m-0 text-xs leading-5 text-warning">{m.market_membership_required_note()}</p> : null}
    </div>
    {!item.isSeller ? <div className="flex items-center justify-between gap-3 border-t border-border bg-surface-container-low px-5 py-3">
      <span className="text-xs leading-5 text-muted-foreground">{owned
        ? item.visibility === 'hidden' ? m.market_purchase_hidden_note() : m.market_purchase_public_note()
        : item.visibility === 'hidden' ? m.market_buy_hidden_promise() : m.market_buy_public_promise()}</span>
      <Button variant="ghost" size="icon-sm" className="shrink-0 text-muted-foreground" aria-label={m.market_report_listing()} onClick={onReport}><Flag aria-hidden="true" /></Button>
    </div> : null}
  </section>
}

/** Narrow screens: the side column falls below the reviews, so the main action stays pinned to the bottom. */
function MobileActionBar({ item, onBuy, onRead, onReport }: { item: MarketListingDetail } & ListingActions) {
  const { messages: m, locale } = useI18n()
  const owned = item.purchase?.status === 'active'
  return <div className="flex items-center gap-3 border-t border-border bg-background px-4 py-3 lg:hidden">
    <div className="grid min-w-0">
      <span className="truncate text-base font-semibold tabular-nums">{owned && !item.isSeller ? m.market_owned_badge() : priceLabel(item.price, locale, m)}</span>
      {item.membershipRequired ? <span className="truncate text-xs text-warning">{m.market_membership_required_short()}</span> : null}
    </div>
    <div className="ml-auto flex items-center gap-2">
      <MainAction item={item} onBuy={onBuy} />
      {!item.isSeller ? <DropdownMenu>
        <DropdownMenuTrigger asChild><Button variant="ghost" size="icon" aria-label={m.market_more()}><MoreHorizontal aria-hidden="true" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {item.canViewContent ? <DropdownMenuItem onSelect={onRead}><Eye aria-hidden="true" />{m.market_view_prompts()}</DropdownMenuItem> : null}
          <DropdownMenuItem onSelect={onReport}><Flag aria-hidden="true" />{m.market_report_listing()}</DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu> : null}
    </div>
  </div>
}
