import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { MarketKind, MarketSellerListing } from '@mina/contracts/modules/market'
import { formatDate } from '@mina/i18n'
import { Link, useNavigate } from '@tanstack/react-router'
import { Archive, ArchiveRestore, BadgeCheck, Clapperboard, FilePenLine, Loader2, MoreHorizontal, Plus, Star, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { Button } from '@mina/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@mina/ui/components/table'
import { Tabs, TabsContent, TabsList, TabsTrigger } from '@mina/ui/components/tabs'

import { useI18n } from '../../../../app/i18n-provider'
import { MediaImage } from '../../../../components/media/MediaImage'
import { getErrorMessage } from '../../../../lib/http'
import { AccountPageShell } from '../../../account/components/account-page-shell'
import { archiveSellerListing, deleteSellerListing, unarchiveSellerListing } from '../../api/market.client'
import { marketKeys } from '../../api/market-keys'
import { formatCredits, kindLabel, priceLabel, settlementLabel } from '../../domain/market-format'
import { useSellerListings, useSellerOrders } from '../../hooks/use-market'
import { useStartListing } from '../../hooks/use-start-listing'
import { MarketEmptyState } from '../market-empty-state'
import { MarketPackageGlyph } from '../market-geometry'
import { useSellSteps } from '../market-sell-steps'
import { ListingStatusLabel, StatusDot } from '../market-status'

const KIND_ICONS = { script: FilePenLine, studio: Clapperboard } as const
type ListingAction = { item: MarketSellerListing; kind: 'delete' | 'archive' | 'unarchive' }

/**
 * The creator center: income first as one open metric strip, then the seller's listings and orders.
 * Every listing carries its status as a dot and a word; what needs the seller's attention (a version
 * in review, a rejection, unsent edits) is written under it.
 */
export function SellerCenterPage() {
  const { messages: m, locale } = useI18n()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const listing = useStartListing()
  const [tab, setTab] = useState('listings')
  const archived = tab === 'archived'
  const listings = useSellerListings(archived)
  const [pending, setPending] = useState<ListingAction>()
  const action = useMutation({
    mutationFn: async ({ item, kind }: ListingAction) => {
      if (kind === 'delete') await deleteSellerListing(item.id)
      else if (kind === 'archive') await archiveSellerListing(item.id)
      else await unarchiveSellerListing(item.id)
    },
    onSuccess: async (_result, { item, kind }) => {
      setPending(undefined)
      toast.success(kind === 'delete' ? m.market_seller_deleted() : kind === 'archive' ? m.market_seller_archived() : m.market_seller_restored())
      if (kind === 'delete') queryClient.removeQueries({ queryKey: marketKeys.sellerListing(item.id) })
      await queryClient.invalidateQueries({ queryKey: marketKeys.seller() })
    },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const orders = useSellerOrders(tab === 'orders')
  const overview = listings.data?.pages[0]?.overview
  const items = listings.data?.pages.flatMap(page => page.items) ?? []
  const orderItems = orders.data?.pages.flatMap(page => page.items) ?? []
  const steps = useSellSteps(listing.settlementDays)
  const metrics = [
    { label: m.market_seller_pending_income(), value: overview ? formatCredits(overview.pendingIncome, locale) : '—',
      note: listing.settlementDays ? m.market_seller_pending_note({ days: listing.settlementDays }) : m.market_seller_pending_note_now() },
    { label: m.market_seller_settled_income(), value: overview ? formatCredits(overview.settledIncome, locale) : '—', note: m.market_seller_settled_note() },
    { label: m.market_seller_orders(), value: overview ? String(overview.orders) : '—' },
    { label: m.market_seller_listings(), value: overview ? String(overview.listings) : '—' },
  ]

  return <AccountPageShell title={m.market_seller_title()} contentClassName="max-w-6xl gap-6">
    <h1 className="sr-only">{m.market_seller_title()}</h1>
    {!listing.canSell ? <div role="note" className="flex flex-wrap items-center gap-3 rounded-md bg-muted px-4 py-3">
      <BadgeCheck aria-hidden="true" className="size-4 shrink-0 text-muted-foreground" />
      <p className="m-0 min-w-0 flex-1 text-caption leading-5 text-foreground-secondary">{m.market_seller_members_only_detail()}</p>
      <Button asChild size="sm"><Link to="/account/membership">{m.market_sell_join_membership()}</Link></Button>
    </div> : null}

    <dl aria-label={m.market_seller_overview()} className="m-0 grid grid-cols-4 gap-x-8 gap-y-5 border-b border-border pb-6 max-md:grid-cols-2">
      {metrics.map(metric => <div key={metric.label} className="grid content-start gap-1">
        <dt className="text-xs text-muted-foreground">{metric.label}</dt>
        <dd className="m-0 text-[1.875rem] leading-9 font-medium text-foreground tabular-nums">{metric.value}</dd>
        {metric.note ? <dd className="m-0 text-xs text-foreground-quaternary">{metric.note}</dd> : null}
      </div>)}
    </dl>

    <Tabs value={tab} onValueChange={setTab} className="min-w-0 gap-4">
      <div className="flex items-center gap-3 border-b border-border">
        <TabsList variant="line" className="gap-1 p-0">
          <TabsTrigger value="listings" className="h-9 px-3 text-sm font-medium">{m.market_seller_tab_listings()}</TabsTrigger>
          <TabsTrigger value="archived" className="h-9 px-3 text-sm font-medium">{m.market_seller_tab_archived()}</TabsTrigger>
          <TabsTrigger value="orders" className="h-9 px-3 text-sm font-medium">{m.market_seller_tab_orders()}</TabsTrigger>
        </TabsList>
        <div className="ml-auto pb-1.5">
          {/* Without the right to sell, the notice above carries the one way forward. */}
          {listing.canSell ? <NewListingMenu pending={Boolean(listing.pendingKind)} onPick={listing.start} /> : null}
        </div>
      </div>

      <TabsContent value={archived ? 'archived' : 'listings'} className="min-w-0">
        {listings.isPending ? <div className="grid gap-2"><Skeleton className="h-14" /><Skeleton className="h-14" /></div> : null}
        {listings.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(listings.error)}</p> : null}
        {!listings.isPending && !listings.isError && !items.length && archived ? <MarketEmptyState compact mark="listing"
          title={m.market_seller_archive_empty()} description={m.market_seller_archive_empty_hint()} /> : null}
        {!listings.isPending && !listings.isError && !items.length && !archived ? <MarketEmptyState
          mark="add"
          title={m.market_seller_empty()}
          description={m.market_seller_empty_hint()}
          steps={steps}
          actions={listing.canSell ? <>
            <Button disabled={Boolean(listing.pendingKind)} onClick={() => listing.start('script')}>
              {listing.pendingKind === 'script' ? <Loader2 aria-hidden="true" className="animate-spin" /> : <FilePenLine aria-hidden="true" />}{m.market_sell_script()}
            </Button>
            <Button variant="outline" disabled={Boolean(listing.pendingKind)} onClick={() => listing.start('studio')}>
              {listing.pendingKind === 'studio' ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Clapperboard aria-hidden="true" />}{m.market_sell_studio()}
            </Button>
          </> : undefined}
        /> : null}
        {items.length ? <div className="overflow-x-auto rounded-md border border-border"><Table className="min-w-[54rem]">
          <TableHeader><TableRow className="hover:bg-transparent">
            {[m.market_col_package(), m.market_col_status(), m.market_col_price(), m.market_col_sales(), m.market_col_rating(), m.market_col_updated(), ''].map((label, index) =>
              <TableHead key={index} className="h-9 px-4 text-xs font-normal text-muted-foreground">{label}</TableHead>)}
          </TableRow></TableHeader>
          <TableBody>{items.map(item => <ListingRow key={item.id} item={item}
            busy={action.isPending}
            onAction={kind => kind === 'unarchive' ? action.mutate({ item, kind }) : setPending({ item, kind })}
            onOpen={() => void navigate({ to: '/account/market/listings/$listingId', params: { listingId: item.id } })} />)}</TableBody>
        </Table></div> : null}
        {listings.hasNextPage ? <Button variant="ghost" className="mt-2" disabled={listings.isFetchingNextPage} onClick={() => void listings.fetchNextPage()}>{m.market_load_more()}</Button> : null}
      </TabsContent>

      <TabsContent value="orders" className="min-w-0">
        {orders.isPending ? <div className="grid gap-2"><Skeleton className="h-12" /><Skeleton className="h-12" /></div> : null}
        {orders.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(orders.error)}</p> : null}
        {orders.data && !orderItems.length ? <MarketEmptyState compact mark="listing" title={m.market_seller_orders_empty()} description={m.market_seller_orders_empty_hint()} /> : null}
        {orderItems.length ? <div className="overflow-x-auto rounded-md border border-border"><Table className="min-w-[54rem]">
          <TableHeader><TableRow className="hover:bg-transparent">
            {[m.market_col_package(), m.market_col_price(), m.market_col_commission(), m.market_col_income(), m.market_col_settlement(), m.market_col_date()].map(label =>
              <TableHead key={label} className="h-9 px-4 text-xs font-normal text-muted-foreground">{label}</TableHead>)}
          </TableRow></TableHeader>
          <TableBody>{orderItems.map(order => <TableRow key={order.id} className="hover:bg-transparent">
            <TableCell className="max-w-72 px-4 py-2.5">
              <span className="grid min-w-0 gap-0.5">
                <span className="truncate text-sm font-medium text-foreground">{order.listing.title}</span>
                <span className="truncate text-xs text-muted-foreground tabular-nums">{order.orderNo}</span>
              </span>
            </TableCell>
            <TableCell className="px-4 text-sm tabular-nums">{formatCredits(order.price, locale)}</TableCell>
            <TableCell className="px-4 text-caption text-muted-foreground tabular-nums">{formatCredits(order.commissionAmount, locale)}</TableCell>
            <TableCell className="px-4 text-sm font-medium tabular-nums">{formatCredits(order.sellerAmount, locale)}</TableCell>
            <TableCell className="px-4">
              <span className="grid gap-0.5">
                <StatusDot label={settlementLabel(order.settlementStatus, m)}
                  tone={order.settlementStatus === 'settled' ? 'success' : order.settlementStatus === 'pending' ? 'warning' : 'neutral'} />
                {order.settlementStatus === 'pending' && order.settleAt
                  ? <span className="pl-3 text-xs text-muted-foreground tabular-nums">{m.market_seller_settles_on({ date: formatDate(order.settleAt, locale) })}</span> : null}
              </span>
            </TableCell>
            <TableCell className="px-4 text-caption text-muted-foreground tabular-nums">{formatDate(order.createdAt, locale)}</TableCell>
          </TableRow>)}</TableBody>
        </Table></div> : null}
        {orders.hasNextPage ? <Button variant="ghost" className="mt-2" disabled={orders.isFetchingNextPage} onClick={() => void orders.fetchNextPage()}>{m.market_load_more()}</Button> : null}
      </TabsContent>
    </Tabs>
    <AlertDialog open={Boolean(pending)} onOpenChange={open => { if (!open && !action.isPending) setPending(undefined) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{pending?.kind === 'delete' ? m.market_seller_delete_title() : m.market_seller_archive_title()}</AlertDialogTitle>
          <AlertDialogDescription>{pending?.kind === 'delete'
            ? m.market_seller_delete_description({ title: pending.item.title || m.market_untitled() })
            : m.market_seller_archive_description({ title: pending?.item.title || m.market_untitled() })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={action.isPending}>{m.market_cancel()}</AlertDialogCancel>
          <AlertDialogAction variant={pending?.kind === 'delete' ? 'destructive' : 'default'} disabled={action.isPending}
            onClick={event => { event.preventDefault(); if (pending) action.mutate(pending) }}>
            {action.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
            {pending?.kind === 'delete' ? m.market_seller_delete() : m.market_seller_archive()}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </AccountPageShell>
}

/** One ink action that names both kinds, each with where its prompts come from. */
function NewListingMenu({ onPick, pending }: { onPick(kind: MarketKind): void; pending: boolean }) {
  const { messages: m } = useI18n()
  return <DropdownMenu>
    <DropdownMenuTrigger asChild>
      <Button size="sm" disabled={pending}>{pending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Plus aria-hidden="true" />}{m.market_sell_new()}</Button>
    </DropdownMenuTrigger>
    <DropdownMenuContent align="end" className="w-72">
      {(['script', 'studio'] as const).map(kind => {
        const Icon = KIND_ICONS[kind]
        return <DropdownMenuItem key={kind} className="items-start gap-3 py-2" onSelect={() => onPick(kind)}>
          <Icon aria-hidden="true" className="mt-0.5 size-4 text-muted-foreground" />
          <span className="grid gap-0.5">
            <span className="text-sm font-medium text-foreground">{kindLabel(kind, m)}</span>
            <span className="text-xs leading-5 text-muted-foreground">{kind === 'script' ? m.market_sell_script_hint() : m.market_sell_studio_hint()}</span>
          </span>
        </DropdownMenuItem>
      })}
    </DropdownMenuContent>
  </DropdownMenu>
}

function ListingRow({ item, onOpen, busy, onAction }: { item: MarketSellerListing; onOpen(): void; busy: boolean; onAction(kind: ListingAction['kind']): void }) {
  const { messages: m, locale } = useI18n()
  const meta = [
    kindLabel(item.kind, m),
    item.versionNo ? m.market_version_no({ no: item.versionNo }) : m.market_seller_never_submitted(),
    item.visibility === 'hidden' ? m.market_hidden_short() : undefined,
  ].filter(Boolean).join(' · ')
  const attention = item.lastRejected ? { text: m.market_seller_rejected_note(), className: 'text-destructive' }
    : item.pendingVersion && item.status === 'published' ? { text: m.market_seller_pending_version({ no: item.pendingVersion.versionNo }), className: 'text-warning' }
      : item.hasDraft && item.status !== 'draft' ? { text: m.market_seller_unsent(), className: 'text-muted-foreground' }
        : undefined
  const canArchive = !item.archivedAt && !item.pendingVersion && ['draft', 'delisted', 'removed'].includes(item.status)
  return <TableRow className="group cursor-pointer hover:bg-accent" onClick={onOpen}>
    <TableCell className="px-4 py-2.5">
      <span className="flex min-w-0 items-center gap-3">
        <span className="aspect-[3/2] w-16 shrink-0 overflow-hidden rounded-sm border border-border-subtle bg-muted">
          {item.cover
            ? <MediaImage source={{ type: 'url', url: item.cover.card }} alt="" className="size-full object-cover" fallback={<MarketPackageGlyph kind={item.kind} className="size-full" />} />
            : <MarketPackageGlyph kind={item.kind} className="size-full" />}
        </span>
        <span className="grid min-w-0 gap-0.5">
          <span className={item.title ? 'truncate text-sm font-medium text-foreground' : 'truncate text-sm text-muted-foreground'}>{item.title || m.market_untitled()}</span>
          <span className="truncate text-xs text-muted-foreground">{meta}</span>
        </span>
      </span>
    </TableCell>
    <TableCell className="px-4">
      <span className="grid gap-0.5">
        <ListingStatusLabel status={item.status} />
        {attention ? <span className={`pl-3 text-xs ${attention.className}`}>{attention.text}</span> : null}
      </span>
    </TableCell>
    <TableCell className={item.price ? 'px-4 text-sm tabular-nums' : 'px-4 text-sm text-muted-foreground'}>{priceLabel(item.price, locale, m)}</TableCell>
    <TableCell className="px-4 text-sm tabular-nums">{item.salesCount}</TableCell>
    <TableCell className="px-4 text-sm tabular-nums">{item.ratingCount
      ? <span className="flex items-center gap-1"><Star aria-hidden="true" className="size-3.5 text-muted-foreground" />{item.ratingAvg.toFixed(1)}<span className="text-xs text-muted-foreground">({item.ratingCount})</span></span>
      : <span className="text-muted-foreground">—</span>}</TableCell>
    <TableCell className="px-4 text-caption text-muted-foreground tabular-nums">{formatDate(item.updatedAt, locale)}</TableCell>
    <TableCell className="w-10 px-3 text-right" onClick={event => event.stopPropagation()}>
      <DropdownMenu>
        <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" disabled={busy} className="text-muted-foreground hover:text-foreground" aria-label={m.market_more()}><MoreHorizontal aria-hidden="true" /></Button></DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          {item.archivedAt
            ? <DropdownMenuItem onSelect={() => onAction('unarchive')}><ArchiveRestore aria-hidden="true" />{m.market_seller_restore()}</DropdownMenuItem>
            : item.status !== 'removed' ? <DropdownMenuItem onSelect={onOpen}><FilePenLine aria-hidden="true" />{m.market_seller_edit()}</DropdownMenuItem> : null}
          {canArchive ? <DropdownMenuItem onSelect={() => onAction('archive')}><Archive aria-hidden="true" />{m.market_seller_archive()}</DropdownMenuItem> : null}
          {item.canDelete ? <DropdownMenuItem variant="destructive" onSelect={() => onAction('delete')}><Trash2 aria-hidden="true" />{m.market_seller_delete()}</DropdownMenuItem> : null}
        </DropdownMenuContent>
      </DropdownMenu>
    </TableCell>
  </TableRow>
}
