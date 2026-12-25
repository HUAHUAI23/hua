/** 权益服务中的商品、订单、应用内扫码复核、账务流水与询价内存 fake（CLD-CLIENT §3.2、§3.3）。 */

import { AccountError, CloudHttpError } from '@hua/account'
import {
  CloudPriceEstimateRequestSchema,
  CloudPriceEstimateSchema,
  MembershipViewSchema,
  OrderIdSchema,
  OrderIntentSchema,
  OrderQuerySchema,
  PlanQuerySchema,
  PlanViewSchema,
  PriceSpecSchema,
  TransactionViewSchema,
  UsageQuerySchema,
  type CloudPriceEstimate,
  type CloudPriceEstimateItem,
  type CloudPriceEstimateRequest,
  type KnownOrderStatus,
  type MembershipAddonView,
  type MembershipAndPlans,
  type MembershipView,
  type OrderCheckout,
  type OrderGrantStatus,
  type OrderIntent,
  type OrderMethodId,
  type OrderPage,
  type OrderPaymentStatus,
  type OrderProduct,
  type OrderQrCode,
  type OrderQuery,
  type OrderStatus,
  type OrderView,
  type PaymentMethodId,
  type PlanQuery,
  type PlanQuotasView,
  type PlanView,
  type PriceSpec,
  type PricingMetric,
  type TransactionPage,
  type TransactionType,
  type TransactionView,
  type UsageMeasurement,
  type UsageQuery,
} from '@hua/contracts'
import { newOrderId, uuidv7, type OrderId } from '@hua/ids'

export type {
  CloudPriceEstimate,
  CloudPriceEstimateItem,
  CloudPriceEstimateRequest,
  KnownOrderStatus,
  MembershipAddonView,
  MembershipAndPlans,
  MembershipView,
  OrderCheckout,
  OrderGrantStatus,
  OrderId,
  OrderIntent,
  OrderMethodId,
  OrderPage,
  OrderPaymentStatus,
  OrderProduct,
  OrderQrCode,
  OrderQuery,
  OrderStatus,
  OrderView,
  PaymentMethodId,
  PlanQuery,
  PlanQuotasView,
  PlanView,
  PriceSpec,
  PricingMetric,
  TransactionPage,
  TransactionType,
  TransactionView,
  UsageMeasurement,
  UsageQuery,
}

const DEFAULT_ORDER_TTL_MS = 15 * 60_000
const DEFAULT_QUOTE_TTL_MS = 60_000
const DEFAULT_PAGE_LIMIT = 20

interface StoredOrder {
  orderId: OrderId
  productId: string
  productVersion: string
  product: OrderProduct
  methodId: PaymentMethodId
  amountMinor: string
  currency: 'CNY'
  status: OrderStatus
  paymentStatus: OrderPaymentStatus
  grantStatus: OrderGrantStatus
  expiresAt: number
  qrContent: string | null
  qrExpiresAt: number | null
}

interface IdempotentRecord {
  readonly fingerprint: string
  readonly orderId: OrderId
}

/** 构造默认测试商品目录（含支持双渠道的会员、容量包与额度包）。 */
export const DEFAULT_FAKE_PLANS: readonly PlanView[] = Object.freeze([
  PlanViewSchema.parse({
    kind: 'membership',
    productId: 'pro-monthly',
    version: '1',
    priceMinor: '3900',
    currency: 'CNY',
    methodIds: ['alipay', 'wechat'],
    periodMonths: 1,
    tier: 'pro',
    features: ['local-preview', 'advanced-chains'],
    quotas: {
      monthlyCredits: '100000',
      concurrency: 4,
      spaceQuotaBytes: '107374182400',
    },
  }),
  PlanViewSchema.parse({
    kind: 'space_addon',
    productId: 'space-200g-monthly',
    version: '1',
    priceMinor: '1500',
    currency: 'CNY',
    methodIds: ['alipay', 'wechat'],
    periodMonths: 1,
    spaceQuotaBytes: '214748364800',
  }),
  PlanViewSchema.parse({
    kind: 'credit_top_up',
    productId: 'credits-50k',
    version: '1',
    priceMinor: '1000',
    currency: 'CNY',
    methodIds: ['alipay', 'wechat'],
    credits: '50000',
  }),
])

