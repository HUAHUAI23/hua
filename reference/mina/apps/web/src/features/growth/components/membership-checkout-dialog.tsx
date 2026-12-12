import { useEffect, useRef, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AccountMembershipPlan, MembershipOrder } from '@mina/contracts/modules/growth'
import type { PublicPaymentMethod } from '@mina/contracts/modules/payments'
import { formatDate } from '@mina/i18n'
import { ChevronRight, CircleCheck, Loader2, QrCode, RefreshCw, Zap } from 'lucide-react'
import { formatNumber } from '@mina/i18n'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { formatMoney } from '../../payments/domain/money'
import { PaymentCode, PaymentSummary } from '../../payments/components/PaymentStage'
import { cancelMembershipOrder, createMembershipOrder, getMembershipOrder } from '../api/growth.client'
import { growthKeys } from '../api/growth-keys'
import { formatOutcome, formatPlanDuration } from '../domain/membership-format'

/** A new purchase (a plan of a tier) or an order already waiting for payment. */
export type CheckoutTarget =
  | { kind: 'plan'; plan: AccountMembershipPlan; tierName: string }
  | { kind: 'order'; order: MembershipOrder }

const POLL_MS = 2_000
const methodClassName = 'flex h-11 w-full items-center gap-3 rounded-md border border-border px-3.5 text-left text-sm text-foreground transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none disabled:opacity-60'

/** Ticks every second while mounted, for the code's countdown. */
const useSecondClock = (active: boolean) => {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!active) return
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [active])
  return now
}

