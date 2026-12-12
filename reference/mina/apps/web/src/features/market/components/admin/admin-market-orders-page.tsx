import { useState } from 'react'
import { useInfiniteQuery, useMutation, useQueryClient } from '@tanstack/react-query'
import type { AdminMarketOrder } from '@mina/contracts/modules/market'
import { formatDate, formatDateTime } from '@mina/i18n'
import { ArrowRight, ShieldAlert, Undo2 } from 'lucide-react'
import { toast } from 'sonner'

import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { Button } from '@mina/ui/components/button'
import { Checkbox } from '@mina/ui/components/checkbox'
import { Label } from '@mina/ui/components/label'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@mina/ui/components/table'
import { Textarea } from '@mina/ui/components/textarea'

import { useI18n } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { AdminFilterBar } from '../../../admin/components/AdminFilterBar'
import { AdminFilterSelect, AdminSearchInput } from '../../../admin/components/AdminFilterSelect'
import { AdminPageShell } from '../../../admin/components/AdminPageShell'
import { useSettledFilter } from '../../../growth/hooks/use-growth-analytics'
import { listAdminOrders, refundAdminOrder } from '../../api/market.client'
import { marketKeys } from '../../api/market-keys'
import { formatCredits, settlementLabel } from '../../domain/market-format'
import { useIsAdmin } from '../../hooks/use-market'
import { MarketEmptyState } from '../market-empty-state'
import { StatusDot } from '../market-status'

