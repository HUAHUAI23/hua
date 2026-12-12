import { useEffect, useMemo, useRef, useState } from 'react'
import type { MarketKind, MarketSort } from '@mina/contracts/modules/market'
import { Link } from '@tanstack/react-router'
import { ChevronLeft, ChevronRight, Loader2, Plus } from 'lucide-react'

import { Button } from '@mina/ui/components/button'
import { SelectField } from '@mina/ui/components/select-field'
import { Tabs, TabsList, TabsTrigger } from '@mina/ui/components/tabs'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { useFeaturedListings, useMarketListings, useMarketTags } from '../hooks/use-market'
import { useStartListing } from '../hooks/use-start-listing'
import { sortLabel } from '../domain/market-format'
import { MarketCardSkeleton, MarketCoverCard } from './market-cover-card'
import { MarketEmptyState } from './market-empty-state'
import { MarketTagChip } from './market-tag-chip'
import { useSellSteps } from './market-sell-steps'

const SORTS: MarketSort[] = ['popular', 'latest', 'rating']

/**
 * The market opens straight on its grid: the two kinds as a segmented control, one line of filters
 * with the way into selling at its end, the official picks as a single rail, then cards that keep
 * loading as the reader scrolls.
 */
export function MarketPage() {
  const { messages: m } = useI18n()
  const [kind, setKind] = useState<MarketKind>('script')
  const [sort, setSort] = useState<MarketSort>('popular')
  const [tagIds, setTagIds] = useState<string[]>([])
  const [price, setPrice] = useState<'' | 'free' | 'paid'>('')
  const tags = useMarketTags(kind)
  const filter = useMemo(() => ({ kind, sort, ...(tagIds.length ? { tagIds } : {}), ...(price ? { price } : {}) }), [kind, sort, tagIds, price])
  const listings = useMarketListings(filter)
  const items = listings.data?.pages.flatMap(page => page.items) ?? []
  const sentinel = useRef<HTMLDivElement | null>(null)

  useEffect(() => {
    const node = sentinel.current
    if (!node) return
    const observer = new IntersectionObserver(entries => {
      if (entries.some(entry => entry.isIntersecting) && listings.hasNextPage && !listings.isFetchingNextPage) void listings.fetchNextPage()
    }, { rootMargin: '400px' })
    observer.observe(node)
    return () => observer.disconnect()
  }, [listings])

  const narrowed = tagIds.length > 0 || Boolean(price)
  return <div className="h-full min-h-0 min-w-0 overflow-y-auto bg-surface-container-lowest px-6 py-5 [scrollbar-gutter:stable] max-md:px-4 max-md:py-4">
    <div className="mx-auto grid w-full max-w-7xl gap-5 pb-10">
      <h1 className="sr-only">{m.market_title()}</h1>
      <div className="grid gap-3">
        <div className="flex flex-wrap items-end gap-x-4 gap-y-2 border-b border-border">
          <Tabs value={kind} onValueChange={value => { setKind(value as MarketKind); setTagIds([]) }}>
            <TabsList variant="line" aria-label={m.market_kind_label()} className="gap-1 p-0">
              <TabsTrigger value="script" className="h-9 px-3 text-sm font-medium">{m.market_kind_script()}</TabsTrigger>
              <TabsTrigger value="studio" className="h-9 px-3 text-sm font-medium">{m.market_kind_studio()}</TabsTrigger>
            </TabsList>
          </Tabs>
          <div className="ml-auto flex flex-wrap items-center gap-2 pb-2">
            <SelectField aria-label={m.market_price_filter()} className="h-8 w-28 text-xs" value={price}
              options={[{ value: '', label: m.market_price_all() }, { value: 'free', label: m.market_price_free() }, { value: 'paid', label: m.market_price_paid() }]}
              onValueChange={value => setPrice(value as '' | 'free' | 'paid')} />
            <SelectField aria-label={m.market_sort_label()} className="h-8 w-32 text-xs" value={sort}
              options={SORTS.map(value => ({ value, label: sortLabel(value, m) }))} onValueChange={value => setSort(value as MarketSort)} />
            <span aria-hidden="true" className="mx-1 h-4 w-px bg-border max-sm:hidden" />
            <Button asChild variant="outline"><Link to="/account/market/listings"><Plus aria-hidden="true" />{m.market_sell_entry()}</Link></Button>
          </div>
        </div>
        {tags.data?.length ? <div role="group" aria-label={m.market_tags_label()} className="-ml-1 flex min-w-0 gap-0.5 overflow-x-auto [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
          <MarketTagChip active={!tagIds.length} onClick={() => setTagIds([])}>{m.market_tags_all()}</MarketTagChip>
          {tags.data.map(tag => {
            const on = tagIds.includes(tag.id)
            return <MarketTagChip key={tag.id} active={on}
              onClick={() => setTagIds(current => on ? current.filter(id => id !== tag.id) : [...current, tag.id].slice(0, 5))}>{tag.label}</MarketTagChip>
          })}
        </div> : null}
      </div>

      {!narrowed ? <FeaturedRail kind={kind} /> : null}

      <section aria-label={m.market_grid_label()} aria-busy={listings.isFetching} className="grid grid-cols-4 gap-3 max-xl:grid-cols-3 max-md:grid-cols-2 max-sm:grid-cols-1">
        {listings.isPending ? Array.from({ length: 8 }, (_, index) => <MarketCardSkeleton key={index} />) : null}
        {items.map(item => <MarketCoverCard key={item.id} item={item} />)}
        {listings.isFetchingNextPage ? Array.from({ length: 4 }, (_, index) => <MarketCardSkeleton key={`more-${index}`} />) : null}
      </section>
      <div ref={sentinel} aria-hidden="true" />

      {listings.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(listings.error)}</p> : null}
      {!listings.isPending && !listings.isError && !items.length
        ? narrowed
          ? <MarketEmptyState mark="listing" title={m.market_empty_filtered_title()} description={m.market_empty_filtered_description()}
              actions={<Button variant="outline" onClick={() => { setTagIds([]); setPrice('') }}>{m.market_clear_filters()}</Button>} />
          : <FirstSellerEmpty kind={kind} onSwitchKind={() => setKind(kind === 'script' ? 'studio' : 'script')} />
        : null}
    </div>
  </div>
}

