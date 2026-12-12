import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { MarketKind, MarketPurchase } from '@mina/contracts/modules/market'
import { formatDate } from '@mina/i18n'
import { Link } from '@tanstack/react-router'
import { ArrowRight, ArrowUpRight, Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@mina/ui/components/table'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'

import { useI18n } from '../../../app/i18n-provider'
import { MediaImage } from '../../../components/media/MediaImage'
import { getErrorMessage } from '../../../lib/http'
import { AccountPageShell } from '../../account/components/account-page-shell'
import { restoreMarketShell } from '../api/market.client'
import { marketKeys } from '../api/market-keys'
import { kindLabel, localeLabel, priceLabel } from '../domain/market-format'
import { marketUseLink } from '../domain/market-links'
import { useMarketPurchases } from '../hooks/use-market'
import { MarketEmptyState } from './market-empty-state'
import { MarketPackageGlyph } from './market-geometry'
import { StatusDot } from './market-status'

const segmentClassName = 'h-7 px-3 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground'

/** What the account holds through the market, newest first, each with its way back into use. */
export function MarketPurchasesPage() {
  const { messages: m } = useI18n()
  const [kind, setKind] = useState<MarketKind | 'all'>('all')
  const purchases = useMarketPurchases(kind === 'all' ? undefined : kind)
  const items = purchases.data?.pages.flatMap(page => page.items) ?? []
  const empty = !purchases.isPending && !purchases.isError && !items.length

  return <AccountPageShell title={m.market_purchases_title()} contentClassName="max-w-6xl gap-4">
    <h1 className="sr-only">{m.market_purchases_title()}</h1>
    {empty && kind === 'all' ? <MarketEmptyState
      mark="owned"
      title={m.market_purchases_empty()}
      description={m.market_purchases_empty_hint()}
      actions={<Button asChild><Link to="/market">{m.market_browse()}<ArrowRight aria-hidden="true" /></Link></Button>}
      steps={[
        { title: m.market_buy_step_try_title(), description: m.market_buy_step_try_description() },
        { title: m.market_buy_step_get_title(), description: m.market_buy_step_get_description() },
        { title: m.market_buy_step_use_title(), description: m.market_buy_step_use_description() },
      ]}
    /> : <>
      <div className="flex flex-wrap items-center gap-3">
        <ToggleGroup type="single" size="sm" aria-label={m.market_kind_label()} value={kind}
          onValueChange={value => { if (value) setKind(value as MarketKind | 'all') }} className="gap-0.5 rounded-md bg-muted p-0.5">
          <ToggleGroupItem value="all" className={segmentClassName}>{m.market_kind_all()}</ToggleGroupItem>
          <ToggleGroupItem value="script" className={segmentClassName}>{m.market_kind_script()}</ToggleGroupItem>
          <ToggleGroupItem value="studio" className={segmentClassName}>{m.market_kind_studio()}</ToggleGroupItem>
        </ToggleGroup>
        <Button asChild variant="ghost" className="ml-auto text-muted-foreground"><Link to="/market">{m.market_browse()}<ArrowUpRight aria-hidden="true" /></Link></Button>
      </div>
      <section className="min-w-0 overflow-hidden rounded-md border border-border" aria-busy={purchases.isFetching} aria-label={m.market_purchases_title()}>
        {purchases.isPending ? <div className="grid gap-2 p-3"><Skeleton className="h-12" /><Skeleton className="h-12" /><Skeleton className="h-12" /></div> : null}
        {purchases.isError ? <p role="alert" className="m-0 p-4 text-sm text-destructive">{getErrorMessage(purchases.error)}</p> : null}
        {empty ? <p className="m-0 px-4 py-10 text-center text-sm text-muted-foreground">{m.market_purchases_kind_empty({ kind: kindLabel(kind as MarketKind, m) })}</p> : null}
        {items.length ? <div className="overflow-x-auto"><Table className="min-w-[48rem]">
          <TableHeader><TableRow className="hover:bg-transparent">
            {[m.market_col_package(), m.market_col_price(), m.market_col_date(), m.market_col_status(), ''].map((label, index) =>
              <TableHead key={index} className="h-9 px-4 text-xs font-normal text-muted-foreground">{label}</TableHead>)}
          </TableRow></TableHeader>
          <TableBody>{items.map(purchase => <PurchaseRow key={purchase.id} purchase={purchase} />)}</TableBody>
        </Table></div> : null}
        {purchases.hasNextPage ? <div className="flex justify-center border-t border-border p-2">
          <Button size="sm" variant="ghost" disabled={purchases.isFetchingNextPage} onClick={() => void purchases.fetchNextPage()}>{m.market_load_more()}</Button>
        </div> : null}
      </section>
    </>}
  </AccountPageShell>
}

function PurchaseRow({ purchase }: { purchase: MarketPurchase }) {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const restore = useMutation({
    mutationFn: () => restoreMarketShell(purchase.id),
    onSuccess: async () => { toast.success(m.market_restore_done()); await queryClient.invalidateQueries({ queryKey: marketKeys.purchases() }) },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const { listing } = purchase
  const meta = [kindLabel(listing.kind, m), localeLabel(listing.locale, m), listing.visibility === 'hidden' ? m.market_hidden_short() : undefined].filter(Boolean).join(' · ')
  const revoked = purchase.status === 'revoked'
  return <TableRow className="hover:bg-transparent">
    <TableCell className="px-4 py-2.5">
      <Link to="/market/$listingId" params={{ listingId: listing.id }}
        className="group/title flex min-w-0 items-center gap-3 rounded-md focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
        <span className="aspect-[3/2] w-16 shrink-0 overflow-hidden rounded-sm border border-border-subtle bg-muted">
          {listing.cover
            ? <MediaImage source={{ type: 'url', url: listing.cover.card }} alt="" className="size-full object-cover" fallback={<MarketPackageGlyph kind={listing.kind} className="size-full" />} />
            : <MarketPackageGlyph kind={listing.kind} className="size-full" />}
        </span>
        <span className="grid min-w-0 gap-0.5">
          <span className="truncate text-sm font-medium text-foreground group-hover/title:underline group-hover/title:underline-offset-2">{listing.title}</span>
          <span className="truncate text-xs text-muted-foreground">{meta}</span>
        </span>
      </Link>
    </TableCell>
    <TableCell className={purchase.price ? 'px-4 text-sm tabular-nums' : 'px-4 text-sm text-muted-foreground'}>{priceLabel(purchase.price, locale, m)}</TableCell>
    <TableCell className="px-4 text-caption text-muted-foreground tabular-nums">{formatDate(purchase.createdAt, locale)}</TableCell>
    <TableCell className="px-4">
      {revoked ? <StatusDot tone="destructive" label={m.market_purchase_revoked()} />
        : purchase.shellRemoved ? <StatusDot tone="neutral" label={m.market_purchase_removed()} />
          : listing.status !== 'published' ? <StatusDot tone="warning" label={m.market_purchase_listing_off()} />
            : <StatusDot tone="success" label={m.market_purchase_usable()} />}
    </TableCell>
    <TableCell className="px-4 text-right">
      {revoked ? null
        : purchase.shellRemoved
          ? <Button size="sm" variant="outline" disabled={restore.isPending} onClick={() => restore.mutate()}>
              {restore.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.market_restore()}
            </Button>
          : <Button asChild size="sm" variant="outline"><Link {...marketUseLink(listing.kind)}>{m.market_use()}<ArrowRight aria-hidden="true" /></Link></Button>}
    </TableCell>
  </TableRow>
}
