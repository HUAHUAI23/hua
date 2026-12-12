import type { AdminMembershipOrder, AdminMembershipOrderListQuery } from '@mina/contracts/modules/growth'
import { formatDateTime } from '@mina/i18n'
import { Button } from '@mina/ui/components/button'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@mina/ui/components/table'
import { useI18n } from '../../../app/i18n-provider'
import { formatMoney } from '../../payments/domain/money'
import { formatPlanDuration } from '../domain/membership-format'
import { useGrowthOrders } from '../hooks/use-growth-analytics'
import { GrowthReadError } from './growth-analytics-shared'
import { StatusLabel } from './growth-order-sheet'

export function GrowthOrdersTable({ query, onOrder, compact = false }: { query: AdminMembershipOrderListQuery; onOrder(order: AdminMembershipOrder): void; compact?: boolean }) {
  const { messages: m, locale } = useI18n()
  const result = useGrowthOrders(query)
  const orders = result.data?.pages.flatMap(p => p.items) ?? []
  return <section className="min-w-0 overflow-hidden rounded-md border border-border" aria-busy={result.isFetching}>
    {result.isError ? <GrowthReadError error={result.error} retry={() => void result.refetch()} /> : null}
    {result.isPending ? <div className="grid gap-3 p-4"><Skeleton className="h-9" /><Skeleton className="h-9" /><Skeleton className="h-9" /></div> :
      <div className="overflow-x-auto"><Table className="min-w-[48rem]">
        <TableHeader><TableRow className="hover:bg-transparent">
          {[m.membership_orders_admin_plan(), m.membership_orders_admin_user(), m.membership_orders_admin_amount(), m.membership_orders_admin_status(), m.membership_orders_admin_method(), m.membership_orders_admin_created()].map((label, i) => <TableHead key={label} className={`h-9 px-4 text-xs font-normal text-muted-foreground ${i === 2 ? 'text-right' : ''}`}>{label}</TableHead>)}
        </TableRow></TableHeader>
        <TableBody>
          {!orders.length && !result.isError ? <TableRow><TableCell colSpan={6} className="py-12 text-center text-sm text-muted-foreground">{m.membership_orders_admin_empty()}</TableCell></TableRow> : null}
          {orders.map(order => <TableRow key={order.id} onClick={() => onOrder(order)} className="cursor-pointer hover:bg-accent">
            <TableCell className="px-4 py-2.5"><Button variant="ghost" className="grid h-auto justify-items-start gap-0.5 px-0 text-left font-normal" onClick={e => { e.stopPropagation(); onOrder(order) }}>
              <span className="text-caption">{order.tierName} · {formatPlanDuration(order.durationDays, m)}</span><span className="text-micro text-muted-foreground tabular-nums">{order.orderNo}</span>
            </Button></TableCell>
            <TableCell className="max-w-48 truncate px-4 text-caption text-foreground-secondary">{order.account.name}</TableCell>
            <TableCell className="px-4 text-right text-caption tabular-nums">{formatMoney(order.amountMinor, order.currency, locale)}</TableCell>
            <TableCell className="px-4"><StatusLabel status={order.status} m={m} /></TableCell>
            <TableCell className="px-4 text-xs text-muted-foreground">{order.payment?.methodName ?? '—'}</TableCell>
            <TableCell className="px-4 text-xs text-muted-foreground tabular-nums">{formatDateTime(order.createdAt, locale)}</TableCell>
          </TableRow>)}
        </TableBody>
      </Table></div>}
    {!compact && result.hasNextPage ? <div className="flex justify-center border-t border-border p-2"><Button variant="ghost" size="sm" disabled={result.isFetching || result.isPlaceholderData} onClick={() => void result.fetchNextPage()}>{m.membership_orders_more()}</Button></div> : null}
  </section>
}
