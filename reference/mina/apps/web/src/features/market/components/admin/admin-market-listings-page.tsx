import { useState } from 'react'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { AdminMarketListing, AdminMarketListingAction, MarketListingStatus } from '@mina/contracts/modules/market'
import { formatDate } from '@mina/i18n'
import { Link } from '@tanstack/react-router'
import { ExternalLink, Loader2, MoreHorizontal, PauseCircle, PlayCircle, Star, StarOff, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'
import { Dialog, DialogContent, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@mina/ui/components/table'
import { Textarea } from '@mina/ui/components/textarea'

import { useI18n } from '../../../../app/i18n-provider'
import { NumberStepper } from '../../../../components/form/NumberStepper'
import { getErrorMessage } from '../../../../lib/http'
import { AdminFilterBar } from '../../../admin/components/AdminFilterBar'
import { AdminFilterSelect, AdminSearchInput } from '../../../admin/components/AdminFilterSelect'
import { AdminPageShell } from '../../../admin/components/AdminPageShell'
import { useSettledFilter } from '../../../growth/hooks/use-growth-analytics'
import { actOnAdminListing, listAdminListings } from '../../api/market.client'
import { marketKeys } from '../../api/market-keys'
import { kindLabel, listingStatusLabel, priceLabel } from '../../domain/market-format'
import { useIsAdmin, useMarketTags } from '../../hooks/use-market'
import { MarketThumb } from '../market-cover-card'
import { MarketEmptyState } from '../market-empty-state'
import { ListingStatusLabel } from '../market-status'

const STATUSES: MarketListingStatus[] = ['pending', 'published', 'delisted', 'suspended', 'removed']
type Pending = { listing: AdminMarketListing; kind: 'feature' | 'suspend' | 'remove' }

/** Every listing the market holds, with the moderation actions in each row's menu. */
export function AdminMarketListingsPage() {
  const { messages: m, locale } = useI18n()
  const admin = useIsAdmin()
  const queryClient = useQueryClient()
  const [status, setStatus] = useState('')
  const [kind, setKind] = useState('')
  const [tagId, setTagId] = useState('')
  const [featured, setFeatured] = useState('')
  const [q, setQ] = useState('')
  const settledQ = useSettledFilter(q.trim())
  const tags = useMarketTags()
  const query = { status: status || undefined, kind: kind || undefined, tagId: tagId || undefined, featured: featured || undefined, q: settledQ || undefined }
  const listings = useInfiniteQuery({
    queryKey: marketKeys.adminListings(query),
    queryFn: ({ pageParam }) => listAdminListings(query, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor,
    placeholderData: previous => previous,
    enabled: admin,
  })
  const items = listings.data?.pages.flatMap(page => page.items) ?? []
  const [pending, setPending] = useState<Pending>()
  const act = useMutation({
    mutationFn: ({ id, action }: { id: string; action: AdminMarketListingAction }) => actOnAdminListing(id, action),
    onSuccess: async () => { toast.success(m.admin_market_action_done()); setPending(undefined); await queryClient.invalidateQueries({ queryKey: marketKeys.admin() }); await queryClient.invalidateQueries({ queryKey: marketKeys.listings() }) },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const narrowed = Boolean(status || kind || tagId || featured || q)
  return <AdminPageShell access="operate" title={m.admin_market_listings_title()} description={m.admin_market_listings_description()}>
    <section className="min-w-0 overflow-hidden rounded-md border border-border" aria-busy={listings.isFetching}>
      <AdminFilterBar active={narrowed} resetLabel={m.market_clear_filters()} onReset={() => { setStatus(''); setKind(''); setTagId(''); setFeatured(''); setQ('') }}
        search={<AdminSearchInput value={q} onChange={value => setQ(value.slice(0, 64))} placeholder={m.admin_market_search()} clearLabel={m.market_clear_filters()} className="w-72 flex-none basis-auto max-sm:w-full" />}
        more={<AdminFilterSelect label={m.admin_market_tag()} allLabel={m.market_tags_all()} value={tagId} options={(tags.data ?? []).map(tag => ({ value: tag.id, label: tag.label }))} onChange={setTagId} />}
        moreLabel={m.admin_market_more_filters()} moreActive={tagId ? 1 : 0}>
        <AdminFilterSelect label={m.market_col_status()} allLabel={m.market_tags_all()} value={status} options={STATUSES.map(value => ({ value, label: listingStatusLabel(value, m) }))} onChange={setStatus} />
        <AdminFilterSelect label={m.market_col_kind()} allLabel={m.market_tags_all()} value={kind} options={[{ value: 'script', label: m.market_kind_script() }, { value: 'studio', label: m.market_kind_studio() }]} onChange={setKind} />
        <AdminFilterSelect label={m.market_featured_title()} allLabel={m.market_tags_all()} value={featured} options={[{ value: 'true', label: m.admin_market_featured_yes() }, { value: 'false', label: m.admin_market_featured_no() }]} onChange={setFeatured} />
      </AdminFilterBar>
      {listings.isPending ? <div className="grid gap-2 p-4"><Skeleton className="h-10" /><Skeleton className="h-10" /></div> : null}
      {listings.isError ? <p role="alert" className="m-0 p-4 text-sm text-destructive">{getErrorMessage(listings.error)}</p> : null}
      {listings.data && !items.length ? <MarketEmptyState compact mark="listing" title={narrowed ? m.market_empty_filtered_title() : m.admin_market_listings_empty()} description={narrowed ? m.market_empty_filtered_description() : m.admin_market_listings_empty_hint()} /> : null}
      {items.length ? <div className="overflow-x-auto"><Table className="min-w-[62rem]">
        <TableHeader><TableRow className="hover:bg-transparent">
          {[m.market_col_package(), m.admin_market_col_seller(), m.market_col_status(), m.market_col_price(), m.market_col_sales(), m.market_col_rating(), m.admin_market_first_published(), ''].map((label, index) => <TableHead key={index} className="h-9 px-4 text-xs font-normal text-muted-foreground">{label}</TableHead>)}
        </TableRow></TableHeader>
        <TableBody>
          {items.map(listing => <TableRow key={listing.id} className="hover:bg-accent">
            <TableCell className="px-4 py-2.5">
              <Link to="/market/$listingId" params={{ listingId: listing.id }} className="group/title flex min-w-0 items-center gap-3 rounded-md focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
                <MarketThumb cover={listing.cover} kind={listing.kind} className="w-14" />
                <span className="grid min-w-0 gap-0.5">
                  <span className="truncate text-sm font-medium text-foreground group-hover/title:underline group-hover/title:underline-offset-2">{listing.title}</span>
                  <span className="flex min-w-0 items-center gap-1.5 truncate text-xs text-muted-foreground">
                    {[kindLabel(listing.kind, m), listing.visibility === 'hidden' ? m.market_hidden_short() : undefined].filter(Boolean).join(' · ')}
                    {listing.featuredRank !== null ? <span className="flex items-center gap-1 text-foreground-secondary"><Star aria-hidden="true" className="size-3 fill-current" />{m.admin_market_featured_rank({ rank: listing.featuredRank })}</span> : null}
                  </span>
                </span>
              </Link>
            </TableCell>
            <TableCell className="max-w-40 truncate px-4 text-caption text-foreground-secondary">{listing.seller.name}</TableCell>
            <TableCell className="px-4"><ListingStatusLabel status={listing.status} /></TableCell>
            <TableCell className={listing.price ? 'px-4 text-caption tabular-nums' : 'px-4 text-caption text-muted-foreground'}>{priceLabel(listing.price, locale, m)}</TableCell>
            <TableCell className="px-4 text-caption tabular-nums">{listing.salesCount}</TableCell>
            <TableCell className="px-4 text-caption tabular-nums">{listing.ratingCount
              ? <span className="flex items-center gap-1"><Star aria-hidden="true" className="size-3.5 text-muted-foreground" />{listing.ratingAvg.toFixed(1)}<span className="text-xs text-muted-foreground">({listing.ratingCount})</span></span>
              : <span className="text-muted-foreground">—</span>}</TableCell>
            <TableCell className="px-4 text-caption text-muted-foreground tabular-nums">{listing.firstPublishedAt ? formatDate(listing.firstPublishedAt, locale) : '—'}</TableCell>
            <TableCell className="px-2 text-right">
              <DropdownMenu>
                <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" className="text-muted-foreground hover:text-foreground" aria-label={m.market_more()}><MoreHorizontal aria-hidden="true" /></Button></DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-44">
                  <DropdownMenuItem asChild><Link to="/market/$listingId" params={{ listingId: listing.id }}><ExternalLink aria-hidden="true" />{m.admin_market_open_listing()}</Link></DropdownMenuItem>
                  <DropdownMenuSeparator />
                  {listing.featuredRank === null ? <DropdownMenuItem onSelect={() => setPending({ listing, kind: 'feature' })}><Star aria-hidden="true" />{m.admin_market_feature()}</DropdownMenuItem>
                    : <><DropdownMenuItem onSelect={() => setPending({ listing, kind: 'feature' })}><Star aria-hidden="true" />{m.admin_market_feature_edit()}</DropdownMenuItem>
                      <DropdownMenuItem onSelect={() => act.mutate({ id: listing.id, action: { action: 'unfeature' } })}><StarOff aria-hidden="true" />{m.admin_market_unfeature()}</DropdownMenuItem></>}
                  <DropdownMenuSeparator />
                  {listing.status === 'suspended' ? <DropdownMenuItem onSelect={() => act.mutate({ id: listing.id, action: { action: 'restore', reason: '' } })}><PlayCircle aria-hidden="true" />{m.admin_market_restore()}</DropdownMenuItem>
                    : listing.status !== 'removed' ? <DropdownMenuItem onSelect={() => setPending({ listing, kind: 'suspend' })}><PauseCircle aria-hidden="true" />{m.admin_market_suspend()}</DropdownMenuItem> : null}
                  {listing.status !== 'removed' ? <DropdownMenuItem variant="destructive" onSelect={() => setPending({ listing, kind: 'remove' })}><Trash2 aria-hidden="true" />{m.admin_market_remove()}</DropdownMenuItem> : null}
                </DropdownMenuContent>
              </DropdownMenu>
            </TableCell>
          </TableRow>)}
        </TableBody>
      </Table></div> : null}
      {listings.hasNextPage ? <div className="flex justify-center border-t border-border p-2"><Button size="sm" variant="ghost" onClick={() => void listings.fetchNextPage()}>{m.market_load_more()}</Button></div> : null}
    </section>
    <FeatureDialog pending={pending?.kind === 'feature' ? pending.listing : undefined} busy={act.isPending} onClose={() => setPending(undefined)}
      onSubmit={(rank, note) => act.mutate({ id: pending!.listing.id, action: { action: 'feature', featuredRank: rank, featuredNote: note } })} />
    <ModerationDialog pending={pending && pending.kind !== 'feature' ? pending : undefined} busy={act.isPending} onClose={() => setPending(undefined)}
      onSubmit={action => act.mutate({ id: pending!.listing.id, action })} />
  </AdminPageShell>
}

function FeatureDialog({ pending, busy, onClose, onSubmit }: { pending: AdminMarketListing | undefined; busy: boolean; onClose(): void; onSubmit(rank: number, note: string): void }) {
  const { messages: m } = useI18n()
  const [rank, setRank] = useState<number | undefined>()
  const [note, setNote] = useState('')
  return <Dialog open={Boolean(pending)} onOpenChange={open => { if (!open) onClose() }}>
    <DialogContent closeLabel={m.market_close()} className="max-w-sm">
      <DialogHeader><DialogTitle>{m.admin_market_feature()}</DialogTitle></DialogHeader>
      <div className="grid gap-3">
        <Label className="grid gap-1.5 text-xs font-normal text-muted-foreground">{m.admin_market_feature_rank()}
          <NumberStepper ariaLabel={m.admin_market_feature_rank()} min={1} max={1000} value={rank ?? pending?.featuredRank ?? 1} onChange={value => setRank(value)} /></Label>
        <Label className="grid gap-1.5 text-xs font-normal text-muted-foreground">{m.admin_market_feature_note()}
          <Input maxLength={80} value={note || pending?.featuredNote || ''} onChange={event => setNote(event.target.value)} /></Label>
      </div>
      <DialogFooter><Button disabled={busy} onClick={() => onSubmit(rank ?? pending?.featuredRank ?? 1, (note || pending?.featuredNote || '').trim())}>{busy ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.admin_market_save()}</Button></DialogFooter>
    </DialogContent>
  </Dialog>
}

/** Suspending and removing always state a reason; removing confirms twice and decides what happens to buyers. */
export function ModerationDialog({ pending, busy, onClose, onSubmit }: { pending: Pending | undefined; busy: boolean; onClose(): void; onSubmit(action: AdminMarketListingAction): void }) {
  const { messages: m } = useI18n()
  const [reason, setReason] = useState('')
  const [revoke, setRevoke] = useState(true)
  const [refund, setRefund] = useState(true)
  const removing = pending?.kind === 'remove'
  return <AlertDialog open={Boolean(pending)} onOpenChange={open => { if (!open) { setReason(''); onClose() } }}>
    <AlertDialogContent>
      <AlertDialogHeader>
        <AlertDialogTitle>{removing ? m.admin_market_remove_title({ title: pending?.listing.title ?? '' }) : m.admin_market_suspend_title({ title: pending?.listing.title ?? '' })}</AlertDialogTitle>
        <AlertDialogDescription>{removing ? m.admin_market_remove_description() : m.admin_market_suspend_description()}</AlertDialogDescription>
      </AlertDialogHeader>
      <ReasonPresets value={reason} onPick={setReason} />
      <Textarea aria-label={m.admin_market_reason()} placeholder={m.admin_market_reason_placeholder()} value={reason} maxLength={500} onChange={event => setReason(event.target.value)} className="min-h-20" />
      {removing ? <div className="grid gap-2 text-sm">
        <Label className="flex items-center gap-2 font-normal"><Checkbox checked={revoke} onCheckedChange={value => setRevoke(value === true)} />{m.admin_market_revoke()}</Label>
        <Label className="flex items-center gap-2 font-normal"><Checkbox checked={refund} onCheckedChange={value => setRefund(value === true)} />{m.admin_market_refund_all()}</Label>
      </div> : null}
      <AlertDialogFooter>
        <AlertDialogCancel>{m.market_cancel()}</AlertDialogCancel>
        <AlertDialogAction disabled={!reason.trim() || busy} className={removing ? 'bg-destructive text-background hover:bg-destructive/90' : undefined}
          onClick={event => { event.preventDefault(); onSubmit(removing ? { action: 'remove', reason: reason.trim(), revokeLicenses: revoke, refund } : { action: 'suspend', reason: reason.trim() }) }}>
          {removing ? m.admin_market_remove() : m.admin_market_suspend()}
        </AlertDialogAction>
      </AlertDialogFooter>
    </AlertDialogContent>
  </AlertDialog>
}

/** The usual reasons as one-click choices; the text stays editable for anything else. */
export function ReasonPresets({ value, onPick }: { value: string; onPick(reason: string): void }) {
  const { messages: m } = useI18n()
  const presets = [m.admin_market_reject_plagiarism(), m.admin_market_reject_prohibited(), m.admin_market_reject_misleading(), m.admin_market_reject_incomplete()]
  return <div role="group" aria-label={m.admin_market_reason()} className="flex flex-wrap gap-1.5">
    {presets.map(preset => <Button key={preset} size="sm" variant="outline" aria-pressed={value === preset} className={value === preset ? 'border-input bg-accent' : undefined} onClick={() => onPick(preset)}>{preset}</Button>)}
  </div>
}
