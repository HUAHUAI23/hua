import { useEffect, useState } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { MembershipOrder, MembershipOrderStatus } from '@mina/contracts/modules/growth'
import { formatDate, formatDateTime } from '@mina/i18n'
import { Clock3, Loader2, ReceiptText, Search, X } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@mina/ui/components/table'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { usePublicAiPlatformSettings } from '../../account/hooks/use-ai-credentials'
import { AccountPageShell } from '../../account/components/account-page-shell'
import { formatMoney } from '../../payments/domain/money'
import { cancelMembershipOrder, getMembershipCatalog, listMembershipOrders } from '../api/growth.client'
import { growthKeys } from '../api/growth-keys'
import { formatPlanDuration, orderStatusDotClassName, orderStatusLabel } from '../domain/membership-format'
import { MembershipCheckoutDialog, type CheckoutTarget } from './membership-checkout-dialog'
import { GrowthClosed } from './membership-panel'

const isWaiting = (order: MembershipOrder) => order.status === 'pending' && Date.parse(order.expiresAt) > Date.now()

const FILTERS = ['all', 'pending', 'paid', 'cancelled', 'expired'] as const
const headClassName = 'h-9 px-4 text-xs font-normal text-muted-foreground'
type Filter = (typeof FILTERS)[number]

const useCancelOrder = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: cancelMembershipOrder,
    onSuccess: () => queryClient.invalidateQueries({ queryKey: growthKeys.orders() }),
    onError: error => toast.error(getErrorMessage(error)),
  })
}

/** Typing settles for a moment before it becomes a request. */
const useSettled = (value: string, ms = 300) => {
  const [settled, setSettled] = useState(value)
  useEffect(() => {
    const timer = setTimeout(() => setSettled(value), ms)
    return () => clearTimeout(timer)
  }, [value, ms])
  return settled
}

/**
 * The one order that needs the member: one still waiting for payment, shown where they buy.
 * Everything already settled lives on the orders page.
 */
export function PendingOrderNotice({ onResume }: { onResume(order: MembershipOrder): void }) {
  const { messages: m, locale } = useI18n()
  const pending = useQuery({ queryKey: growthKeys.orderList({ status: 'pending' }), queryFn: () => listMembershipOrders({ status: 'pending' }) })
  const cancel = useCancelOrder()
  const order = pending.data?.items.find(isWaiting)
  if (!order) return null
  return <div role="status" className="flex flex-wrap items-center gap-x-4 gap-y-2 rounded-md bg-muted px-4 py-3">
    <Clock3 aria-hidden="true" className="size-4 shrink-0 text-warning" />
    <span className="grid min-w-0 flex-1 gap-0.5">
      <span className="text-sm font-medium text-foreground">{m.membership_pending_title()}</span>
      <span className="text-xs text-muted-foreground tabular-nums">
        {m.membership_pending_detail({ tier: order.tierName, duration: formatPlanDuration(order.durationDays, m), amount: formatMoney(order.amountMinor, order.currency, locale) })}
      </span>
    </span>
    <span className="flex gap-1.5">
      <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate(order.id)}>{m.membership_order_cancel()}</Button>
      <Button size="sm" onClick={() => onResume(order)}>{m.membership_order_resume()}</Button>
    </span>
  </div>
}

/**
 * Every membership order of the account, found by number or tier and narrowed by status.
 * A waiting order can be paid or cancelled right from its row.
 */
