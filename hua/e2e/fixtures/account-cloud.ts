/** 本机回环上的账号与计费云端替身：浏览器登录、权益签发、余额、会员价格、订单和流水。 */
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { createServer, type IncomingMessage, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'
import { uuidv7 } from '../../packages/foundation/ids/src/index.ts'

const KID = 'e2e'
const HOUR = 3_600_000
const GIB = 1024 ** 3

/** `cloud/openapi/cloud.json` 的 Order。 */
interface WireOrder {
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
  checkout?: { kind: string; content: string; expires_at: string }
}

/** 正在监听的替身服务。 */
export interface AccountCloud {
  readonly origin: string
  /** 随 profile 注入的 Ed25519 公钥。 */
  readonly publicKey: { readonly kid: string; readonly x: string }
  /** 最近一笔由桌面端创建的订单收款成功并发放，余额随之增加。 */
  payLatest(): void
  /** 渠道确认关闭所有取消中的订单。 */
  confirmCancellations(): void
  /** 桌面端创建的订单数。 */
  createdOrders(): number
  /** 下一次发放额度的时刻设为 `delayMs` 之后，到时余额增加。 */
  grantAfter(delayMs: number): void
  /** 断开全部连接并停止监听，之后的请求得到连接被拒绝。 */
  stop(): Promise<void>
  /** 在原端口恢复监听。 */
  start(): Promise<void>
}

/** 访问令牌很短，使断网后的下一次刷新就能让账号进入离线状态。 */
export const ACCESS_TOKEN_SECONDS = 10

/**
 * 启动替身服务。账号是专业版会员，带一个生效中的容量包。
 * @param identity - 连接本地认证服务时使用同一对用户和账号 ID。
 * @returns 服务地址、公钥和启停控制。
 */
export async function startAccountCloud(identity?: { userId: string; accountId: string }): Promise<AccountCloud> {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const x = publicKey.export({ format: 'jwk' }).x
  if (x === undefined) throw new Error('Expected an Ed25519 public key')
  const userId = identity?.userId ?? randomUUID()
  const accountId = identity?.accountId ?? randomUUID()
  const iso = (offset: number): string => new Date(Date.now() + offset).toISOString()
  const quotas = { monthly_credits: '100000', concurrency: 4, space_quota_bytes: String(300 * GIB) }

  const entitlement = (): string => {
    const iat = Math.floor(Date.now() / 1000)
    const encode = (value: object): string => Buffer.from(JSON.stringify(value)).toString('base64url')
    const body = `${encode({ alg: 'EdDSA', kid: KID })}.${encode({
      sub: userId, account_id: accountId, kid: KID, plan: 'pro', features: [], quotas,
      iat, exp: iat + 86_400, grace_until: iat + 8 * 86_400,
    })}`
    return `${body}.${sign(null, Buffer.from(body), privateKey).toString('base64url')}`
  }

  const tokens = () => ({
    token_type: 'Bearer', access_token: `access-${randomUUID()}`, expires_in: ACCESS_TOKEN_SECONDS,
    refresh_token: `refresh-${randomUUID()}`, refresh_expires_in: 30 * 86_400,
  })

  const plan = <const T extends Record<string, unknown>>(productId: string, price: string, extra: T) => ({
    product_id: productId, version: '1', price_minor: price, currency: 'CNY', method_ids: ['alipay', 'wechat'], ...extra,
  })

  const plans = [
    plan('pro-monthly', '3900', { kind: 'membership', period_months: 1, tier: 'pro', features: [], quotas: { ...quotas, space_quota_bytes: String(100 * GIB) } }),
    plan('studio-yearly', '99900', { kind: 'membership', period_months: 12, tier: 'studio', features: [], quotas: { monthly_credits: '500000', concurrency: 8, space_quota_bytes: String(500 * GIB) } }),
    plan('space-200g', '1500', { kind: 'space_addon', period_months: 1, space_quota_bytes: String(200 * GIB) }),
    plan('credits', '1000', { kind: 'credit_top_up', version: '2', credits: '50000' }),
  ]

  const placed = (age: number, extra: Partial<WireOrder>): WireOrder => ({
    order_id: uuidv7(Date.now() - age), product_id: 'credits', product_version: '1', method_id: 'alipay', amount_minor: '1000',
    currency: 'CNY', status: 'paid', payment_status: 'paid', grant_status: 'granted', expires_at: iso(HOUR / 4 - age), ...extra,
  })
  // 新的在前，包括商品改版前的旧订单、不认识的商品类型、支付方式和状态。
  const orders: WireOrder[] = [
    placed(60_000, { status: 'pending', payment_status: 'unpaid', grant_status: 'pending',
      product: { kind: 'credit_top_up', credits: '30000' },
      checkout: { kind: 'qr', content: 'https://pay.example.test/legacy', expires_at: iso(HOUR / 4 - 60_000) } }),
    placed(HOUR, { method_id: 'unionpay', status: 'pending', payment_status: 'unpaid', grant_status: 'pending', expires_at: iso(HOUR),
      product: { kind: 'credit_top_up', credits: '30000' },
      checkout: { kind: 'redirect', content: 'https://pay.example.test', expires_at: iso(HOUR) } }),
    placed(24 * HOUR, { status: 'disputed', grant_status: 'pending', product: { kind: 'credit_top_up', credits: '30000' } }),
    placed(36 * HOUR, { product_id: 'gift-v2', product: { kind: 'gift_card', face_value: '100' } }),
    placed(48 * HOUR, { product_id: 'pro-monthly', method_id: 'wechat', amount_minor: '3900',
      product: { kind: 'membership', tier: 'pro', period_months: 1 } }),
  ]
  const keys = new Map<string, string>()
  const created: string[] = []
  let credits = 80_000
  let grantAt: number | null = null
  const ledger = [
    { transaction_id: uuidv7(), occurred_at: iso(-HOUR), type: 'settle', ref_id: uuidv7(), model: 'image-large', provider: 'hua-cloud',
      usage: [{ metric: 'images', quantity: '2' }], delta: '-1200', balance_after: '80000' },
    { transaction_id: uuidv7(), occurred_at: iso(-48 * HOUR), type: 'grant', ref_id: orders[4]?.order_id, usage: [], delta: '100000', balance_after: '100000' },
  ]
  const grant = (refId: string, amount: number): void => {
    credits += amount
    ledger.unshift({
      transaction_id: uuidv7(), occurred_at: iso(0), type: 'grant', ref_id: refId, usage: [], delta: String(amount), balance_after: String(credits),
    })
  }
  const settleSchedule = (): void => {
    if (grantAt === null || Date.now() < grantAt) return
    grantAt = null
    grant(uuidv7(), 100_000)
  }

  const createOrder = (key: string, body: string): WireOrder | undefined => {
    const { product_id, product_version, method_id } = JSON.parse(body) as Pick<WireOrder, 'product_id' | 'product_version' | 'method_id'>
    const known = orders.find(order => order.order_id === keys.get(key))
    if (known) return known
    const product = plans.find(item => item.product_id === product_id)
    if (!product) return undefined
    const productSnapshot = product.kind === 'membership'
      ? { kind: 'membership', tier: product.tier, period_months: product.period_months }
      : product.kind === 'space_addon'
        ? { kind: 'space_addon', space_quota_bytes: product.space_quota_bytes, period_months: product.period_months }
        : { kind: 'credit_top_up', credits: product.credits }
    const order = placed(0, {
      product_id, product_version, product: productSnapshot, method_id, amount_minor: product.price_minor,
      status: 'pending', payment_status: 'unpaid', grant_status: 'pending',
      checkout: { kind: 'qr', content: `https://pay.example.test/${method_id}/${key}`, expires_at: iso(HOUR / 4) },
    })
    orders.unshift(order)
    keys.set(key, order.order_id)
    created.push(order.order_id)
    return order
  }

  /** 订单与流水接口；其余路径返回 undefined。 */
  const billing = (method: string, url: URL, key: string, body: string): unknown => {
    if (url.pathname === '/v1/billing/transactions') {
      const type = url.searchParams.get('type')
      return { items: ledger.filter(entry => type === null || entry.type === type), next_cursor: null }
    }
    if (url.pathname === '/v1/orders') {
      if (method === 'POST') return createOrder(key, body)
      const status = url.searchParams.get('status')
      return { items: orders.filter(order => status === null || order.status === status), next_cursor: null }
    }
    const [, id, action] = /^\/v1\/orders\/([^/]+)(\/cancel)?$/.exec(url.pathname) ?? []
    const order = orders.find(item => item.order_id === id)
    if (order && action !== undefined && order.status === 'pending') {
      order.status = 'cancel_requested'
      delete order.checkout
    }
    return order
  }

  const readBody = async (request: IncomingMessage): Promise<string> => {
    const chunks: Buffer[] = []
    for await (const chunk of request) chunks.push(chunk as Buffer)
    return Buffer.concat(chunks).toString()
  }

  let origin = ''
  const respond = (path: string): unknown => {
    switch (path) {
      case '/v1/auth/device':
        return { device_code: randomUUID(), user_code: 'ABCD-EFGH', verify_url: `${origin}/device`, expires_in: 600 }
      case '/v1/auth/token':
      case '/v1/auth/refresh':
        return tokens()
      case '/v1/auth/logout':
        return {}
      case '/v1/me':
        return { user: { id: userId, display_name: '林青' }, account: { id: accountId }, membership: { tier: 'pro' } }
      case '/v1/entitlements':
        return { token: entitlement() }
      case '/v1/billing/overview':
        settleSchedule()
        return { balance: String(credits), held: '1200', available: String(credits - 1200), monthly_usage: '21200' }
      case '/v1/membership':
        return {
          tier: 'pro', starts_at: iso(-HOUR), ends_at: iso(30 * 24 * HOUR), next_grant_at: grantAt === null ? null : new Date(grantAt).toISOString(),
          addons: [{ product_id: 'space-200g', starts_at: iso(-HOUR), ends_at: iso(60 * 24 * HOUR), space_quota_bytes: String(200 * GIB) }],
        }
      case '/v1/membership/plans':
        return { next_cursor: null, items: plans, current_tier: 'pro', renewable_product_ids: ['pro-monthly'] }
      default:
        return undefined
    }
  }

  let server: Server | undefined
  let port = 0
  const start = async (): Promise<void> => {
    const next = createServer((request, response) => {
      void readBody(request).then(payload => {
        const url = new URL(request.url ?? '/', origin)
        const body = respond(url.pathname)
          ?? billing(request.method ?? 'GET', url, String(request.headers['idempotency-key'] ?? ''), payload)
        response.writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json', connection: 'close' })
        response.end(JSON.stringify(body ?? { code: 'HUA_NOT_FOUND' }))
      })
    })
    await new Promise<void>((resolve, reject) => {
      next.once('error', reject)
      next.listen(port, '127.0.0.1', resolve)
    })
    port = (next.address() as AddressInfo).port
    origin = `http://127.0.0.1:${String(port)}`
    server = next
  }
  await start()

  return {
    origin,
    publicKey: { kid: KID, x },
    payLatest() {
      const order = orders.find(item => item.order_id === created.at(-1))
      if (!order) throw new Error('Expected an order created by the desktop')
      Object.assign(order, { status: 'paid', payment_status: 'paid', grant_status: 'granted' })
      delete order.checkout
      grant(order.order_id, 50_000)
    },
    confirmCancellations() {
      for (const order of orders) {
        if (order.status === 'cancel_requested') Object.assign(order, { status: 'cancelled', payment_status: 'closed' })
      }
    },
    createdOrders: () => created.length,
    grantAfter(delayMs) { grantAt = Date.now() + delayMs },
    async stop() {
      const running = server
      server = undefined
      if (!running) return
      running.closeAllConnections()
      await new Promise<void>(resolve => { running.close(() => { resolve() }) })
    },
    start,
  }
}