/** 执行同步计算并返回 Promise；计算抛出的错误变为 rejection，与真实服务一致。 */
function settle<T>(compute: () => T): Promise<T> {
  return new Promise(resolve => { resolve(compute()) })
}

function orderProductFromPlan(plan: PlanView): OrderProduct {
  switch (plan.kind) {
    case 'membership':
      return { kind: 'membership', tier: plan.tier, periodMonths: plan.periodMonths }
    case 'space_addon':
      return { kind: 'space_addon', spaceQuotaBytes: plan.spaceQuotaBytes, periodMonths: plan.periodMonths }
    case 'credit_top_up':
      return { kind: 'credit_top_up', credits: plan.credits }
  }
}

function toOrderView(stored: StoredOrder, now: number): OrderView {
  const expiredUnpaid = stored.status === 'pending' && stored.paymentStatus === 'unpaid' && now >= stored.expiresAt
  const status = expiredUnpaid ? 'closed' : stored.status
  const paymentStatus = expiredUnpaid ? 'closed' : stored.paymentStatus
  const hasActiveQr = status === 'pending' && paymentStatus === 'unpaid'
    && stored.qrContent !== null && stored.qrExpiresAt !== null && stored.qrExpiresAt > now
  return Object.freeze({
    orderId: stored.orderId,
    productId: stored.productId,
    productVersion: stored.productVersion,
    product: stored.product,
    methodId: stored.methodId,
    amountMinor: stored.amountMinor,
    currency: stored.currency,
    status,
    paymentStatus,
    grantStatus: stored.grantStatus,
    expiresAt: stored.expiresAt,
    checkoutAvailable: hasActiveQr,
    checkoutExpiresAt: hasActiveQr ? stored.qrExpiresAt : null,
  })
}

function paginate<T>(items: readonly T[], cursor: string | undefined, limit: number | undefined): {
  readonly items: T[]
  readonly nextCursor: string | null
} {
  const pageSize = limit ?? DEFAULT_PAGE_LIMIT
  let offset = 0
  if (cursor !== undefined) {
    if (!/^[0-9]+$/.test(cursor)) throw new CloudHttpError('HUA_INVALID_REQUEST', 400)
    offset = Number.parseInt(cursor, 10)
  }
  const slice = items.slice(offset, offset + pageSize)
  const nextOffset = offset + slice.length
  return {
    items: slice,
    nextCursor: nextOffset < items.length ? String(nextOffset) : null,
  }
}

/** fake 中一种规格的单价。 */
export interface FakeSpecPrice {
  readonly spec: PriceSpec
  readonly unitPrice: bigint
}

/** fake 的询价规则。配置 `specPrices` 后只按规格取价，未定价的规格被拒绝。 */
export interface FakePriceRule {
  readonly priceVersion: string
  readonly unitPrice: bigint
  readonly specPrices?: readonly FakeSpecPrice[]
}

/** 内存态交易与账务模拟引擎，按当前账号隔离订单、幂等键与流水。 */
export class FakeCommerceStore {
  private plans: readonly PlanView[]
  private membership: MembershipView | null = null
  private readonly ordersById = new Map<OrderId, StoredOrder>()
  private readonly orderSequence: OrderId[] = []
  private readonly idempotency = new Map<string, IdempotentRecord>()
  private transactionsList: TransactionView[] = []
  private readonly watchers = new Set<() => void>()
  private priceVersion = '1'
  private unitPricePerUnit = 10n
  private specPrices: readonly FakeSpecPrice[] = []

  constructor(
    private readonly now: () => number,
    private readonly isOnline: () => boolean,
    private readonly isSignedIn: () => boolean,
    private readonly onOrderGranted?: (plan: PlanView, order: OrderView, transaction: TransactionView) => void,
    initialPlans: readonly PlanView[] = DEFAULT_FAKE_PLANS,
  ) {
    this.plans = Object.freeze(initialPlans.map(plan => PlanViewSchema.parse(plan)))
  }

  /** 替换公开可售商品目录。 */
  setPlans(plans: readonly PlanView[]): void {
    this.plans = Object.freeze(plans.map(plan => PlanViewSchema.parse(plan)))
  }

  /** 设置当前登录账号的会员周期与加购信息。 */
  setMembership(membership: MembershipView | null): void {
    this.membership = membership === null ? null : MembershipViewSchema.parse(membership)
  }

