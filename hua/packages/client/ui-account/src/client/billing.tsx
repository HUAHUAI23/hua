/** 会员与加购、订单、流水三个入口，同一时间展开一个。 */
import { useCallback, useEffect, useRef, useState, useSyncExternalStore, type ReactNode, type SyntheticEvent } from 'react'
import {
  orderPhase,
  type MembershipAndPlans, type OrderQuery, type OrderView, type PlanView, type TransactionPage, type TransactionView, type UsageQuery,
} from '@hua/entitlement/types'
import type { AccountFormat } from './format.ts'
import { errorText, methodName, metricName, phaseName, transactionTypeName, type AccountTranslate } from './labels.ts'
import type { AccountLocaleKey } from './locales.ts'
import type { OrderDesk } from './orders.ts'
import { usePages, type Pages } from './pages.ts'
import { OrderPayment, phaseDetail, Purchase } from './payment.tsx'
import { describePlan, orderProductName, PlanList } from './plans.tsx'
import styles from './account.module.css'

const PAGE_SIZE = 20
const DAY = 86_400_000

type Panel = 'plans' | 'orders' | 'transactions'
const PANELS: readonly { readonly id: Panel; readonly show: AccountLocaleKey; readonly hide: AccountLocaleKey }[] = [
  { id: 'plans', show: 'showPlans', hide: 'hidePlans' },
  { id: 'orders', show: 'showOrders', hide: 'hideOrders' },
  { id: 'transactions', show: 'showTransactions', hide: 'hideTransactions' },
]

interface BillingProps {
  readonly signedIn: boolean
  readonly offline: boolean
  /** 当前价格；尚未读到为 null，`data` 为 null 表示读取失败。 */
  readonly offers: { readonly data: MembershipAndPlans | null } | null
  readonly onReloadOffers: () => void
  readonly onSignIn: () => void
  readonly desk: OrderDesk
  readonly transactions: (query: UsageQuery) => Promise<TransactionPage>
  readonly format: AccountFormat
  readonly t: AccountTranslate
}

/**
 * 账单区。未登录只有价格，购买时引导登录。
 * @param props - 价格、订单状态与查询入口。换号时由调用方更换 `key`。
 */
export function Billing(props: BillingProps) {
  const { signedIn, offline, offers, desk, format, t } = props
  const [open, setOpen] = useState<Panel | null>(null)
  const [plan, setPlan] = useState<PlanView | null>(null)
  const [paying, setPaying] = useState<OrderView['orderId'] | null>(null)
  const card = useRef<HTMLDivElement>(null)
  useEffect(() => {
    // 账单区在页面底部，滚到顶部才能完整看到付款码。
    if (open !== null) card.current?.scrollIntoView({ block: 'start' })
  }, [open, plan, paying])
  const nameOf = useCallback(({ product, productId, productVersion }: OrderView): string => {
    if (product !== undefined) return orderProductName(product, format, t)
    const known = offers?.data?.items.find(item => item.productId === productId && item.version === productVersion)
    return known ? describePlan(known, format, t).name : t('unknownProduct')
  }, [offers, format, t])
  const close = useCallback((): void => { setPlan(null); setPaying(null) }, [])
  const showPayment = useCallback((order: OrderView): void => { setPlan(null); setPaying(order.orderId) }, [])

  let content: ReactNode = null
  if (open !== null && offline) content = <p className={styles.muted}>{t(open === 'plans' ? 'plansOffline' : 'billingOffline')}</p>
  else if (open !== null && open !== 'transactions' && paying !== null) {
    content = <OrderPayment orderId={paying} desk={desk} format={format} t={t} nameOf={nameOf} onClose={close} />
  } else if (open === 'plans') {
    content = plan === null ? <Plans {...props} onBuy={signedIn ? setPlan : props.onSignIn} />
      : <Purchase plan={plan} desk={desk} format={format} t={t} onBack={close} onOrdered={showPayment} />
  } else if (open === 'orders') content = <Orders desk={desk} format={format} t={t} nameOf={nameOf} onPay={setPaying} />
  else if (open === 'transactions') content = <Transactions load={props.transactions} format={format} t={t} />

  return <div ref={card} className={styles.card}>
    <div className={styles.actions}>
      {PANELS.filter(panel => signedIn || offline || panel.id === 'plans').map(panel => <button
        key={panel.id} type="button" className={styles.button} aria-expanded={open === panel.id} aria-controls="hua-account-billing"
        onClick={() => { close(); setOpen(open === panel.id ? null : panel.id) }}>
        {t(open === panel.id ? panel.hide : panel.show)}
      </button>)}
    </div>
    <div id="hua-account-billing" hidden={open === null}>{content}</div>
  </div>
}

