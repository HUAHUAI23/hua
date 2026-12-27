/** 真实的 Host 交易实现：商品、订单、应用内扫码复核与账务流水（CLD-CLIENT §3.2）。 */
import { AccountError, CloudHttpError, readCloudHttpError, type AccountBinding, type CloudAccess, type CloudOperation } from '@hua/account'
import {
  CloudPriceEstimateRequestSchema,
  OrderIdSchema,
  OrderIntentSchema,
  OrderQuerySchema,
  parseCloudPriceEstimateFromWire,
  parseMembershipAndPlansFromWire,
  parseMembershipFromWire,
  parseOrderCheckoutFromWire,
  parseOrderPageFromWire,
  parseOrderViewFromWire,
  parseProcessingOrderFromWire,
  parseTransactionPageFromWire,
  PlanQuerySchema,
  UsageQuerySchema,
  type CloudPriceEstimate,
  type CloudPriceEstimateRequest,
  type MembershipAndPlans,
  type MembershipView,
  type OrderCheckout,
  type OrderIntent,
  type OrderPage,
  type OrderQuery,
  type OrderView,
  type PlanQuery,
  type TransactionPage,
  type UsageQuery,
} from '@hua/contracts'
import type { OrderId } from '@hua/ids'
import { sameAccount } from './cache.ts'
import { readJsonSafe } from './read-json.ts'
import type { RestartBlocker } from '@hua/restart-guard'
import { isOrderRegression, isOrderSettled, orderPhase } from './types.ts'

/** 交易读写所需的账号能力，未登录浏览价格走公开请求。 */
export type CommerceAccount = CloudAccess & { requestPublic: NonNullable<CloudAccess['requestPublic']> }

/** `CloudCommerce` 的构造参数。 */
export interface CloudCommerceOptions {
  readonly account: CommerceAccount
  readonly now: () => number
  /** 本会话下单或扫码过的订单首次查到已发放。 */
  readonly onOrderGranted: (orderId: OrderId) => void
  /** 二维码显示后查单的间隔（毫秒）。 */
  readonly pollIntervalMs: number
  /** 订单过期后继续查单的时长（毫秒），覆盖到期前付款、到期后才发放。 */
  readonly pollTailMs: number
  /** 等待确认的订单逐渐放慢查单，间隔不超过此值（毫秒）。 */
  readonly maxConfirmIntervalMs: number
}

/** 本会话下单、扫码、取消过，或在列表中等待确认的订单。 */
interface TrackedOrder {
  readonly amountMinor: string
  readonly deadline: number
  view: OrderView
  /** 开始等待服务端确认取消或发放的时间，其他状态为 null。 */
  confirmingSince: number | null
  /** 已通知过发放。 */
  granted: boolean
  paidSince: number | null
  timer: ReturnType<typeof setTimeout> | null
  polling: boolean
  /** 已关闭、发放失败或超过查单时限，不再定时查单。 */
  stopped: boolean
}

/** 一个账号的内存状态。在途幂等键和收款信息都不落盘，换号或退出时整体丢弃。 */
interface AccountScope {
  readonly owner: AccountBinding
  readonly abort: AbortController
  requests: number
  readonly intents: Map<string, string>
  readonly orders: Map<OrderId, TrackedOrder>
  /** 仅查到、尚未跟踪的待付单不进入 watchOrders。 */
  readonly pendingUntil: Map<OrderId, number>
}

function checkoutDeadline(view: OrderView): number | null {
  return orderPhase(view) === 'awaiting' && view.checkoutExpiresAt !== null
    ? Math.min(view.expiresAt, view.checkoutExpiresAt)
    : null
}

function invalidResponse(): AccountError {
  // 不带原始异常：响应里可能有收款二维码。
  return new AccountError('HUA_ACCOUNT_PROTOCOL_ERROR', 'Invalid cloud commerce response')
}

function decode<T>(parse: () => T): T {
  try {
    return parse()
  } catch {
    // 解码错误只上报固定错误码。
    throw invalidResponse()
  }
}

function priceChanged(): CloudHttpError {
  return new CloudHttpError('HUA_PRICING_CHANGED', 409)
}

/**
 * 按当前账号绑定访问交易接口。写请求不自动重试，调用方用原幂等键和原参数重发；
 * 二维码只随返回值交给调用方。
 */