  /** 预置当前账号的账务流水（自动按时间倒序排列）。 */
  seedTransactions(entries: readonly TransactionView[]): void {
    this.transactionsList = entries
      .map(entry => TransactionViewSchema.parse(entry))
      .sort((left, right) => right.occurredAt - left.occurredAt)
  }

  /** 配置假询价规则的版本号、每单位额度单价与各规格单价。 */
  setPriceRule(options: FakePriceRule): void {
    const specPrices = options.specPrices ?? []
    if (!/^[1-9][0-9]*$/.test(options.priceVersion)
      || [options, ...specPrices].some(price => price.unitPrice < 0n)) {
      throw new RangeError('Invalid fake price rule')
    }
    this.priceVersion = options.priceVersion
    this.unitPricePerUnit = options.unitPrice
    this.specPrices = specPrices.map(({ spec, unitPrice }) => ({ spec: PriceSpecSchema.parse(spec), unitPrice }))
  }

  /** 退出或换号时清空私有会员、订单、幂等键和流水，保留公开商品目录。 */
  clearAccountState(): void {
    this.membership = null
    this.ordersById.clear()
    this.orderSequence.length = 0
    this.idempotency.clear()
    this.transactionsList = []
    this.publishOrders()
  }

  /** 使指定订单的当前收款二维码立即过期，模拟重新取码前的超时。 */
  expireOrderQr(orderId: OrderId): void {
    const stored = this.ordersById.get(orderId)
    if (!stored) throw new CloudHttpError('HUA_NOT_FOUND', 404)
    stored.qrExpiresAt = this.now() - 1
  }

  /** 模拟渠道确认关单，把取消中的订单变为已取消。 */
  confirmCancel(orderId: OrderId): OrderView {
    const stored = this.ordersById.get(orderId)
    if (stored?.status !== 'cancel_requested') throw new CloudHttpError('HUA_ORDER_NOT_FOUND', 404)
    stored.status = 'cancelled'
    stored.paymentStatus = 'closed'
    this.publishOrders()
    return toOrderView(stored, this.now())
  }

  /** 先返回本会话的订单，之后每次变化返回最新全部。 */
  async *watchOrders(signal: AbortSignal): AsyncIterable<readonly OrderView[]> {
    let next = Promise.withResolvers<void>()
    const wake = (): void => { next.resolve() }
    this.watchers.add(wake)
    signal.addEventListener('abort', wake, { once: true })
    try {
      while (!signal.aborted) {
        yield this.orderSequence.flatMap(id => {
          const stored = this.ordersById.get(id)
          return stored ? [toOrderView(stored, this.now())] : []
        })
        await next.promise
        next = Promise.withResolvers<void>()
      }
    } finally {
      signal.removeEventListener('abort', wake)
      this.watchers.delete(wake)
    }
  }

  private publishOrders(): void {
    for (const wake of this.watchers) wake()
  }

  /** 模拟服务端确认收款并发放权益或额度，生成一条 `grant` 流水。 */
  grantOrder(orderId: OrderId, balanceAfter = '100000'): OrderView {
    const stored = this.ordersById.get(orderId)
    if (!stored) throw new CloudHttpError('HUA_NOT_FOUND', 404)
    const plan = this.plans.find(item => item.productId === stored.productId)
    if (!plan) throw new CloudHttpError('HUA_NOT_FOUND', 404)
    stored.status = 'paid'
    stored.paymentStatus = 'paid'
    stored.grantStatus = 'granted'
    stored.qrContent = null
    stored.qrExpiresAt = null
    const now = this.now()
    const creditsGranted = plan.kind === 'credit_top_up'
      ? plan.credits
      : plan.kind === 'membership'
        ? plan.quotas.monthlyCredits
        : '0'
    const tx: TransactionView = TransactionViewSchema.parse({
      transactionId: uuidv7(Math.max(0, now)),
      occurredAt: now,
      type: 'grant',
      refId: stored.orderId,
      usage: [],
      delta: creditsGranted,
      balanceAfter,
    })
    this.transactionsList = [tx, ...this.transactionsList].sort((left, right) => right.occurredAt - left.occurredAt)
    if (plan.kind === 'membership') {
      const periodMs = plan.periodMonths * 30 * 86_400_000
      this.membership = {
        tier: plan.tier,
        startsAt: now,
        endsAt: now + periodMs,
        nextGrantAt: now + 30 * 86_400_000,
        addons: this.membership?.addons ?? [],
      }
    }
    this.publishOrders()
    const view = toOrderView(stored, now)
    this.onOrderGranted?.(plan, view, tx)
    return view
  }

