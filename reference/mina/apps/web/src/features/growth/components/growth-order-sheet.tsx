import { type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AdminMembershipOrder, MembershipOrderStatus } from '@mina/contracts/modules/growth'
import type { PaymentEvent } from '@mina/contracts/modules/payments'
import { formatDateTime } from '@mina/i18n'
import { Loader2, RefreshCw, XCircle } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@mina/ui/components/button'
import { Sheet, SheetContent, SheetDescription, SheetHeader, SheetTitle } from '@mina/ui/components/sheet'
import { Skeleton } from '@mina/ui/components/skeleton'
import { cn } from '@mina/ui/lib/utils'
import { useI18n } from '../../../app/i18n-provider'
import type { WebMessages } from '../../../lib/i18n-messages'
import { getErrorMessage } from '../../../lib/http'
import { getAdminPayment, syncAdminPayment } from '../../payments/api/payments.client'
import { paymentKeys } from '../../payments/api/payments-keys'
import { formatMoney } from '../../payments/domain/money'
import { cancelAdminMembershipOrder, getAdminMembershipOrder } from '../api/growth.client'
import { growthKeys } from '../api/growth-keys'
import { orderStatusDotClassName, orderStatusLabel, formatPlanDuration } from '../domain/membership-format'

export function StatusLabel({ status, m }: { status: MembershipOrderStatus; m: WebMessages }) {
  return <span className="flex items-center gap-1.5 text-sm text-foreground">
    <span aria-hidden="true" className={cn('size-1.5 rounded-full', orderStatusDotClassName[status])} />{orderStatusLabel(status, m)}
  </span>
}