/** Official picks: one horizontal rail with the same paging as the style-template rail. */
function FeaturedRail({ kind }: { kind: MarketKind }) {
  const { messages: m } = useI18n()
  const featured = useFeaturedListings(kind)
  const rail = useRef<HTMLDivElement | null>(null)
  if (!featured.data?.length) return null
  const move = (direction: 1 | -1) => rail.current?.scrollBy({ left: direction * rail.current.clientWidth * 0.8, behavior: 'smooth' })
  return <section aria-labelledby="market-featured-heading" className="grid gap-2">
    <div className="flex items-center gap-2">
      <h2 id="market-featured-heading" className="m-0 flex-1 text-sm font-semibold">{m.market_featured_title()}</h2>
      <Button size="icon-sm" variant="ghost" aria-label={m.market_previous()} onClick={() => move(-1)}><ChevronLeft aria-hidden="true" /></Button>
      <Button size="icon-sm" variant="ghost" aria-label={m.market_next()} onClick={() => move(1)}><ChevronRight aria-hidden="true" /></Button>
    </div>
    <div ref={rail} className="flex gap-3 overflow-x-auto pb-1 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden">
      {featured.data.map(item => <div key={item.id} className="grid w-80 shrink-0 gap-1.5">
        <MarketCoverCard item={item} />
        {item.featuredNote ? <p className="m-0 truncate px-1 text-xs text-muted-foreground">{item.featuredNote}</p> : null}
      </div>)}
    </div>
  </section>
}

/** No listing of this kind yet: the market's best pitch is to whoever could list the first one. */
function FirstSellerEmpty({ kind, onSwitchKind }: { kind: MarketKind; onSwitchKind(): void }) {
  const { messages: m } = useI18n()
  const listing = useStartListing()
  const steps = useSellSteps(listing.settlementDays)
  return <MarketEmptyState
    mark="add"
    title={kind === 'script' ? m.market_empty_script_title() : m.market_empty_studio_title()}
    description={m.market_empty_first_description()}
    steps={steps}
    actions={<>
      {listing.canSell
        ? <Button disabled={Boolean(listing.pendingKind)} onClick={() => listing.start(kind)}>
            {listing.pendingKind ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Plus aria-hidden="true" />}
            {kind === 'script' ? m.market_sell_script() : m.market_sell_studio()}
          </Button>
        : <Button asChild><Link to="/account/membership">{m.market_sell_join_membership()}</Link></Button>}
      <Button variant="outline" onClick={onSwitchKind}>{kind === 'script' ? m.market_empty_switch_studio() : m.market_empty_switch_script()}</Button>
    </>}
  />
}