  private assertOnline(requireAuth: boolean): void {
    if (requireAuth && !this.isSignedIn()) {
      throw new AccountError('HUA_ACCOUNT_NOT_SIGNED_IN', 'Sign in to access account commerce')
    }
    if (!this.isOnline()) {
      throw new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'Cloud commerce is unavailable while offline')
    }
  }

  offers(signal: AbortSignal, query?: PlanQuery): Promise<MembershipAndPlans> {
    return settle(() => {
      signal.throwIfAborted()
      this.assertOnline(false)
      const parsed = query === undefined ? {} : PlanQuerySchema.parse(query)
      const page = paginate(this.plans, parsed.cursor, parsed.limit)
      const signedIn = this.isSignedIn()
      const currentTier = signedIn ? (this.membership?.tier ?? 'free') : null
      const renewableProductIds = signedIn && currentTier !== null
        ? page.items
            .filter((item): item is Extract<PlanView, { kind: 'membership' }> => item.kind === 'membership' && item.tier === currentTier)
            .map(item => item.productId)
        : []
      return {
        membership: signedIn ? this.membership : null,
        items: page.items,
        nextCursor: page.nextCursor,
        currentTier,
        renewableProductIds,
      }
    })
  }

  order(input: OrderIntent, signal: AbortSignal): Promise<OrderView> {
    return settle(() => {
      signal.throwIfAborted()
      this.assertOnline(true)
      const parsed = OrderIntentSchema.parse(input)
      const now = this.now()
      const key = `${parsed.kind}:${parsed.idempotencyKey}`
      const fingerprint = JSON.stringify(parsed)
      const existingOp = this.idempotency.get(parsed.idempotencyKey)
      if (existingOp) {
        if (existingOp.fingerprint !== `${key}:${fingerprint}`) {
          throw new CloudHttpError('HUA_ORDER_KEY_CONFLICT', 409)
        }
        const prior = this.ordersById.get(existingOp.orderId)
        if (!prior) throw new CloudHttpError('HUA_NOT_FOUND', 404)
        return toOrderView(prior, now)
      }

      if (parsed.kind === 'cancel') {
        const target = this.ordersById.get(parsed.orderId)
        if (!target) throw new CloudHttpError('HUA_ORDER_NOT_FOUND', 404)
        // 只登记取消，渠道确认前付款仍然有效；已付款或已关闭的订单原样返回。
        if (target.status === 'pending') target.status = 'cancel_requested'
        this.idempotency.set(parsed.idempotencyKey, { fingerprint: `${key}:${fingerprint}`, orderId: target.orderId })
        this.publishOrders()
        return toOrderView(target, now)
      }

      const plan = this.plans.find(item => item.productId === parsed.productId)
      if (!plan) throw new CloudHttpError('HUA_NOT_FOUND', 404)
      if (plan.version !== parsed.productVersion || plan.priceMinor !== parsed.expectedAmountMinor) {
        throw new CloudHttpError('HUA_PRICING_CHANGED', 409)
      }
      if (!plan.methodIds.includes(parsed.methodId)) {
        throw new CloudHttpError('HUA_INVALID_REQUEST', 400)
      }
      if (plan.kind === 'membership') {
        const hasPendingSame = [...this.ordersById.values()].some(row =>
          row.productId === parsed.productId && ['pending', 'cancel_requested'].includes(row.status) && row.expiresAt > now)
        if (hasPendingSame) throw new CloudHttpError('HUA_ORDER_PENDING', 409)
      }

      const orderId = OrderIdSchema.parse(newOrderId())
      const expiresAt = now + DEFAULT_ORDER_TTL_MS
      const qrContent = parsed.methodId === 'wechat'
        ? `weixin://wxpay/bizpayurl?pr=fake-${orderId}`
        : `https://alipay.example.test/qr/${orderId}`
      const stored: StoredOrder = {
        orderId,
        productId: plan.productId,
        productVersion: plan.version,
        product: orderProductFromPlan(plan),
        methodId: parsed.methodId,
        amountMinor: plan.priceMinor,
        currency: plan.currency,
        status: 'pending',
        paymentStatus: 'unpaid',
        grantStatus: 'pending',
        expiresAt,
        qrContent,
        qrExpiresAt: expiresAt,
      }
      this.ordersById.set(orderId, stored)
      this.orderSequence.unshift(orderId)
      this.idempotency.set(parsed.idempotencyKey, { fingerprint: `${key}:${fingerprint}`, orderId })
      this.publishOrders()
      return toOrderView(stored, now)
    })
  }

  orders(query: OrderQuery, signal: AbortSignal): Promise<OrderPage> {
    return settle(() => {
      signal.throwIfAborted()
      this.assertOnline(true)
      const parsed = OrderQuerySchema.parse(query)
      const now = this.now()
      if (parsed.orderId !== undefined) {
        const single = this.ordersById.get(parsed.orderId)
        if (!single) return { items: [], nextCursor: null }
        const view = toOrderView(single, now)
        const matches = parsed.status === undefined || view.status === parsed.status
        return { items: matches ? [view] : [], nextCursor: null }
      }
      const views = this.orderSequence
        .map(id => this.ordersById.get(id))
        .filter((row): row is StoredOrder => row !== undefined)
        .map(row => toOrderView(row, now))
        .filter(view => parsed.status === undefined || view.status === parsed.status)
      const page = paginate(views, parsed.cursor, parsed.limit)
      return { items: page.items, nextCursor: page.nextCursor }
    })
  }

  checkout(id: OrderId, signal: AbortSignal): Promise<OrderCheckout> {
    return settle(() => {
      signal.throwIfAborted()
      this.assertOnline(true)
      const orderId = OrderIdSchema.parse(id)
      const stored = this.ordersById.get(orderId)
      if (!stored) throw new CloudHttpError('HUA_ORDER_NOT_FOUND', 404)
      const now = this.now()
      const view = toOrderView(stored, now)
      const qr: OrderQrCode | null = view.status === 'pending' && view.paymentStatus === 'unpaid'
        && stored.qrContent !== null && stored.qrExpiresAt !== null && stored.qrExpiresAt > now
        ? Object.freeze({ kind: 'qr', content: stored.qrContent, expiresAt: stored.qrExpiresAt })
        : null
      return Object.freeze({ order: view, qr })
    })
  }

  transactions(query: UsageQuery, signal: AbortSignal): Promise<TransactionPage> {
    return settle(() => {
      signal.throwIfAborted()
      this.assertOnline(true)
      const parsed = UsageQuerySchema.parse(query)
      const filtered = this.transactionsList.filter(tx => {
        if (parsed.from !== undefined && tx.occurredAt < parsed.from) return false
        if (parsed.to !== undefined && tx.occurredAt >= parsed.to) return false
        if (parsed.model !== undefined && tx.model !== parsed.model) return false
        if (parsed.type !== undefined && tx.type !== parsed.type) return false
        return true
      })
      const page = paginate(filtered, parsed.cursor, parsed.limit)
      return { items: page.items, nextCursor: page.nextCursor }
    })
  }

  estimate(input: CloudPriceEstimateRequest, signal: AbortSignal): Promise<CloudPriceEstimate> {
    return settle(() => {
      signal.throwIfAborted()
      this.assertOnline(true)
      const parsed = CloudPriceEstimateRequestSchema.parse(input)
      const priced = this.specPrices.find(({ spec }) =>
        Object.entries(spec).every(([param, value]) => parsed.spec?.[param] === value))
      if (this.specPrices.length > 0 && !priced) throw new CloudHttpError('HUA_PRICING_MISSING', 422)
      const unitPrice = priced?.unitPrice ?? this.unitPricePerUnit
      let total = 0n
      const items: CloudPriceEstimateItem[] = parsed.usage.map(entry => {
        const amount = BigInt(entry.quantity) * unitPrice
        total += amount
        return { metric: entry.metric, quantity: entry.quantity, amount: amount.toString() }
      })
      return Object.freeze(CloudPriceEstimateSchema.parse({
        items,
        total: total.toString(),
        priceVersion: this.priceVersion,
        expiresAt: this.now() + DEFAULT_QUOTE_TTL_MS,
        ...(priced && { spec: priced.spec }),
      }))
    })
  }
}
