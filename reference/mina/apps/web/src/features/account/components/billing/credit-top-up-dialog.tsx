import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { CreditTopUpPack } from '@mina/contracts/modules/billing'
import { formatNumber } from '@mina/i18n'
import { Check, CircleCheck, Loader2, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { PaymentCode, PaymentSummary } from '../../../payments/components/PaymentStage'
import { formatMoney } from '../../../payments/domain/money'
import { accountKeys } from '../../api/account-keys'
import { cancelCreditTopUp, createCreditTopUp, creditTopUpKeys, getCreditTopUp, getCreditTopUpCatalog } from '../../api/credit-top-up.client'

const POLL_MS = 2_000

/**
 * Buying credits in two moves: pick a pack — what arrives and what it costs read side by side —
 * then pay with the one button. The order is created on that click and polled every two seconds
 * until paid, the same way a membership checkout is.
 */
export function CreditTopUpDialog({ open, onClose, onPaid }: { open: boolean; onClose(): void; onPaid?(): void }) {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const catalog = useQuery({ queryKey: creditTopUpKeys.catalog(), queryFn: getCreditTopUpCatalog, enabled: open })
  const [packId, setPackId] = useState<string>()
  const [orderId, setOrderId] = useState<string>()
  const packs = catalog.data?.packs ?? []
  const methods = catalog.data?.methods ?? []
  const pack = packs.find(item => item.id === packId)

  useEffect(() => {
    if (!open) { setOrderId(undefined); return }
    // The second pack is preselected: usually the first with a bonus, rarely the most expensive.
    if (!packId && packs[0]) setPackId(packs[1]?.id ?? packs[0].id)
  }, [open, packId, packs])

  const create = useMutation({
    mutationFn: (methodId: string) => createCreditTopUp({ packId: packId!, methodId }),
    onSuccess: order => { queryClient.setQueryData(creditTopUpKeys.order(order.id), order); setOrderId(order.id) },
  })
  const order = useQuery({
    queryKey: creditTopUpKeys.order(orderId ?? ''),
    queryFn: () => getCreditTopUp(orderId!, true),
    enabled: Boolean(orderId),
    refetchInterval: query => query.state.data?.status === 'pending' ? POLL_MS : false,
  })
  const cancel = useMutation({ mutationFn: () => cancelCreditTopUp(orderId!), onSettled: () => setOrderId(undefined) })
  const paid = order.data?.status === 'succeeded'
  const closed = Boolean(order.data && ['cancelled', 'expired', 'failed'].includes(order.data.status))
  const pending = Boolean(orderId) && !paid && !closed

  useEffect(() => {
    if (!paid) return
    void queryClient.invalidateQueries({ queryKey: accountKeys.billing() })
    void queryClient.invalidateQueries({ queryKey: creditTopUpKeys.catalog() })
    void queryClient.invalidateQueries({ queryKey: accountKeys.aiPlatform() })
    toast.success(m.credit_top_up_paid_toast())
    onPaid?.()
  }, [paid])

  const unavailable = catalog.data && (!catalog.data.enabled || !packs.length || !methods.length)
  const amount = pack ? formatMoney(pack.amountMinor, 'CNY', locale) : ''
  const arrives = pack ? pack.credits + pack.bonusCredits : 0
  return <Dialog open={open} onOpenChange={value => { if (!value && !cancel.isPending) onClose() }}>
    <DialogContent closeLabel={m.credit_top_up_close()} className="max-w-md">
      <DialogHeader>
        <DialogTitle>{paid ? m.credit_top_up_paid_title() : m.credit_top_up_title()}</DialogTitle>
        <DialogDescription>{catalog.data ? m.credit_top_up_balance({ balance: formatNumber(catalog.data.balance, locale) }) : m.credit_top_up_loading()}</DialogDescription>
      </DialogHeader>

      {catalog.isPending ? <div role="status" className="grid h-32 place-items-center"><Loader2 aria-hidden="true" className="size-4 animate-spin text-muted-foreground" /></div> : null}
      {catalog.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(catalog.error)}</p> : null}
      {unavailable ? <p className="m-0 rounded-md bg-muted px-4 py-3 text-sm text-foreground-secondary">{m.credit_top_up_unavailable()}</p> : null}

      {!unavailable && catalog.data && !orderId && !paid ? <div className="grid gap-4">
        <div role="radiogroup" aria-label={m.credit_top_up_packs()} className="grid grid-cols-2 gap-2">
          {packs.map(item => <PackOption key={item.id} pack={item} selected={item.id === packId} onSelect={() => setPackId(item.id)} />)}
        </div>
        {pack ? <dl className="m-0 grid gap-1.5 border-t border-border pt-3 text-sm">
          <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">{m.credit_top_up_arrives()}</dt>
            <dd className="m-0 tabular-nums">{m.credit_top_up_pack_credits({ credits: formatNumber(arrives, locale) })}</dd></div>
          <div className="flex items-baseline justify-between gap-3"><dt className="text-muted-foreground">{m.credit_top_up_amount_due()}</dt>
            <dd className="m-0 text-base font-semibold tabular-nums">{amount}</dd></div>
        </dl> : null}
        <div className="grid gap-2">
          {methods.map((method, index) => <Button key={method.id} variant={index === 0 ? 'default' : 'outline'} className="h-9 w-full" disabled={!pack || create.isPending} onClick={() => create.mutate(method.id)}>
            {create.isPending && create.variables === method.id ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
            {m.credit_top_up_pay_with({ method: method.name })}
          </Button>)}
        </div>
        {create.isError ? <p role="alert" className="m-0 text-xs text-destructive">{getErrorMessage(create.error)}</p> : null}
      </div> : null}

      {orderId && !paid ? <div className="grid gap-4">
        {order.data ? <PaymentSummary title={m.credit_top_up_pack_credits({ credits: formatNumber(order.data.credits, locale) })}
          detail={order.data.bonusCredits ? m.credit_top_up_pack_bonus({ credits: formatNumber(order.data.bonusCredits, locale) }) : undefined}
          amount={formatMoney(order.data.amountMinor, 'CNY', locale)} /> : null}
        <PaymentCode
          state={order.data?.payment?.checkout && !closed ? { kind: 'ready', value: order.data.payment.checkout.content, label: m.credit_top_up_qr_label() }
            : closed ? { kind: 'closed', value: order.data?.payment?.checkout?.content ?? 'closed', label: m.credit_top_up_expired(),
                action: <Button size="sm" onClick={() => setOrderId(undefined)}><RefreshCw aria-hidden="true" />{m.credit_top_up_again()}</Button> }
              : { kind: 'preparing', label: m.membership_checkout_preparing() }}
          caption={pending && order.data?.payment?.checkout ? m.credit_top_up_scan_hint({ method: order.data.payment.methodName ?? '' }) : undefined}
        />
      </div> : null}

      {paid ? <div role="status" className="grid justify-items-center gap-2 py-6 text-center">
        <CircleCheck aria-hidden="true" className="size-8 text-success" />
        <p className="m-0 text-sm font-medium">{m.credit_top_up_paid_heading({ credits: formatNumber((order.data?.credits ?? 0) + (order.data?.bonusCredits ?? 0), locale) })}</p>
      </div> : null}

      {pending ? <DialogFooter className="flex-row items-center justify-between gap-2 sm:justify-between">
        <Button variant="ghost" size="sm" disabled={cancel.isPending} onClick={() => cancel.mutate()}>{m.credit_top_up_cancel()}</Button>
        <Button variant="outline" size="sm" disabled={order.isFetching} onClick={() => void order.refetch()}>
          {order.isFetching ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.membership_checkout_paid_check()}
        </Button>
      </DialogFooter> : null}
      {paid ? <DialogFooter><Button onClick={onClose}>{m.credit_top_up_done()}</Button></DialogFooter> : null}
    </DialogContent>
  </Dialog>
}

/**
 * A pack: the credits as the headline, the price and any bonus under it; the chosen one carries the
 * check. The admin console previews packs with this same card.
 */
export function PackOption({ onSelect, pack, selected }: { onSelect(): void; pack: CreditTopUpPack; selected: boolean }) {
  const { messages: m, locale } = useI18n()
  return <button type="button" role="radio" aria-checked={selected} onClick={onSelect}
    className={cn('relative grid gap-1 rounded-md border px-3.5 py-3 text-left transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
      selected ? 'border-primary' : 'border-border')}>
    <span className="flex items-baseline gap-1">
      <span className="text-lg leading-6 font-semibold text-foreground tabular-nums">{formatNumber(pack.credits, locale)}</span>
      <span className="text-xs text-muted-foreground">{m.market_credits_unit()}</span>
    </span>
    <span className="flex items-center gap-2 text-xs tabular-nums">
      <span className="text-foreground-secondary">{formatMoney(pack.amountMinor, 'CNY', locale)}</span>
      {pack.bonusCredits ? <span className="text-success">{m.credit_top_up_pack_bonus({ credits: formatNumber(pack.bonusCredits, locale) })}</span> : null}
    </span>
    {selected ? <span aria-hidden="true" className="absolute top-2.5 right-2.5 grid size-4 place-items-center rounded-full bg-primary text-primary-foreground"><Check className="size-3" /></span> : null}
  </button>
}