function Plans({ signedIn, offers, onReloadOffers, format, t, onBuy }: BillingProps & { readonly onBuy: (plan: PlanView) => void }) {
  if (offers === null) return <p role="status">{t('plansLoading')}</p>
  if (offers.data === null) return <Retry message={t('plansFailed')} t={t} onRetry={onReloadOffers} />
  return <>
    <PlanList plans={offers.data.items} renewable={offers.data.renewableProductIds} format={format} t={t} onBuy={onBuy} />
    <p className={styles.muted}>{t(signedIn ? 'priceNote' : 'signInToBuy')}</p>
  </>
}

function Retry({ message, t, onRetry }: { readonly message: string; readonly t: AccountTranslate; readonly onRetry: () => void }) {
  return <div className={styles.identity}>
    <p className={styles.alert} role="alert">{message}</p>
    <button type="button" className={styles.button} onClick={onRetry}>{t('retry')}</button>
  </div>
}

function PageFooter({ pages, empty, t }: { readonly pages: Pages<object>; readonly empty: AccountLocaleKey; readonly t: AccountTranslate }) {
  if (pages.loading) return <p role="status" className={styles.muted}>{t('billingLoading')}</p>
  if (pages.error !== null) return <Retry message={errorText(pages.error, t)} t={t} onRetry={pages.more} />
  if (pages.items.length === 0) return <p className={styles.muted}>{t(empty)}</p>
  return pages.hasMore ? <button type="button" className={styles.button} onClick={pages.more}>{t('loadMore')}</button> : null
}

const ORDER_FILTERS = [
  ['pending', 'orderAwaiting'], ['cancel_requested', 'filterCancelling'], ['paid', 'filterPaid'],
  ['cancelled', 'orderCancelled'], ['closed', 'orderClosed'],
] as const satisfies readonly (readonly [NonNullable<OrderQuery['status']>, AccountLocaleKey])[]

interface OrdersProps {
  readonly desk: OrderDesk
  readonly format: AccountFormat
  readonly t: AccountTranslate
  readonly nameOf: (order: OrderView) => string
  readonly onPay: (id: OrderView['orderId']) => void
}

function Orders({ desk, format, t, nameOf, onPay }: OrdersProps) {
  const [status, setStatus] = useState<OrderQuery['status']>()
  const load = useCallback((cursor: string | undefined) => desk.list({
    limit: PAGE_SIZE, ...(status === undefined ? {} : { status }), ...(cursor === undefined ? {} : { cursor }),
  }), [desk, status])
  const pages = usePages(load)
  const latest = useSyncExternalStore(desk.subscribe, desk.getSnapshot, desk.getSnapshot)
  const [cancelling, setCancelling] = useState<OrderView['orderId'] | null>(null)
  const [error, setError] = useState<unknown>(null)
  const cancel = async (id: OrderView['orderId']): Promise<void> => {
    setCancelling(id)
    setError(null)
    try { await desk.cancel(id) } catch (failure) { setError(failure) } finally { setCancelling(null) }
  }
  return <>
    <div className={styles.filters}>
      <select className={styles.input} aria-label={t('filterStatus')} value={status ?? ''} onChange={event => {
        setStatus(ORDER_FILTERS.find(([value]) => value === event.target.value)?.[0])
      }}>
        <option value="">{t('allStatuses')}</option>
        {ORDER_FILTERS.map(([value, label]) => <option key={value} value={value}>{t(label)}</option>)}
      </select>
      <button type="button" className={styles.button} disabled={pages.loading} onClick={pages.reload}>{t('refreshList')}</button>
    </div>
    {error === null ? null : <p className={styles.alert} role="alert">{errorText(error, t)}</p>}
    <ul className={styles.plans} aria-label={t('orders')}>
      {pages.items.map(item => {
        const order = latest.get(item.orderId) ?? item
        const phase = orderPhase(order)
        const name = nameOf(order)
        const detail = phaseDetail(order, t)
        const payable = phase === 'awaiting' && order.methodId !== 'unknown' && order.expiresAt > Date.now()
        return <li key={order.orderId} className={styles.plan}>
          <span className={styles.planText}>
            <span><strong>{name}</strong> <span className={styles.state} data-phase={phase}>{phaseName(phase, t)}</span></span>
            <span className={styles.muted}>{format.dateTime(createdAt(order.orderId))} · {methodName(order.methodId, t)}</span>
            {detail === '' ? null : <span className={styles.muted}>{detail}</span>}
            {phase === 'awaiting' && order.methodId === 'unknown' ? <span className={styles.muted}>{t('unknownMethodDetail')}</span> : null}
            <span className={styles.muted}>{t('orderNumber', { id: order.orderId })}</span>
          </span>
          <span className={styles.orderSide}>
            <span className={styles.price}>{format.price(order.amountMinor)}</span>
            {payable ? <button type="button" className={styles.primaryButton} aria-label={t('payOrder', { plan: name })}
              onClick={() => { onPay(order.orderId) }}>{t('continuePayment')}</button> : null}
            {phase === 'awaiting' ? <button type="button" className={styles.button} disabled={cancelling !== null}
              onClick={() => { void cancel(order.orderId) }}>
              {t(cancelling === order.orderId ? 'cancellingOrder' : 'cancelOrder')}</button> : null}
          </span>
        </li>
      })}
    </ul>
    <PageFooter pages={pages} empty="noOrders" t={t} />
  </>
}

