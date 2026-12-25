/** 购买流程：确认商品与支付方式，应用内扫码，等待发放或取消结果。交互参照 mina `PaymentStage` 与 `credit-top-up-dialog`。 */
import { useCallback, useEffect, useState, useSyncExternalStore, type ReactNode } from 'react'
import { orderPhase, type OrderCheckoutView, type OrderView, type PaymentMethodId, type PlanView } from '@hua/entitlement/types'
import type { AccountFormat } from './format.ts'
import { errorText, methodName, phaseName, type AccountTranslate } from './labels.ts'
import type { OrderDesk } from './orders.ts'
import { describePlan } from './plans.tsx'
import styles from './account.module.css'

interface PaymentProps {
  readonly desk: OrderDesk
  readonly format: AccountFormat
  readonly t: AccountTranslate
}

interface PurchaseProps extends PaymentProps {
  readonly plan: PlanView
  readonly onOrdered: (order: OrderView) => void
  readonly onBack: () => void
}

/**
 * 确认商品、价格与支付方式。下单不扣款。
 * @param props - 用户选择的商品与下单入口。
 */
export function Purchase({ plan, desk, format, t, onOrdered, onBack }: PurchaseProps) {
  const [method, setMethod] = useState<PaymentMethodId | undefined>(plan.methodIds[0])
  const [pending, setPending] = useState(false)
  const [error, setError] = useState<unknown>(null)
  const text = describePlan(plan, format, t)
  const submit = async (methodId: PaymentMethodId): Promise<void> => {
    setPending(true)
    setError(null)
    try { onOrdered(await desk.buy(plan, methodId)) } catch (failure) { setError(failure) } finally { setPending(false) }
  }
  return <div className={styles.payment}>
    <Summary title={text.name} detail={text.detail} amount={format.price(plan.priceMinor)} />
    <fieldset className={styles.methods} disabled={pending}>
      <legend>{t('payWith')}</legend>
      {plan.methodIds.map(id => <label key={id} className={styles.method}>
        <input type="radio" name="hua-payment-method" value={id} checked={method === id} onChange={() => { setMethod(id) }} />
        {methodName(id, t)}
      </label>)}
    </fieldset>
    <p className={styles.muted}>{t('orderNote')}</p>
    {error === null ? null : <p className={styles.alert} role="alert">{errorText(error, t)}</p>}
    <div className={styles.actions}>
      <button type="button" className={styles.primaryButton} disabled={pending || method === undefined}
        onClick={() => { if (method !== undefined) void submit(method) }}>
        {t(pending ? 'ordering' : 'placeOrder')}
      </button>
      <button type="button" className={styles.button} disabled={pending} onClick={onBack}>{t('back')}</button>
    </div>
  </div>
}

function Summary({ title, detail, amount }: { title: string; detail?: string; amount: string }) {
  return <div className={styles.plan}>
    <span className={styles.planText}><strong>{title}</strong>
      {detail === undefined ? null : <span className={styles.muted}>{detail}</span>}</span>
    <span className={styles.price}>{amount}</span>
  </div>
}

interface OrderPaymentProps extends PaymentProps {
  readonly orderId: OrderView['orderId']
  readonly nameOf: (productId: string) => string
  readonly onClose: () => void
}

type Code = { readonly state: 'loading' } | { readonly state: 'failed'; readonly error: unknown }
  | { readonly state: 'read'; readonly qr: OrderCheckoutView['qr'] }

/**
 * 展示一笔订单的收款二维码与结果。离开后 Host 继续查单，可从订单列表再次打开。
 * @param props - 订单号、共用订单状态与商品名称查询。
 */