export class CloudCommerce {
  private scope: AccountScope | null = null
  private readonly lifecycle = new AbortController()
  private readonly watchers = new Set<() => void>()
  private views: readonly OrderView[] = Object.freeze([])

  constructor(private readonly options: CloudCommerceOptions) {}

  /** 退出或换号时丢弃在途幂等键、订单记录和查单定时器。 */
  reset(): void {
    const scope = this.scope
    this.scope = null
    if (!scope) return
    scope.abort.abort()
    for (const order of scope.orders.values()) this.stop(order)
    this.publish()
  }

  /** 卸载时中止本机请求与定时器。 */
  dispose(): void {
    this.lifecycle.abort()
    this.reset()
  }

  /** 先返回正在跟踪的订单，之后在任一订单变化时返回最新全部；取消或卸载时结束。 */
  async *watchOrders(signal: AbortSignal): AsyncIterable<readonly OrderView[]> {
    const active = AbortSignal.any([signal, this.lifecycle.signal])
    let next = Promise.withResolvers<void>()
    const wake = (): void => { next.resolve() }
    this.watchers.add(wake)
    active.addEventListener('abort', wake, { once: true })
    let last: readonly OrderView[] | null = null
    try {
      while (!active.aborted) {
        const current = this.views
        if (current !== last) {
          last = current
          yield current
        }
        await next.promise
        next = Promise.withResolvers<void>()
      }
    } finally {
      active.removeEventListener('abort', wake)
      this.watchers.delete(wake)
    }
  }

  /** 读取当前账号的会员周期与加购。 */
  async membership(signal: AbortSignal): Promise<MembershipView> {
    const response = await this.call(this.requireBinding(), { name: 'getMembership' }, this.active(signal))
    return decode(() => parseMembershipFromWire(response.body))
  }

  /** 未登录返回公开价格，已登录另带会员与加购状态。 */
  async offers(signal: AbortSignal, query?: PlanQuery): Promise<MembershipAndPlans> {
    const active = this.active(signal)
    const parsed = query === undefined ? {} : PlanQuerySchema.parse(query)
    const operation = {
      name: 'listPlans' as const,
      ...(parsed.cursor === undefined ? {} : { cursor: parsed.cursor }),
      ...(parsed.limit === undefined ? {} : { limit: parsed.limit }),
    }
    const binding = this.options.account.current()
    if (!binding) {
      const plans = await this.read(await this.options.account.requestPublic(operation, active), active)
      return decode(() => parseMembershipAndPlansFromWire(plans.body))
    }
    const [plans, membership] = await Promise.all([
      this.call(binding, operation, active),
      this.call(binding, { name: 'getMembership' }, active),
    ])
    return decode(() => parseMembershipAndPlansFromWire(plans.body, membership.body))
  }

  /** 建单或取消未付单。同一幂等键换参数时直接报错，不发请求。 */
  async order(input: OrderIntent, signal: AbortSignal): Promise<OrderView> {
    const active = this.active(signal)
    const intent = OrderIntentSchema.parse(input)
    const binding = this.requireBinding()
    const scope = this.scopeFor(binding)
    const fingerprint = JSON.stringify(intent)
    const previous = scope.intents.get(intent.idempotencyKey)
    if (previous !== undefined && previous !== fingerprint) throw new CloudHttpError('HUA_ORDER_KEY_CONFLICT', 409)
    scope.intents.set(intent.idempotencyKey, fingerprint)

    scope.requests++
    try {
      return await this.submit(binding, scope, intent, active)
    } finally {
      scope.requests--
    }
  }

  /** 只检查当前账号的在途请求和本地订单，查单不会延长到账期限。 */
  restartBlockers(): RestartBlocker[] {
    if (!this.scope) return []
    const now = this.options.now()
    const blockers: RestartBlocker[] = []
    if (this.scope.requests) blockers.push({ kind: 'payment', count: this.scope.requests })
    for (const until of this.scope.pendingUntil.values()) {
      if (now < until) blockers.push({ kind: 'payment', count: 1, until })
    }
    for (const { view, paidSince } of this.scope.orders.values()) {
      const phase = orderPhase(view)
      if (phase === 'confirming' && paidSince === null) {
        blockers.push({ kind: 'payment', count: 1 })
        continue
      }
      const until = phase === 'confirming' && paidSince !== null ? paidSince + 10 * 60_000 : checkoutDeadline(view)
      if (until !== null && now < until) blockers.push({ kind: 'payment', count: 1, until })
    }
    return blockers
  }

