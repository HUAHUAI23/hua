/** 内存交易服务端：按 `cloud/openapi/cloud.json` 的字段应答命名操作。 */
import { AccountError, type CloudOperation } from '@hua/account'
import { newOrderId } from '@hua/ids'
import { jsonResponse, sampleOverview } from './account-fixture.ts'
import { iat, sign } from './tokens.ts'

export interface WireOrder {
  order_id: string
  product_id: string
  product_version: string
  product?: Record<string, unknown>
  method_id: string
  amount_minor: string
  currency: 'CNY'
  status: string
  payment_status: string
  grant_status: string
  expires_at: string
  checkout?: { kind: 'qr'; content: string; expires_at: string }
}

export const QR_CONTENT = 'weixin://wxpay/bizpayurl?pr=secret'
export const ORDER_TTL_MS = 15 * 60_000

export const wirePlan = {
  kind: 'membership', product_id: 'pro-monthly', version: '1', price_minor: '3900', currency: 'CNY',
  method_ids: ['alipay', 'wechat'], period_months: 1, tier: 'pro', features: ['preview'],
  quotas: { monthly_credits: '100000', concurrency: 4, space_quota_bytes: '1024' },
}

export function failure(status: number, code: string, headers: Record<string, string> = {}): Response {
  return jsonResponse({ code, message: code, retryable: status === 429 || status >= 500 }, { status, headers })
}

/** 每个实例是一个账号在服务端的订单与流水。 */
export function createCommerceServer(now: () => number = () => iat * 1000) {
  const orders = new Map<string, WireOrder>()
  const keys = new Map<string, { request: string; orderId: string }>()
  const calls: CloudOperation[] = []
  const plans: unknown[] = [wirePlan]
  const transactions: unknown[] = []
  const membership: Record<string, unknown> = {
    tier: 'pro', starts_at: '2027-01-01T00:00:00.000Z', ends_at: '2027-02-01T00:00:00.000Z', next_grant_at: null, addons: [],
  }
  /** 返回值代替默认应答，返回 undefined 时走默认应答。 */
  const hooks: { before: (op: CloudOperation) => Response | Promise<Response> | undefined } = { before: () => undefined }
  let loseNextReply = false
  let processing = false

  const create = (key: string, body: Extract<CloudOperation, { name: 'createOrder' }>['body']): Response => {
    const request = JSON.stringify(body)
    const prior = keys.get(key)
    if (prior && prior.request !== request) return failure(409, 'HUA_ORDER_KEY_CONFLICT')
    let order = prior && orders.get(prior.orderId)
    if (!order) {
      const expires_at = new Date(now() + ORDER_TTL_MS).toISOString()
      order = {
        order_id: newOrderId(), ...body,
        product: { kind: 'membership', tier: 'pro', period_months: 1 },
        amount_minor: '3900', currency: 'CNY', status: 'pending',
        payment_status: 'unpaid', grant_status: 'pending', expires_at,
        checkout: { kind: 'qr', content: QR_CONTENT, expires_at },
      }
      orders.set(order.order_id, order)
      keys.set(key, { request, orderId: order.order_id })
    }
    return processing ? jsonResponse({ order_id: order.order_id }, { status: 202 }) : jsonResponse(order, { status: 201 })
  }

  const answer = async (op: CloudOperation): Promise<Response> => {
    switch (op.name) {
      case 'getEntitlements': return jsonResponse({ token: await sign() })
      case 'getBillingOverview': return jsonResponse(sampleOverview)
      case 'getMembership': return jsonResponse(membership)
      case 'listPlans': return jsonResponse({ items: plans, next_cursor: null })
      case 'createOrder': return create(op.idempotencyKey, op.body)
      case 'getOrder': {
        const order = orders.get(op.orderId)
        return order ? jsonResponse(order) : failure(404, 'HUA_ORDER_NOT_FOUND')
      }
      case 'listOrders': return jsonResponse({
        items: [...orders.values()].filter(order => op.status === undefined || order.status === op.status).reverse(),
        next_cursor: null,
      })
      case 'cancelOrder': {
        const order = orders.get(op.orderId)
        if (!order) return failure(404, 'HUA_ORDER_NOT_FOUND')
        if (order.status === 'pending') {
          order.status = 'cancel_requested'
          delete order.checkout
        }
        return jsonResponse(order)
      }
      case 'estimatePricing': {
        const { usage, spec } = op.body
        const items = usage.map(({ metric, quantity }) => ({ metric, quantity, amount: quantity }))
        return jsonResponse({
          items, total: String(items.reduce((sum, item) => sum + BigInt(item.amount), 0n)), price_version: '3',
          expires_at: new Date(now() + 60_000).toISOString(), ...(spec && { spec }),
        })
      }
      case 'listTransactions': return jsonResponse({ items: transactions, next_cursor: null })
      default: throw new Error(`Unexpected cloud operation: ${op.name}`)
    }
  }

  return {
    orders,
    calls,
    plans,
    transactions,
    membership,
    hooks,
    /** 下一个请求受理后丢失回执。 */
    loseNextReply(): void { loseNextReply = true },
    /** 建单返回 202，订单结果按订单号查询。 */
    setProcessing(value: boolean): void { processing = value },
    /** 渠道确认关单。 */
    confirmCancel(orderId: string): void {
      Object.assign(orders.get(orderId)!, { status: 'cancelled', payment_status: 'closed' })
    },
    grant(orderId: string): void {
      const order = orders.get(orderId)
      if (!order) throw new Error('Unknown order')
      Object.assign(order, { status: 'paid', payment_status: 'paid', grant_status: 'granted' })
      delete order.checkout
    },
    count(name: CloudOperation['name']): number { return calls.filter(op => op.name === name).length },
    async respond(op: CloudOperation): Promise<Response> {
      calls.push(op)
      const override = hooks.before(op)
      if (override !== undefined) return override
      const response = await answer(op)
      if (loseNextReply) {
        loseNextReply = false
        throw new AccountError('HUA_ACCOUNT_UNAVAILABLE', 'Account service unavailable')
      }
      return response
    },
  }
}