/** 订单号是 UUIDv7，前 48 位为下单时的 Unix 毫秒。 */
function createdAt(orderId: string): number {
  return Number.parseInt(orderId.slice(0, 13).replace('-', ''), 16)
}

const RANGES = [['7', 'last7Days'], ['30', 'last30Days'], ['90', 'last90Days']] as const

function Transactions({ load: read, format, t }: {
  readonly load: (query: UsageQuery) => Promise<TransactionPage>
  readonly format: AccountFormat
  readonly t: AccountTranslate
}) {
  const [query, setQuery] = useState<UsageQuery>({})
  const [model, setModel] = useState('')
  const load = useCallback((cursor: string | undefined) => read({
    ...query, limit: PAGE_SIZE, ...(cursor === undefined ? {} : { cursor }),
  }), [read, query])
  const pages = usePages(load)
  const change = (next: { [Key in 'from' | 'model' | 'type']?: UsageQuery[Key] }): void => {
    const merged = { ...query, ...next }
    setQuery({
      ...(merged.from === undefined ? {} : { from: merged.from }),
      ...(merged.model === undefined ? {} : { model: merged.model }),
      ...(merged.type === undefined ? {} : { type: merged.type }),
    })
  }
  const applyModel = (event: SyntheticEvent): void => {
    event.preventDefault()
    change({ model: model.trim() === '' ? undefined : model.trim() })
  }
  return <>
    <p className={styles.muted}>{t('transactionsNote')}</p>
    <form className={styles.filters} onSubmit={applyModel}>
      <select className={styles.input} aria-label={t('filterTime')} defaultValue="" onChange={event => {
        const days = Number(event.target.value)
        change({ from: days === 0 ? undefined : Date.now() - days * DAY })
      }}>
        <option value="">{t('allTime')}</option>
        {RANGES.map(([days, label]) => <option key={days} value={days}>{t(label)}</option>)}
      </select>
      <select className={styles.input} aria-label={t('filterType')} value={query.type ?? ''} onChange={event => {
        const { value } = event.target
        change({ type: value === 'grant' || value === 'settle' ? value : undefined })
      }}>
        <option value="">{t('allTypes')}</option>
        <option value="grant">{t('typeGrant')}</option>
        <option value="settle">{t('typeSettle')}</option>
      </select>
      <input className={styles.input} type="search" aria-label={t('filterModel')} placeholder={t('filterModel')} maxLength={200}
        value={model} onChange={event => { setModel(event.target.value) }} />
      <button type="submit" className={styles.button}>{t('applyFilter')}</button>
    </form>
    <ul className={styles.plans} aria-label={t('transactions')}>
      {pages.items.map(item => <Transaction key={item.transactionId} item={item} format={format} t={t} />)}
    </ul>
    <PageFooter pages={pages} empty="noTransactions" t={t} />
  </>
}

function Transaction({ item, format, t }: {
  readonly item: TransactionView
  readonly format: AccountFormat
  readonly t: AccountTranslate
}) {
  const usage = item.usage.map(entry => `${metricName(entry.metric, t)} ${format.credits(entry.quantity)}`).join(' · ')
  return <li className={styles.plan}>
    <span className={styles.planText}>
      <span><strong>{transactionTypeName(item.type, t)}</strong>
        {item.model === undefined ? null : <> <span>{item.model}</span></>}</span>
      <span className={styles.muted}>{format.dateTime(item.occurredAt)}{usage === '' ? '' : ` · ${usage}`}</span>
      <span className={styles.muted}>{t('reference', { id: item.refId })}</span>
    </span>
    <span className={styles.orderSide}>
      <span className={styles.price}>{format.signedCredits(item.delta)}</span>
      <span className={styles.muted}>{t('balanceAfter', { credits: format.credits(item.balanceAfter) })}</span>
    </span>
  </li>
}