  private async submit(binding: AccountBinding, scope: AccountScope, intent: OrderIntent, active: AbortSignal): Promise<OrderView> {
    const response = await this.call(binding, intent.kind === 'create'
      ? {
          name: 'createOrder',
          idempotencyKey: intent.idempotencyKey,
          body: { product_id: intent.productId, product_version: intent.productVersion, method_id: intent.methodId },
        }
      : { name: 'cancelOrder', orderId: intent.orderId, idempotencyKey: intent.idempotencyKey }, active)

    let view: OrderView
    if (response.status === 202) {
      // 渠道结果未知时只有订单号，按订单号读当前状态。
      const id = decode(() => parseProcessingOrderFromWire(response.body))
      view = await this.readOrder(binding, id, active)
    } else {
      view = decode(() => parseOrderViewFromWire(response.body))
    }

    if (intent.kind === 'cancel') {
      if (view.orderId !== intent.orderId) throw invalidResponse()
      this.track(scope, view, view.amountMinor)
    } else {
      if (view.productId !== intent.productId || view.productVersion !== intent.productVersion
        || view.methodId !== intent.methodId) throw invalidResponse()
      // 记下用户确认的金额，金额不符的订单之后也不能取到二维码。
      this.track(scope, view, intent.expectedAmountMinor)
      if (view.amountMinor !== intent.expectedAmountMinor) throw priceChanged()
    }
    return this.note(scope, view)
  }

  /** 按订单号或状态查询本人订单。 */
  async orders(query: OrderQuery, signal: AbortSignal): Promise<OrderPage> {
    const active = this.active(signal)
    const parsed = OrderQuerySchema.parse(query)
    const binding = this.requireBinding()
    const scope = this.scopeFor(binding)
    if (parsed.orderId !== undefined) {
      let view: OrderView
      try {
        view = await this.readOrder(binding, parsed.orderId, active)
      } catch (error) {
        if (error instanceof CloudHttpError && error.status === 404) return { items: [], nextCursor: null }
        throw error
      }
      view = this.note(scope, view)
      const matches = parsed.status === undefined || view.status === parsed.status
      return { items: matches ? [view] : [], nextCursor: null }
    }
    const response = await this.call(binding, {
      name: 'listOrders',
      ...(parsed.cursor === undefined ? {} : { cursor: parsed.cursor }),
      ...(parsed.limit === undefined ? {} : { limit: parsed.limit }),
      ...(parsed.status === undefined ? {} : { status: parsed.status }),
    }, active)
    const page = decode(() => parseOrderPageFromWire(response.body))
    const items = page.items.map(view => this.note(scope, view))
    return { ...page, items: parsed.status === undefined ? items : items.filter(view => view.status === parsed.status) }
  }

  /** 取最新待付单并复核金额与有效期；订单未结束时定时查原单直到发放或关闭。 */
  async checkout(id: OrderId, signal: AbortSignal): Promise<OrderCheckout> {
    const active = this.active(signal)
    const orderId = OrderIdSchema.parse(id)
    const binding = this.requireBinding()
    const scope = this.scopeFor(binding)
    const response = await this.call(binding, { name: 'getOrder', orderId }, active)
    const result = decode(() => parseOrderCheckoutFromWire(response.body, this.options.now()))
    if (result.order.orderId !== orderId) throw invalidResponse()
    const tracked = this.track(scope, result.order, result.order.amountMinor)
    if (tracked.amountMinor !== result.order.amountMinor) throw priceChanged()
    const order = this.follow(scope, result.order)
    return { order, qr: orderPhase(order) === 'awaiting' ? result.qr : null }
  }

