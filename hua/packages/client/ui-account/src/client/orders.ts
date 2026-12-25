/** 界面侧的订单状态：每次下单意图的幂等键，以及各处共用的最新订单。 */
import { uuidv7 } from '@hua/ids'
import {
  isOrderSettled, orderPhase,
  type OrderCheckoutView, type OrderIntent, type OrderPage, type OrderQuery, type OrderView, type PaymentMethodId, type PlanView,
} from '@hua/entitlement/types'

/** Host 的订单命令。失败时抛出带 `code` 的错误。 */
export interface OrderCommands {
  readonly order: (intent: OrderIntent) => Promise<OrderView>
  readonly orders: (query: OrderQuery) => Promise<OrderPage>
  readonly checkout: (id: OrderView['orderId']) => Promise<OrderCheckoutView>
}

type CreateIntent = Extract<OrderIntent, { kind: 'create' }>
/** 最新订单视图，键为订单号。 */
export type LatestOrders = ReadonlyMap<OrderView['orderId'], OrderView>

/**
 * 随界面插件存在，关闭设置页不会丢失在途的幂等键。
 * 超时或断网后用原键重发，同一意图的并发点击共用一个请求。
 */
export class OrderDesk {
  private latest: LatestOrders = new Map()
  private readonly listeners = new Set<() => void>()
  /** 还没有得到结果的建单意图，键为商品、版本、价格与支付方式。 */
  private readonly unanswered = new Map<string, CreateIntent>()
  /** 本次运行建成的订单，取码中断时用原意图继续。 */
  private readonly placed = new Map<OrderView['orderId'], CreateIntent>()
  private readonly cancelKeys = new Map<OrderView['orderId'], string>()
  private readonly running = new Map<string, Promise<OrderView>>()
  private owner: string | null = null

  constructor(private readonly commands: OrderCommands, private readonly now: () => number = Date.now) {}

  /** 最新订单，未变化时返回同一个对象。 */
  readonly getSnapshot = (): LatestOrders => this.latest

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener)
    return () => { this.listeners.delete(listener) }
  }

  /** 换号或退出时丢弃上一账号的订单和幂等键。 */
  setOwner(owner: string | null): void {
    if (owner === this.owner) return
    this.owner = owner
    this.unanswered.clear()
    this.placed.clear()
    this.cancelKeys.clear()
    this.running.clear()
    this.latest = new Map()
    this.notify()
  }

  /** 合并较新的订单。已有最终结果的订单不会被迟到的旧响应改回。 */
  merge(orders: readonly OrderView[]): void {
    const next = new Map(this.latest)
    for (const order of orders) {
      const known = next.get(order.orderId)
      if (known && isOrderSettled(known) && !isOrderSettled(order)) continue
      next.set(order.orderId, order)
    }
    this.latest = next
    this.notify()
  }

  /** 按用户确认的商品、价格与支付方式下单。 */
  buy(plan: PlanView, methodId: PaymentMethodId): Promise<OrderView> {
    const purpose = JSON.stringify([plan.productId, plan.version, plan.priceMinor, methodId])
    const intent = this.unanswered.get(purpose) ?? {
      kind: 'create', idempotencyKey: uuidv7(), productId: plan.productId, productVersion: plan.version,
      currency: plan.currency, expectedAmountMinor: plan.priceMinor, methodId,
    }
    this.unanswered.set(purpose, intent)
    return this.send(intent, order => {
      this.unanswered.delete(purpose)
      this.placed.set(order.orderId, intent)
    })
  }

  /** 请求取消未付单。渠道确认前付款仍然有效。 */
  cancel(orderId: OrderView['orderId']): Promise<OrderView> {
    const idempotencyKey = this.cancelKeys.get(orderId) ?? uuidv7()
    this.cancelKeys.set(orderId, idempotencyKey)
    return this.send({ kind: 'cancel', idempotencyKey, orderId })
  }

  /** 取收款二维码。服务端还没有取到码时，用原意图重发一次建单让它继续。 */
  async checkout(orderId: OrderView['orderId']): Promise<OrderCheckoutView> {
    const { owner } = this
    let result = await this.commands.checkout(orderId)
    const intent = this.placed.get(orderId)
    if (result.qr === null && intent && orderPhase(result.order) === 'awaiting' && this.now() < result.order.expiresAt) {
      await this.commands.order(intent)
      result = await this.commands.checkout(orderId)
    }
    if (owner === this.owner) this.merge([result.order])
    return result
  }

  /** 分页读取本人订单。 */
  async list(query: OrderQuery): Promise<OrderPage> {
    const { owner } = this
    const page = await this.commands.orders(query)
    if (owner === this.owner) this.merge(page.items)
    return page
  }

  private send(intent: OrderIntent, answered?: (order: OrderView) => void): Promise<OrderView> {
    const key = intent.idempotencyKey
    const running = this.running.get(key)
    if (running) return running
    const { owner } = this
    const request = this.commands.order(intent).then(order => {
      if (owner === this.owner) {
        answered?.(order)
        this.merge([order])
      }
      return order
    }).finally(() => { this.running.delete(key) })
    this.running.set(key, request)
    return request
  }

  private notify(): void {
    for (const listener of this.listeners) listener()
  }
}
