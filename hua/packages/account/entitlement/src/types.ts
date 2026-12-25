import type { OrderView } from '@hua/contracts/cloud'

export type {
  MembershipAddonView, MembershipAndPlans, MembershipView, OrderIntent, OrderMethodId, OrderPage, OrderProduct, OrderQuery, OrderView,
  PaymentMethodId, PlanView, PricingMetric, TransactionPage, TransactionView, TransactionViewType, UsageQuery,
} from '@hua/contracts/cloud'

/** 取收款二维码的请求。 */
export interface OrderCheckoutRequest { readonly orderId: OrderView['orderId'] }

/** 界面可见的收款复核结果。二维码只有图形，不含支付链接原文。 */
export interface OrderCheckoutView {
  readonly order: OrderView
  readonly qr: { readonly size: number; readonly path: string; readonly expiresAt: number } | null
}

/** 仅含脱敏金额字符串与同步时间戳的余额快照。 */
export interface EntitlementBalance {
  readonly total: string
  readonly held: string
  readonly available: string
  readonly usedThisMonth: string
  readonly asOf: number
}

/** 云端账务变化事件载荷，仅含安全标识与状态。 */
export interface CloudBillingChangedEvent {
  readonly operation: string
  readonly reference: string
  readonly status: string
}

/** 目录验签、联网拉取与本机缓存失败的稳定错误码。 */
export type CatalogErrorCode =
  | 'HUA_CATALOG_INVALID'
  | 'HUA_CATALOG_UNAVAILABLE'
  | 'HUA_CATALOG_CACHE_UNAVAILABLE'

/** 可供界面展示的目录同步故障状态，不含目录原文、公钥或请求地址。 */
export interface CatalogStatus {
  readonly error: CatalogErrorCode
  /** 是否已持有通过校验的本地缓存条目；为 false 时界面继续使用内置内容。 */
  readonly hasCachedContent: boolean
}

/** 可供界面展示的只读快照。时间为 Unix 毫秒，额度和字节数为十进制整数字符串。 */
export interface EntitlementView {
  readonly state: 'empty' | 'valid' | 'grace' | 'expired' | 'invalid'
  readonly refreshing: boolean
  readonly offline: boolean
  readonly plan: string | null
  readonly features: readonly string[]
  readonly quotas: {
    readonly monthlyCredits: string
    readonly concurrency: number
    readonly spaceQuotaBytes: string
  } | null
  readonly expiresAt: number | null
  readonly graceUntil: number | null
  readonly balance: EntitlementBalance | null
  readonly balanceStale: boolean
  readonly error: string | null
  /** 当前目录同步或验签故障；省略表示正常或未启用。 */
  readonly catalogStatus?: CatalogStatus
}

/** 未绑定或尚无可信缓存。 */
export const emptyEntitlements: EntitlementView = Object.freeze({
  state: 'empty', refreshing: false, offline: false, plan: null, features: Object.freeze([]),
  quotas: null, expiresAt: null, graceUntil: null, balance: null, balanceStale: true, error: null,
})

/** 订单当前对用户意味着什么。`unknown` 是本版本不认识的状态组合。 */
export type OrderPhase = 'awaiting' | 'confirming' | 'granted' | 'failed' | 'cancelled' | 'closed' | 'unknown'

/**
 * 归纳订单、支付与发放三个状态。
 * @param order - 脱敏订单视图。
 * @returns `confirming` 表示等待渠道确认取消或等待发放，`failed` 表示已付款但发放失败。
 */
export function orderPhase(order: Pick<OrderView, 'status' | 'paymentStatus' | 'grantStatus'>): OrderPhase {
  if (order.grantStatus !== 'pending') return order.grantStatus
  switch (order.status) {
    case 'cancelled': case 'closed': return order.status
    case 'cancel_requested': case 'paid': return 'confirming'
    case 'pending':
      if (order.paymentStatus === 'unpaid') return 'awaiting'
      return order.paymentStatus === 'paid' ? 'confirming' : 'unknown'
    case 'unknown': return 'unknown'
  }
}

/**
 * 订单是否已有最终结果。
 * @param order - 脱敏订单视图。
 * @returns 为 true 时不再查单。
 */
export function isOrderSettled(order: Pick<OrderView, 'status' | 'paymentStatus' | 'grantStatus'>): boolean {
  return ['granted', 'failed', 'cancelled', 'closed'].includes(orderPhase(order))
}

/**
 * 判断同一订单的迟到响应是否会撤销确认进度或最终结果。
 * @param current - 已接收的订单。
 * @param incoming - 新收到的订单。
 * @returns 为 true 时保留原订单，不再展示待付码。
 */
export function isOrderRegression(current: OrderView, incoming: OrderView): boolean {
  if (isOrderSettled(current)) return !isOrderSettled(incoming)
  return orderPhase(current) === 'confirming' && orderPhase(incoming) === 'awaiting'
}