export function AccountOrdersPanel() {
  const { messages: m, locale } = useI18n()
  const platform = usePublicAiPlatformSettings()
  const open = platform.data?.growthEnabled === true
  const [filter, setFilter] = useState<Filter>('all')
  const [search, setSearch] = useState('')
  const q = useSettled(search.trim())
  const [checkout, setCheckout] = useState<CheckoutTarget | undefined>(undefined)
  const criteria = { ...(filter === 'all' ? {} : { status: filter as MembershipOrderStatus }), ...(q ? { q } : {}) }
  const query = useInfiniteQuery({
    queryKey: growthKeys.orderList(criteria),
    queryFn: ({ pageParam }) => listMembershipOrders({ ...criteria, ...(pageParam ? { cursor: pageParam } : {}) }),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor,
    enabled: open,
    placeholderData: previous => previous,
  })
  const catalog = useQuery({ queryKey: growthKeys.catalog(), queryFn: getMembershipCatalog, enabled: open })
  const cancel = useCancelOrder()
  const orders = query.data?.pages.flatMap(page => page.items) ?? []
  const narrowed = filter !== 'all' || Boolean(q)

  return <AccountPageShell title={m.membership_orders_page_title()} contentClassName="max-w-5xl gap-6">
    {/* The navigation already names the page; the toolbar is what a member came for. */}
    <h1 className="sr-only">{m.membership_orders_page_title()}</h1>
    {platform.data && !open ? <GrowthClosed /> : null}
    {open ? <>
      <div className="flex flex-wrap items-center gap-3">
        <div className="relative min-w-0 flex-1 basis-60">
          <Search aria-hidden="true" className="pointer-events-none absolute top-1/2 left-2.5 size-4 -translate-y-1/2 text-muted-foreground" />
          <Input className="pr-8 pl-8" value={search} maxLength={64} aria-label={m.membership_orders_search()} placeholder={m.membership_orders_search()}
            onChange={event => setSearch(event.target.value)} />
          {search ? <Button variant="ghost" size="icon-xs" className="absolute top-1/2 right-1.5 -translate-y-1/2" aria-label={m.membership_orders_search_clear()}
            onClick={() => setSearch('')}><X aria-hidden="true" /></Button> : null}
        </div>
        <ToggleGroup type="single" size="sm" aria-label={m.membership_orders_admin_filter()} className="gap-0.5 rounded-md bg-muted p-0.5"
          value={filter} onValueChange={value => { if (value) setFilter(value as Filter) }}>
          {FILTERS.map(value => <ToggleGroupItem key={value} value={value}
            className="h-7 px-3 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">
            {value === 'all' ? m.membership_orders_admin_all() : orderStatusLabel(value, m)}
          </ToggleGroupItem>)}
        </ToggleGroup>
      </div>

      <div className={cn('overflow-x-auto rounded-md border border-border transition-opacity', query.isPlaceholderData && 'opacity-60')}>
        <Table className="min-w-[44rem]">
          <TableHeader>
            <TableRow className="hover:bg-transparent">
              <TableHead className={headClassName}>{m.membership_orders_admin_plan()}</TableHead>
              <TableHead className={cn(headClassName, 'text-right')}>{m.membership_orders_admin_amount()}</TableHead>
              <TableHead className={headClassName}>{m.membership_orders_admin_status()}</TableHead>
              <TableHead className={headClassName}>{m.membership_orders_admin_created()}</TableHead>
              <TableHead className={headClassName}>{m.membership_orders_admin_membership_until()}</TableHead>
              <TableHead className={cn(headClassName, 'w-0')}><span className="sr-only">{m.membership_orders_actions()}</span></TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {query.isPending ? [0, 1, 2].map(index => <TableRow key={index}><TableCell colSpan={6} className="px-4 py-3"><Skeleton className="h-6" /></TableCell></TableRow>) : null}
            {query.isError ? <TableRow><TableCell colSpan={6} className="py-6 text-center text-sm text-destructive">{getErrorMessage(query.error)}</TableCell></TableRow> : null}
            {query.isSuccess && !orders.length ? <TableRow className="hover:bg-transparent"><TableCell colSpan={6} className="py-14">
              <div className="grid justify-items-center gap-2 text-center">
                <ReceiptText aria-hidden="true" className="size-5 text-foreground-quaternary" />
                <p className="m-0 text-sm text-foreground">{narrowed ? m.membership_orders_none_matching() : m.membership_orders_empty()}</p>
                {narrowed
                  ? <Button variant="ghost" size="sm" onClick={() => { setSearch(''); setFilter('all') }}>{m.membership_orders_reset()}</Button>
                  : <Button variant="ghost" size="sm" asChild><Link to="/account/membership">{m.membership_orders_browse()}</Link></Button>}
              </div>
            </TableCell></TableRow> : null}
            {orders.map(order => {
              const waiting = isWaiting(order)
              return <TableRow key={order.id} className="hover:bg-accent/40">
                <TableCell className="px-4 py-2.5">
                  <span className="grid gap-0.5">
                    <span className="text-caption text-foreground">{order.tierName} · {formatPlanDuration(order.durationDays, m)}</span>
                    <span className="font-mono text-micro text-foreground-quaternary">{order.orderNo}</span>
                  </span>
                </TableCell>
                <TableCell className="px-4 py-2.5 text-right text-caption tabular-nums text-foreground">{formatMoney(order.amountMinor, order.currency, locale)}</TableCell>
                <TableCell className="px-4 py-2.5">
                  <span className="flex items-center gap-1.5 text-xs text-foreground-secondary">
                    <span aria-hidden="true" className={cn('size-1.5 rounded-full', orderStatusDotClassName[order.status])} />{orderStatusLabel(order.status, m)}
                  </span>
                </TableCell>
                <TableCell className="px-4 py-2.5 text-xs text-muted-foreground tabular-nums">{formatDateTime(order.createdAt, locale)}</TableCell>
                <TableCell className="px-4 py-2.5 text-xs text-muted-foreground tabular-nums">{order.membershipEndsAt ? formatDate(order.membershipEndsAt, locale) : '—'}</TableCell>
                <TableCell className="px-4 py-2.5 text-right">
                  {waiting ? <span className="flex justify-end gap-1.5">
                    <Button size="xs" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate(order.id)}>{m.membership_order_cancel()}</Button>
                    <Button size="xs" onClick={() => setCheckout({ kind: 'order', order })}>{m.membership_order_resume()}</Button>
                  </span> : null}
                </TableCell>
              </TableRow>
            })}
          </TableBody>
        </Table>
      </div>
      {query.hasNextPage ? <Button variant="ghost" size="sm" className="justify-self-center" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
        {query.isFetchingNextPage ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.membership_orders_more()}
      </Button> : null}
      <MembershipCheckoutDialog target={checkout} methods={catalog.data?.methods ?? []} credits={catalog.data?.credits} onClose={() => setCheckout(undefined)} />
    </> : null}
  </AccountPageShell>
}