const formatCountdown = (ms: number): string => {
  const seconds = Math.max(Math.ceil(ms / 1000), 0)
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, '0')}`
}

/**
 * Pays for a membership by scanning a code. The order is created as soon as the dialog opens
 * (one method) or a method is chosen; its state is polled every two seconds, and each poll lets
 * the server ask the provider, so the dialog turns to "paid" within moments of the scan.
 */
export function MembershipCheckoutDialog({ target, methods, credits, onClose }: { target: CheckoutTarget | undefined; methods: PublicPaymentMethod[]; credits?: { enabled: boolean; balance: number } | undefined; onClose(): void }) {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const [orderId, setOrderId] = useState<string | undefined>(undefined)
  const [methodId, setMethodId] = useState<string | undefined>(undefined)
  const startedFor = useRef<CheckoutTarget | undefined>(undefined)
  const announced = useRef<string | undefined>(undefined)

  const create = useMutation({
    mutationFn: (input: { planId: string; methodId: string } | { planId: string; payWith: 'credits' }) => createMembershipOrder(input),
    onSuccess: order => {
      queryClient.setQueryData(growthKeys.order(order.id), order)
      setOrderId(order.id)
      void queryClient.invalidateQueries({ queryKey: growthKeys.orders() })
      // A credit payment settles at once: the balance moved.
      if (order.paymentKind === 'credits') void queryClient.invalidateQueries({ queryKey: ['account'] })
    },
  })
  const order = useQuery({
    queryKey: growthKeys.order(orderId ?? ''),
    queryFn: () => getMembershipOrder(orderId!, true),
    enabled: Boolean(orderId),
    refetchInterval: query => query.state.data?.status === 'pending' ? POLL_MS : false,
    refetchIntervalInBackground: false,
  })
  const cancel = useMutation({
    mutationFn: () => cancelMembershipOrder(orderId!),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: growthKeys.orders() })
      onClose()
    },
    onError: error => toast.error(getErrorMessage(error)),
  })

  const planId = target?.kind === 'plan' ? target.plan.id : target?.order.planId
  // Credits pay for a plan priced in credits while the account sees credits.
  const creditPrice = target?.kind === 'plan' && credits?.enabled ? target.plan.creditPrice : null
  const start = (chosen: string) => {
    if (!planId) return
    setMethodId(chosen)
    create.mutate({ planId, methodId: chosen })
  }
  const payWithCredits = () => {
    if (!planId) return
    setMethodId(undefined)
    create.mutate({ planId, payWith: 'credits' })
  }

  // Opening the dialog starts the checkout: a waiting order is resumed, a plan with one way to pay is ordered at once.
  useEffect(() => {
    if (!target || startedFor.current === target) return
    startedFor.current = target
    create.reset()
    setMethodId(undefined)
    if (target.kind === 'order') {
      queryClient.setQueryData(growthKeys.order(target.order.id), target.order)
      setOrderId(target.order.id)
    } else {
      setOrderId(undefined)
      if (methods.length === 1 && !(target.plan.creditPrice && credits?.enabled)) start(methods[0]!.id)
    }
  // Once per target: `start` and `create` change identity on every render.
  }, [target, methods])

  const current = order.data
  const paid = current?.status === 'paid'
  const now = useSecondClock(Boolean(target) && current?.status === 'pending')
  const remaining = current ? Date.parse(current.expiresAt) - now : 0
  const expired = Boolean(current) && (current!.status === 'expired' || current!.status === 'cancelled' || (current!.status === 'pending' && remaining <= 0))

  useEffect(() => {
    if (!paid || !current || announced.current === current.id) return
    announced.current = current.id
    void queryClient.invalidateQueries({ queryKey: growthKeys.membership() })
    toast.success(m.membership_checkout_paid_toast())
  }, [current, m, paid, queryClient])

  const close = () => { if (!cancel.isPending) onClose() }
  const summary = target?.kind === 'plan'
    ? { tierName: target.tierName, durationDays: target.plan.durationDays, amountMinor: target.plan.priceMinor, currency: target.plan.currency, listPriceMinor: target.plan.listPriceMinor }
    : target ? { tierName: target.order.tierName, durationDays: target.order.durationDays, amountMinor: target.order.amountMinor, currency: target.order.currency, listPriceMinor: null } : undefined
  const methodName = current?.payment?.methodName ?? methods.find(method => method.id === methodId)?.name ?? methods[0]?.name ?? ''
  const choosing = !orderId && !create.isPending && !create.isError && (methods.length > 1 || Boolean(creditPrice))

  return <Dialog open={Boolean(target)} onOpenChange={open => { if (!open) close() }}>
    <DialogContent closeLabel={m.growth_cancel()} className="max-w-sm">
      <DialogHeader>
        <DialogTitle>{paid ? m.membership_checkout_paid_title() : choosing ? m.membership_checkout_choose_title() : m.membership_checkout_title({ method: methodName })}</DialogTitle>
        {/* The summary row below names the plan; the description says what happens once paid. */}
        {!paid ? <DialogDescription>{m.membership_checkout_hint()}</DialogDescription> : null}
      </DialogHeader>

      {summary && !paid ? <PaymentSummary title={summary.tierName} detail={formatPlanDuration(summary.durationDays, m)}
        amount={formatMoney(summary.amountMinor, summary.currency, locale)}
        listAmount={summary.listPriceMinor ? formatMoney(summary.listPriceMinor, summary.currency, locale) : undefined} /> : null}

      {choosing ? <div role="radiogroup" aria-label={m.membership_checkout_choose_title()} className="grid gap-2">
        {methods.map(method => <button key={method.id} type="button" onClick={() => start(method.id)} className={methodClassName}>
          <QrCode aria-hidden="true" className="size-4 text-muted-foreground" /><span className="flex-1">{method.name}</span>
          <ChevronRight aria-hidden="true" className="size-4 text-foreground-quaternary" />
        </button>)}
        {creditPrice ? <button type="button" disabled={(credits?.balance ?? 0) < creditPrice} onClick={payWithCredits} className={methodClassName}>
          <Zap aria-hidden="true" className="size-4 text-muted-foreground" /><span className="flex-1">{m.membership_checkout_credits({ credits: formatNumber(creditPrice, locale) })}</span>
          <span className="text-xs text-muted-foreground tabular-nums">{(credits?.balance ?? 0) < creditPrice ? m.membership_checkout_credits_short() : m.membership_checkout_credits_balance({ balance: formatNumber(credits?.balance ?? 0, locale) })}</span>
        </button> : null}
      </div> : null}

      {!choosing && paid ? <PaidState order={current!} /> : null}
      {!choosing && !paid ? <div className="grid gap-3">
        <PaymentCode
          state={create.isError
            ? { kind: 'problem', title: m.membership_checkout_problem_title(), message: getErrorMessage(create.error),
                action: <Button variant="outline" size="sm" disabled={create.isPending} onClick={() => methodId && start(methodId)}><RefreshCw aria-hidden="true" />{m.settings_retry()}</Button> }
            : current?.payment?.checkout && !expired ? { kind: 'ready', value: current.payment.checkout.content, label: m.membership_checkout_qr_label({ method: methodName }) }
              : expired ? { kind: 'closed', value: current?.payment?.checkout?.content ?? 'expired', label: m.membership_checkout_expired(),
                  ...(planId && methods.length ? { action: <Button size="sm" disabled={create.isPending} onClick={() => start(methodId ?? methods[0]!.id)}>
                    {create.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : <RefreshCw aria-hidden="true" />}{m.membership_checkout_refresh()}
                  </Button> } : {}) }
                : { kind: 'preparing', label: m.membership_checkout_preparing() }}
          caption={!create.isError && current?.payment?.checkout && !expired ? m.membership_checkout_scan({ method: methodName }) : undefined}
          footnote={!create.isError && current?.payment?.checkout && !expired ? m.membership_checkout_expires_in({ time: formatCountdown(remaining) }) : undefined}
        />
        {target?.kind === 'plan' && target.plan.outcome && !expired && !create.isError ? <p className="m-0 rounded-md bg-muted px-3 py-2 text-center text-xs leading-5 text-foreground-secondary">{formatOutcome(target.plan.outcome, locale, m)}</p> : null}
      </div> : null}

      {!paid && current?.status === 'pending' && !expired ? <DialogFooter className="flex-row items-center justify-between gap-2 sm:justify-between">
        <Button variant="ghost" size="sm" disabled={cancel.isPending} onClick={() => cancel.mutate()}>
          {cancel.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.membership_checkout_cancel_order()}
        </Button>
        <Button variant="outline" size="sm" disabled={order.isFetching} onClick={() => void order.refetch()}>
          {order.isFetching ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.membership_checkout_paid_check()}
        </Button>
      </DialogFooter> : null}
      {paid ? <DialogFooter><Button onClick={onClose}>{m.membership_checkout_done()}</Button></DialogFooter> : null}
    </DialogContent>
  </Dialog>
}

function PaidState({ order }: { order: MembershipOrder }) {
  const { messages: m, locale } = useI18n()
  return <div role="status" className="grid justify-items-center gap-2 py-4 text-center">
    <CircleCheck aria-hidden="true" className="size-8 text-success" />
    <p className="m-0 text-sm font-medium text-foreground">{m.membership_checkout_paid_heading({ tier: order.tierName })}</p>
    {order.membershipEndsAt ? <p className="m-0 text-xs text-muted-foreground tabular-nums">{m.membership_checkout_paid_until({ date: formatDate(order.membershipEndsAt, locale) })}</p> : null}
  </div>
}