  /** 按时间、模型、类型查询服务端流水。 */
  async transactions(query: UsageQuery, signal: AbortSignal): Promise<TransactionPage> {
    const active = this.active(signal)
    const parsed = UsageQuerySchema.parse(query)
    const binding = this.requireBinding()
    const response = await this.call(binding, {
      name: 'listTransactions',
      ...(parsed.cursor === undefined ? {} : { cursor: parsed.cursor }),
      ...(parsed.limit === undefined ? {} : { limit: parsed.limit }),
      ...(parsed.from === undefined ? {} : { from: new Date(parsed.from).toISOString() }),
      ...(parsed.to === undefined ? {} : { to: new Date(parsed.to).toISOString() }),
      ...(parsed.model === undefined ? {} : { model: parsed.model }),
      ...(parsed.type === undefined ? {} : { type: parsed.type }),
    }, active)
    return decode(() => parseTransactionPageFromWire(response.body))
  }

  /** 按实际用量与规格免费询价。响应须与请求的用量和规格一致，否则视为协议错误。 */
  async estimate(input: CloudPriceEstimateRequest, signal: AbortSignal): Promise<CloudPriceEstimate> {
    const active = this.active(signal)
    const request = CloudPriceEstimateRequestSchema.parse(input)
    const binding = this.requireBinding()
    const response = await this.call(binding, {
      name: 'estimatePricing',
      body: {
        model: request.model, task_kind: request.taskKind, usage: request.usage,
        ...(request.spec && { spec: request.spec }),
      },
    }, active)
    const estimate = decode(() => parseCloudPriceEstimateFromWire(response.body))
    const requested = new Map(request.usage.map(item => [item.metric, item.quantity]))
    // 对话询价会按缓存输入拆分用量，只有媒体的用量必须逐项相同。
    const sameUsage = request.taskKind === 'llm' || (estimate.items.length === requested.size
      && estimate.items.every(item => requested.get(item.metric) === item.quantity))
    const sameSpec = Object.entries(estimate.spec ?? {}).every(([param, value]) => request.spec?.[param] === value)
    if (!sameUsage || !sameSpec) throw invalidResponse()
    return estimate
  }

  private active(signal: AbortSignal): AbortSignal {
    const active = AbortSignal.any([signal, this.lifecycle.signal])
    active.throwIfAborted()
    return active
  }

  private requireBinding(): AccountBinding {
    const binding = this.options.account.current()
    if (!binding) throw new AccountError('HUA_ACCOUNT_NOT_SIGNED_IN', 'Sign in to access account commerce')
    return binding
  }

  private scopeFor(binding: AccountBinding): AccountScope {
    if (this.scope && sameAccount(this.scope.owner, binding)) return this.scope
    this.reset()
    this.scope = { owner: binding, requests: 0, abort: new AbortController(), intents: new Map(), orders: new Map(), pendingUntil: new Map() }
    return this.scope
  }

  /** 迟到的响应不交给换号、退出或重新绑定后的调用方。 */
  private assertCurrent(binding: AccountBinding): void {
    if (this.options.account.current() !== binding) {
      throw new AccountError('HUA_ACCOUNT_NOT_SIGNED_IN', 'The account binding is no longer current')
    }
  }

  private async call(binding: AccountBinding, operation: CloudOperation, signal: AbortSignal): Promise<{ status: number; body: unknown }> {
    this.assertCurrent(binding)
    const response = await this.options.account.request(binding, operation, signal)
    const result = await this.read(response, signal)
    this.assertCurrent(binding)
    return result
  }