export function OrderPayment({ orderId, desk, format, t, nameOf, onClose }: OrderPaymentProps) {
  const order = useSyncExternalStore(desk.subscribe, desk.getSnapshot, desk.getSnapshot).get(orderId)
  const [code, setCode] = useState<Code>({ state: 'loading' })
  const [attempt, setAttempt] = useState(0)
  const [cancelling, setCancelling] = useState(false)
  const [cancelError, setCancelError] = useState<unknown>(null)
  useEffect(() => {
    let current = true
    setCode({ state: 'loading' })
    desk.checkout(orderId).then(
      ({ qr }) => { if (current) setCode({ state: 'read', qr }) },
      (error: unknown) => { if (current) setCode({ state: 'failed', error }) },
    )
    return () => { current = false }
  }, [desk, orderId, attempt])
  const expiresAt = code.state === 'read' ? code.qr?.expiresAt : undefined
  useEffect(() => {
    if (expiresAt === undefined) return
    const timer = setTimeout(() => { setCode({ state: 'read', qr: null }) }, Math.max(0, expiresAt - Date.now()))
    return () => { clearTimeout(timer) }
  }, [expiresAt])
  const reload = useCallback(() => { setAttempt(value => value + 1) }, [])
  const cancel = async (): Promise<void> => {
    setCancelling(true)
    setCancelError(null)
    try { await desk.cancel(orderId) } catch (error) { setCancelError(error) } finally { setCancelling(false) }
  }

  // 订单刚被换号清空时没有内容可显示。
  if (!order) return null
  const phase = orderPhase(order)
  const method = methodName(order.methodId, t)
  return <div className={styles.payment}>
    <Summary title={nameOf(order.productId)} detail={method} amount={format.price(order.amountMinor)} />
    {phase === 'awaiting' ? <PaymentCode code={code} label={t('qrLabel', { method })} t={t} onReload={reload} /> : null}
    <div role="status" className={styles.result}>
      <strong>{phaseName(phase, t)}</strong>
      <span className={styles.muted}>{phase !== 'awaiting' ? phaseDetail(order, t)
        : expiresAt === undefined ? null : `${t('scanHint', { method })} ${t('qrExpires', { time: format.dateTime(expiresAt) })}`}</span>
      <span className={styles.muted}>{t('orderNumber', { id: orderId })}</span>
    </div>
    {cancelError === null ? null : <p className={styles.alert} role="alert">{errorText(cancelError, t)}</p>}
    <div className={styles.actions}>
      {phase === 'awaiting' ? <button type="button" className={styles.button} disabled={cancelling} onClick={() => { void cancel() }}>
        {t(cancelling ? 'cancellingOrder' : 'cancelOrder')}
      </button> : null}
      <button type="button" className={phase === 'granted' ? styles.primaryButton : styles.button} onClick={onClose}>
        {t(phase === 'granted' ? 'done' : 'back')}
      </button>
    </div>
  </div>
}

/** 各状态占用同样大小，切换时页面不跳动。 */
function PaymentCode({ code, label, t, onReload }: {
  readonly code: Code
  readonly label: string
  readonly t: AccountTranslate
  readonly onReload: () => void
}) {
  let content: ReactNode
  if (code.state === 'loading') content = <span role="status" className={styles.muted}>{t('qrLoading')}</span>
  else if (code.state === 'read' && code.qr) {
    const { size, path } = code.qr
    // 部分扫码应用不识别反色二维码，深色主题下也固定为白底黑码。留白为规范要求的 4 个模块。
    content = <svg role="img" aria-label={label} viewBox={`-4 -4 ${String(size + 8)} ${String(size + 8)}`} shapeRendering="crispEdges">
      <rect x="-4" y="-4" width={size + 8} height={size + 8} fill="#fff" />
      <path d={path} fill="#000" />
    </svg>
  } else {
    content = <>
      <span role="alert" className={styles.muted}>{code.state === 'failed' ? errorText(code.error, t) : t('qrUnavailable')}</span>
      <button type="button" className={styles.button} onClick={onReload}>{t('qrReload')}</button>
    </>
  }
  return <div className={styles.qrFrame}>{content}</div>
}

/**
 * 说明订单当前结果和用户可以做什么。
 * @param order - 最新订单视图。
 * @param t - 账号页翻译函数。
 * @returns 一句说明；待支付时为空。
 */
export function phaseDetail(order: OrderView, t: AccountTranslate): string {
  const phase = orderPhase(order)
  switch (phase) {
    case 'awaiting': return ''
    case 'confirming': return t(order.status === 'cancel_requested' ? 'cancelConfirming' : 'grantConfirming')
    case 'granted': return t('grantedDetail')
    case 'failed': return t('failedDetail')
    case 'cancelled': case 'closed': return t('closedDetail')
    case 'unknown': return t('unknownDetail')
  }
}