export function OrderSheet({ order, onClose, onChanged }: { order: AdminMembershipOrder | undefined; onClose(): void; onChanged(order: AdminMembershipOrder): void }) {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const paymentId = order?.payment?.id
  const payment = useQuery({ queryKey: paymentKeys.payment(paymentId ?? ''), queryFn: () => getAdminPayment(paymentId!), enabled: Boolean(paymentId) })
  const refresh = () => Promise.all([
    queryClient.invalidateQueries({ queryKey: growthKeys.adminOrders() }),
    queryClient.invalidateQueries({ queryKey: growthKeys.analytics() }),
    queryClient.invalidateQueries({ queryKey: growthKeys.members() }),
  ])
  const sync = useMutation({
    mutationFn: () => syncAdminPayment(paymentId!),
    onSuccess: async next => {
      queryClient.setQueryData(paymentKeys.payment(next.id), next)
      onChanged(await getAdminMembershipOrder(order!.id))
      await refresh()
      toast.success(m.membership_orders_admin_synced())
    },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const cancel = useMutation({
    mutationFn: () => cancelAdminMembershipOrder(order!.id),
    onSuccess: async next => { onChanged(next); await refresh() },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const detail = payment.data
  return <Sheet open={Boolean(order)} onOpenChange={open => { if (!open) onClose() }}>
    <SheetContent side="right" className="gap-0 overflow-y-auto data-[side=right]:w-full data-[side=right]:sm:max-w-xl">
      <SheetHeader className="border-b border-border">
        <SheetTitle>{m.membership_orders_admin_detail()}</SheetTitle>
        <SheetDescription className="font-mono text-xs">{order?.orderNo}</SheetDescription>
        {order ? <div className="flex flex-wrap items-center gap-2 pt-1">
          <StatusLabel status={order.status} m={m} />
          <span className="ml-auto flex gap-1.5">
            {paymentId ? <Button size="sm" variant="outline" disabled={sync.isPending} onClick={() => sync.mutate()}>
              {sync.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />}{m.membership_orders_admin_sync()}
            </Button> : null}
            {order.status === 'pending' ? <Button size="sm" variant="ghost" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
              <XCircle aria-hidden="true" />{m.membership_orders_admin_cancel()}
            </Button> : null}
          </span>
        </div> : null}
      </SheetHeader>
      {order ? <div className="grid gap-6 px-4 py-4">
        <Section title={m.membership_orders_admin_order()}>
          <Field label={m.membership_orders_admin_user()} value={order.account.name} />
          <Field label={m.membership_orders_admin_plan()} value={`${order.tierName} · ${formatPlanDuration(order.durationDays, m)}`} />
          <Field label={m.membership_orders_admin_amount()} value={formatMoney(order.amountMinor, order.currency, locale)} />
          <Field label={m.membership_orders_admin_created()} value={formatDateTime(order.createdAt, locale)} />
          <Field label={m.membership_orders_admin_paid_at()} value={order.paidAt ? formatDateTime(order.paidAt, locale) : undefined} />
          <Field label={m.membership_orders_admin_membership_until()} value={order.membershipEndsAt ? formatDateTime(order.membershipEndsAt, locale) : undefined} />
        </Section>
        <Section title={m.membership_orders_admin_payment()}>
          {payment.isPending && paymentId ? <Skeleton className="col-span-2 h-16" /> : null}
          {payment.isError ? <p role="alert" className="col-span-2 text-xs text-destructive">{getErrorMessage(payment.error)}<Button size="sm" variant="ghost" onClick={() => void payment.refetch()}>{m.settings_retry()}</Button></p> : null}
          {detail ? <>
            <Field label={m.membership_orders_admin_method()} value={detail.methodName} />
            <Field label={m.membership_orders_admin_payment_status()} value={paymentStatusLabel(detail.status, m)} />
            <Field label={m.membership_orders_admin_trade_no()} value={detail.tradeNo} mono />
            <Field label={m.membership_orders_admin_provider_trade()} value={detail.providerTradeId} mono />
            <Field label={m.membership_orders_admin_payer()} value={detail.payer} />
            <Field label={m.membership_orders_admin_error()} value={detail.lastErrorCode} mono />
          </> : null}
        </Section>
        {detail?.events.length ? <section className="grid gap-2">
          <h3 className="m-0 text-xs font-medium text-muted-foreground">{m.membership_orders_admin_journal()}</h3>
          <ol className="m-0 grid list-none gap-2 border-l border-border p-0 pl-3.5">
            {detail.events.map(event => <JournalRow key={event.id} event={event} />)}
          </ol>
        </section> : null}
      </div> : null}
    </SheetContent>
  </Sheet>
}

const paymentStatusLabel = (status: string, m: WebMessages): string => ({
  creating: m.payment_status_creating(), pending: m.payment_status_pending(), succeeded: m.payment_status_succeeded(),
  closed: m.payment_status_closed(), failed: m.payment_status_failed(), refunded: m.payment_status_refunded(),
} as Record<string, string>)[status] ?? status

function JournalRow({ event }: { event: PaymentEvent }) {
  const { messages: m, locale } = useI18n()
  const kind = ({
    created: m.payment_event_created(), create_failed: m.payment_event_create_failed(), notified: m.payment_event_notified(), queried: m.payment_event_queried(),
    withdrawn: m.payment_event_withdrawn(), succeeded: m.payment_event_succeeded(), closed: m.payment_event_closed(), refunded: m.payment_event_refunded(),
    amount_mismatch: m.payment_event_amount_mismatch(), error: m.payment_event_error(),
  } as Record<PaymentEvent['kind'], string>)[event.kind]
  return <li className="relative grid gap-0.5 text-xs">
    <span aria-hidden="true" className={cn('absolute top-1.5 -left-4.5 size-1.5 rounded-full', event.kind === 'succeeded' ? 'bg-success' : event.kind === 'amount_mismatch' || event.kind === 'error' || event.kind === 'create_failed' ? 'bg-destructive' : 'bg-border')} />
    <span className="flex items-center gap-2 text-foreground">{kind}
      {event.providerState ? <span className="font-mono text-micro text-muted-foreground">{event.providerState}</span> : null}
      {event.errorCode ? <span className="font-mono text-micro text-destructive">{event.errorCode}</span> : null}
      <span className="ml-auto text-muted-foreground tabular-nums">{formatDateTime(event.createdAt, locale)}</span>
    </span>
    <span className="text-micro text-muted-foreground">{({
      request: m.payment_source_request(), notify: m.payment_source_notify(), sync: m.payment_source_sync(), scheduler: m.payment_source_scheduler(), admin: m.payment_source_admin(),
    } as Record<PaymentEvent['source'], string>)[event.source]}</span>
  </li>
}

function Section({ title, children }: { title: string; children: ReactNode }) {
  return <section className="grid gap-2">
    <h3 className="m-0 text-xs font-medium text-muted-foreground">{title}</h3>
    <dl className="m-0 grid grid-cols-2 gap-3">{children}</dl>
  </section>
}

function Field({ label, value, mono = false }: { label: string; value: string | undefined; mono?: boolean }) {
  return <div className="grid min-w-0 gap-0.5">
    <dt className="text-micro text-muted-foreground">{label}</dt>
    <dd className={cn('m-0 truncate text-sm text-foreground', mono && 'font-mono text-xs')} title={value}>{value ?? '—'}</dd>
  </div>
}