  private async read(response: Response, signal: AbortSignal): Promise<{ status: number; body: unknown }> {
    if (!response.ok) {
      const failure = await readCloudHttpError(response, { now: this.options.now() })
      signal.throwIfAborted()
      throw failure
    }
    const parsed = await readJsonSafe(response)
    signal.throwIfAborted()
    if (parsed.ok) return { status: response.status, body: parsed.value }
    if (parsed.interrupted) throw new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'Cloud response interrupted')
    throw invalidResponse()
  }

  private async readOrder(binding: AccountBinding, orderId: OrderId, signal: AbortSignal): Promise<OrderView> {
    const response = await this.call(binding, { name: 'getOrder', orderId }, signal)
    const view = decode(() => parseOrderViewFromWire(response.body))
    if (view.orderId !== orderId) throw invalidResponse()
    return view
  }

  private track(scope: AccountScope, view: OrderView, amountMinor: string): TrackedOrder {
    const known = scope.orders.get(view.orderId)
    if (known) return known
    const tracked: TrackedOrder = {
      amountMinor, deadline: view.expiresAt + this.options.pollTailMs, view,
      confirmingSince: null, paidSince: null, granted: false, timer: null, polling: false, stopped: false,
    }
    // 账号在请求途中换掉时，旧范围不再接收记录。
    if (this.scope === scope) {
      scope.pendingUntil.delete(view.orderId)
      scope.orders.set(view.orderId, tracked)
      this.publish()
    }
    return tracked
  }

  /** 跟踪订单并在它结束前定时查单。 */
  private follow(scope: AccountScope, view: OrderView): OrderView {
    const tracked = this.track(scope, view, view.amountMinor)
    const current = this.observe(scope, view)
    if (isOrderSettled(current)) return current
    tracked.stopped = false
    this.arm(scope, view.orderId, tracked, this.options.pollIntervalMs)
    return current
  }

  /** 等待确认的订单接着查到有结果，包括重启后从列表读到的；待付单只记录期限，不启动轮询。 */
  private note(scope: AccountScope, view: OrderView): OrderView {
    return orderPhase(view) === 'confirming' ? this.follow(scope, view) : this.observe(scope, view)
  }

  private publish(): void {
    this.views = Object.freeze([...this.scope?.orders.values() ?? []].map(order => order.view))
    for (const wake of this.watchers) wake()
  }

  private observe(scope: AccountScope, view: OrderView): OrderView {
    const tracked = scope.orders.get(view.orderId)
    if (!tracked) {
      const until = checkoutDeadline(view)
      if (until !== null && this.options.now() < until) scope.pendingUntil.set(view.orderId, until)
      else scope.pendingUntil.delete(view.orderId)
      return view
    }
    if (isOrderRegression(tracked.view, view)) return tracked.view
    if (orderPhase(view) !== 'confirming') tracked.confirmingSince = null
    else tracked.confirmingSince ??= this.options.now()
    if (view.status === 'paid' || view.paymentStatus === 'paid') tracked.paidSince ??= this.options.now()
    // 解码后的字段顺序固定，可以直接比较文本。
    if (JSON.stringify(tracked.view) !== JSON.stringify(view)) {
      tracked.view = view
      if (this.scope === scope) this.publish()
    }
    if (!isOrderSettled(view)) return view
    this.stop(tracked)
    if (view.grantStatus === 'granted' && !tracked.granted) {
      tracked.granted = true
      this.options.onOrderGranted(view.orderId)
    }
    return view
  }

  /** 等待确认的时间越长查得越慢，约为已等待时间的十分之一。 */
  private pollDelay(order: TrackedOrder): number {
    if (order.confirmingSince === null) return this.options.pollIntervalMs
    const waited = this.options.now() - order.confirmingSince
    return Math.max(this.options.pollIntervalMs, Math.min(this.options.maxConfirmIntervalMs, waited / 10))
  }

  private stop(order: TrackedOrder): void {
    if (order.timer !== null) clearTimeout(order.timer)
    order.timer = null
    order.stopped = true
  }

  private arm(scope: AccountScope, orderId: OrderId, order: TrackedOrder, delayMs: number): void {
    if (this.scope !== scope || scope.orders.get(orderId) !== order) return
    if (order.stopped || order.polling || order.timer !== null) return
    order.timer = setTimeout(() => {
      order.timer = null
      void this.poll(scope, orderId, order)
    }, delayMs)
  }

  private async poll(scope: AccountScope, orderId: OrderId, order: TrackedOrder): Promise<void> {
    const binding = this.options.account.current()
    // 等待确认的订单一直查到有结果；未付款的订单过期一段时间后停止。
    const overdue = order.confirmingSince === null && this.options.now() >= order.deadline
    if (!binding || !sameAccount(binding, scope.owner) || overdue) {
      this.stop(order)
      return
    }
    let retryAfterMs = 0
    order.polling = true
    try {
      this.observe(scope, await this.readOrder(binding, orderId, scope.abort.signal))
    } catch (error) {
      // 断网、限流和服务端故障下次再查；明确拒绝和登录失效后停止。
      if (error instanceof CloudHttpError) {
        if (error.retryAfterMs !== undefined) retryAfterMs = error.retryAfterMs
        else if (error.status < 500 && error.status !== 408 && error.status !== 429) this.stop(order)
      }
    } finally {
      order.polling = false
    }
    this.arm(scope, orderId, order, Math.max(retryAfterMs, this.pollDelay(order)))
  }
}
