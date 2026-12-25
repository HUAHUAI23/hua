/** Client 读取权益与会员价格、下单和查询账单的 Remote 控制器。 */
import type { Context } from '@deepseek-ai/cordis'
import { Remote, TypertRemoteService } from '@deepseek-ai/dsh-typert-protocol'
import type {
  MembershipAndPlans, OrderIntent, OrderPage, OrderQuery, OrderView, TransactionPage, UsageQuery,
} from '@hua/contracts/cloud'
import { qrImage } from './qr.ts'
import type { CloudEntitlements } from './service.ts'
import type { EntitlementView, OrderCheckoutRequest, OrderCheckoutView } from './types.ts'

/** 服务端单页上限。 */
const PLAN_PAGE_SIZE = 100

declare module '@deepseek-ai/cordis' {
  interface Context { huaEntitlements: EntitlementsRemoteController }
}

/** 发布脱敏快照与账单，接收建单与取消。建单不扣款，用户在手机上确认后才付款。支付链接不经过 Remote。 */
export class EntitlementsRemoteController extends TypertRemoteService {
  constructor(ctx: Context, private readonly entitlements: CloudEntitlements) {
    super(ctx, 'huaEntitlements', { namespace: 'huaEntitlements' })
  }

  /** 当前快照，不访问网络。 */
  @Remote('state')
  state(): EntitlementView { return this.entitlements.getState() }

  /** 重新读取当前账号的权益与余额。 */
  @Remote('refresh')
  refresh(signal: AbortSignal): Promise<EntitlementView> { return this.entitlements.refresh(signal) }

  /** 全部可售商品与价格；已登录时另带会员周期与生效中的加购。 */
  @Remote('offers')
  async offers(signal: AbortSignal): Promise<MembershipAndPlans> {
    let page = await this.entitlements.offers(signal, { limit: PLAN_PAGE_SIZE })
    const { membership, currentTier } = page
    const items = [...page.items]
    const renewableProductIds = [...page.renewableProductIds]
    while (page.nextCursor !== null) {
      page = await this.entitlements.offers(signal, { limit: PLAN_PAGE_SIZE, cursor: page.nextCursor })
      items.push(...page.items)
      renewableProductIds.push(...page.renewableProductIds)
    }
    return { membership, currentTier, items, renewableProductIds, nextCursor: null }
  }

  /** 建单或取消未付单。超时后用原键和原参数重发，不会产生第二单。 */
  @Remote('order')
  order(input: OrderIntent, signal: AbortSignal): Promise<OrderView> { return this.entitlements.order(input, signal) }

  /** 按状态分页查询本人订单。 */
  @Remote('orders')
  orders(query: OrderQuery, signal: AbortSignal): Promise<OrderPage> { return this.entitlements.orders(query, signal) }

  /** 复核原单并返回收款二维码图形，之后的变化由 `watchOrders` 推送。 */
  @Remote('checkout')
  async checkout(request: OrderCheckoutRequest, signal: AbortSignal): Promise<OrderCheckoutView> {
    const { order, qr } = await this.entitlements.checkout(request.orderId, signal)
    return { order, qr: qr && { ...qrImage(qr.content), expiresAt: qr.expiresAt } }
  }

  /** 按时间、模型、类型分页查询服务端流水。 */
  @Remote('transactions')
  transactions(query: UsageQuery, signal: AbortSignal): Promise<TransactionPage> {
    return this.entitlements.transactions(query, signal)
  }

  /** 先返回本会话跟踪的订单，后续返回变化后的全部。 */
  @Remote({ mode: 'stream' })
  watchOrders(signal: AbortSignal): AsyncIterable<readonly OrderView[]> { return this.entitlements.watchOrders(signal) }

  /** 先返回当前快照，后续返回变化。 */
  @Remote({ mode: 'stream' })
  watch(signal: AbortSignal): AsyncIterable<EntitlementView> { return this.entitlements.watch(signal) }
}