/** Every sale with its split and settlement; risk-flagged sales stand out; refunds are one menu away. */
export function AdminMarketOrdersPage() {
  const { messages: m, locale } = useI18n()
  const admin = useIsAdmin()
  const queryClient = useQueryClient()
  const [settlementStatus, setSettlementStatus] = useState('')
  const [risky, setRisky] = useState('')
  const [q, setQ] = useState('')
  const settledQ = useSettledFilter(q.trim())
  const query = { settlementStatus: settlementStatus || undefined, risky: risky || undefined, q: settledQ || undefined }
  const orders = useInfiniteQuery({
    queryKey: marketKeys.adminOrders(query),
    queryFn: ({ pageParam }) => listAdminOrders(query, pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor,
    placeholderData: previous => previous,
    enabled: admin,
  })
  const items = orders.data?.pages.flatMap(page => page.items) ?? []
  const [refunding, setRefunding] = useState<AdminMarketOrder>()
  const [reason, setReason] = useState('')
  const [revoke, setRevoke] = useState(true)
  const refund = useMutation({
    mutationFn: () => refundAdminOrder(refunding!.id, { reason: reason.trim(), revoke }),
    onSuccess: async () => { toast.success(m.admin_market_refunded()); setRefunding(undefined); setReason(''); await queryClient.invalidateQueries({ queryKey: marketKeys.admin() }) },
    onError: error => toast.error(getErrorMessage(error)),
  })
  return <AdminPageShell access="operate" title={m.admin_market_orders_title()} description={m.admin_market_orders_description()}>
    <section className="min-w-0 overflow-hidden rounded-md border border-border" aria-busy={orders.isFetching}>
      <AdminFilterBar active={Boolean(settlementStatus || risky || q)} resetLabel={m.market_clear_filters()} onReset={() => { setSettlementStatus(''); setRisky(''); setQ('') }}
        search={<AdminSearchInput value={q} onChange={value => setQ(value.slice(0, 64))} placeholder={m.admin_market_order_search()} clearLabel={m.market_clear_filters()} className="w-72 flex-none basis-auto max-sm:w-full" />}>
        <AdminFilterSelect label={m.market_col_settlement()} allLabel={m.market_tags_all()} value={settlementStatus} options={(['pending', 'settled', 'cancelled', 'free'] as const).map(value => ({ value, label: settlementLabel(value, m) }))} onChange={setSettlementStatus} />
        <AdminFilterSelect label={m.admin_market_risk()} allLabel={m.market_tags_all()} value={risky} options={[{ value: 'true', label: m.admin_market_risky() }, { value: 'false', label: m.admin_market_not_risky() }]} onChange={setRisky} />
      </AdminFilterBar>
      {orders.isPending ? <div className="grid gap-2 p-4"><Skeleton className="h-9" /></div> : null}
      {orders.isError ? <p role="alert" className="m-0 p-4 text-sm text-destructive">{getErrorMessage(orders.error)}</p> : null}
      {orders.data && !items.length ? <MarketEmptyState compact mark="listing" title={m.admin_market_orders_empty()} description={m.admin_market_orders_empty_hint()} /> : null}
      {items.length ? <div className="overflow-x-auto"><Table className="min-w-[66rem]">
        <TableHeader><TableRow className="hover:bg-transparent">
          {[m.market_col_package(), m.admin_market_col_parties(), m.market_col_price(), m.market_col_commission(), m.market_col_settlement(), m.market_col_date(), ''].map((label, index) =>
            <TableHead key={index} className="h-9 px-4 text-xs font-normal text-muted-foreground">{label}</TableHead>)}
        </TableRow></TableHeader>
        <TableBody>
          {items.map(order => <TableRow key={order.id} className="group hover:bg-accent">
            <TableCell className="max-w-72 px-4 py-2.5">
              <span className="grid min-w-0 gap-0.5">
                <span className="truncate text-sm font-medium text-foreground">{order.listing.title}</span>
                <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground">
                  <span className="truncate tabular-nums">{order.orderNo}</span>
                  {order.riskFlags.map(flag => <span key={flag} className="flex shrink-0 items-center gap-1 text-warning"><ShieldAlert aria-hidden="true" className="size-3" />{flag === 'same_ip' ? m.admin_market_flag_same_ip() : m.admin_market_flag_invite()}</span>)}
                </span>
              </span>
            </TableCell>
            <TableCell className="px-4">
              <span className="flex min-w-0 items-center gap-1.5 text-caption text-foreground-secondary">
                <span className="max-w-28 truncate" title={m.admin_market_buyer()}>{order.buyer.name}</span>
                <ArrowRight aria-hidden="true" className="size-3 shrink-0 text-foreground-quaternary" />
                <span className="max-w-28 truncate" title={m.admin_market_col_seller()}>{order.seller.name}</span>
              </span>
            </TableCell>
            <TableCell className="px-4">
              <span className="grid gap-0.5">
                <span className={order.price ? 'text-caption text-foreground tabular-nums' : 'text-caption text-muted-foreground'}>{order.price ? formatCredits(order.price, locale) : m.market_price_free()}</span>
                {order.refundAmount ? <span className="text-xs text-destructive tabular-nums">{m.admin_market_refunded_amount({ amount: formatCredits(order.refundAmount, locale) })}</span> : null}
              </span>
            </TableCell>
            <TableCell className="px-4 text-caption text-muted-foreground tabular-nums">{order.price ? formatCredits(order.commissionAmount, locale) : '—'}</TableCell>
            <TableCell className="px-4">
              <span className="grid gap-0.5">
                <StatusDot label={settlementLabel(order.settlementStatus, m)}
                  tone={order.settlementStatus === 'settled' ? 'success' : order.settlementStatus === 'pending' ? 'warning' : 'neutral'} />
                {order.status === 'revoked' ? <span className="pl-3 text-xs text-destructive">{m.admin_market_license_revoked()}</span>
                  : order.settlementStatus === 'pending' && order.settleAt ? <span className="pl-3 text-xs text-muted-foreground tabular-nums">{m.market_seller_settles_on({ date: formatDate(order.settleAt, locale) })}</span> : null}
              </span>
            </TableCell>
            <TableCell className="px-4 text-caption text-muted-foreground tabular-nums" title={formatDateTime(order.createdAt, locale)}>{formatDate(order.createdAt, locale)}</TableCell>
            <TableCell className="px-2 text-right">{order.price > order.refundAmount
              ? <Button size="sm" variant="ghost" className="text-muted-foreground hover:text-foreground" onClick={() => setRefunding(order)}><Undo2 aria-hidden="true" />{m.admin_market_refund()}</Button> : null}</TableCell>
          </TableRow>)}
        </TableBody>
      </Table></div> : null}
      {orders.hasNextPage ? <div className="flex justify-center border-t border-border p-2"><Button size="sm" variant="ghost" onClick={() => void orders.fetchNextPage()}>{m.market_load_more()}</Button></div> : null}
    </section>
    <AlertDialog open={Boolean(refunding)} onOpenChange={open => { if (!open) setRefunding(undefined) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.admin_market_refund_title({ order: refunding?.orderNo ?? '' })}</AlertDialogTitle>
          <AlertDialogDescription>{refunding?.settlementStatus === 'settled' ? m.admin_market_refund_settled() : m.admin_market_refund_pending()}</AlertDialogDescription>
        </AlertDialogHeader>
        {refunding ? <dl className="m-0 grid gap-1.5 rounded-md bg-muted px-3.5 py-3 text-caption">
          <div className="flex justify-between gap-3"><dt className="text-muted-foreground">{m.admin_market_refund_to_buyer({ name: refunding.buyer.name })}</dt><dd className="m-0 font-medium tabular-nums">{formatCredits(refunding.price - refunding.refundAmount, locale)}</dd></div>
        </dl> : null}
        <Textarea aria-label={m.admin_market_reason()} placeholder={m.admin_market_reason_placeholder()} value={reason} maxLength={500} onChange={event => setReason(event.target.value)} className="min-h-20" />
        <Label className="flex items-center gap-2 text-sm font-normal"><Checkbox checked={revoke} onCheckedChange={value => setRevoke(value === true)} />{m.admin_market_revoke_one()}</Label>
        <AlertDialogFooter>
          <AlertDialogCancel>{m.market_cancel()}</AlertDialogCancel>
          <AlertDialogAction disabled={!reason.trim() || refund.isPending} onClick={event => { event.preventDefault(); refund.mutate() }}>{m.admin_market_refund()}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </AdminPageShell>
}
