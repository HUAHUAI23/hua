/** 本机回环上的账号与计费云端替身：浏览器登录、权益签发、余额和会员价格。 */
import { generateKeyPairSync, randomUUID, sign } from 'node:crypto'
import { createServer, type Server } from 'node:http'
import type { AddressInfo } from 'node:net'

const KID = 'e2e'
const HOUR = 3_600_000
const GIB = 1024 ** 3

/** 正在监听的替身服务。 */
export interface AccountCloud {
  readonly origin: string
  /** 随 profile 注入的 Ed25519 公钥。 */
  readonly publicKey: { readonly kid: string; readonly x: string }
  /** 断开全部连接并停止监听，之后的请求得到连接被拒绝。 */
  stop(): Promise<void>
  /** 在原端口恢复监听。 */
  start(): Promise<void>
}

/** 访问令牌很短，使断网后的下一次刷新就能让账号进入离线状态。 */
export const ACCESS_TOKEN_SECONDS = 10

/**
 * 启动替身服务。账号是专业版会员，带一个生效中的容量包。
 * @returns 服务地址、公钥和启停控制。
 */
export async function startAccountCloud(): Promise<AccountCloud> {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  const x = publicKey.export({ format: 'jwk' }).x
  if (x === undefined) throw new Error('Expected an Ed25519 public key')
  const userId = randomUUID()
  const accountId = randomUUID()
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

  const plan = (productId: string, price: string, extra: object) => ({
    product_id: productId, version: '1', price_minor: price, currency: 'CNY', method_ids: ['alipay', 'wechat'], ...extra,
  })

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
        return { balance: '80000', held: '1200', available: '78800', monthly_usage: '21200' }
      case '/v1/membership':
        return {
          tier: 'pro', starts_at: iso(-HOUR), ends_at: iso(30 * 24 * HOUR), next_grant_at: null,
          addons: [{ product_id: 'space-200g', starts_at: iso(-HOUR), ends_at: iso(60 * 24 * HOUR), space_quota_bytes: String(200 * GIB) }],
        }
      case '/v1/membership/plans':
        return {
          next_cursor: null,
          items: [
            plan('pro-monthly', '3900', { kind: 'membership', period_months: 1, tier: 'pro', features: [], quotas: { ...quotas, space_quota_bytes: String(100 * GIB) } }),
            plan('studio-yearly', '99900', { kind: 'membership', period_months: 12, tier: 'studio', features: [], quotas: { monthly_credits: '500000', concurrency: 8, space_quota_bytes: String(500 * GIB) } }),
            plan('space-200g', '1500', { kind: 'space_addon', period_months: 1, space_quota_bytes: String(200 * GIB) }),
            plan('credits-50k', '1000', { kind: 'credit_top_up', credits: '50000' }),
          ],
        }
      default:
        return undefined
    }
  }

  let server: Server | undefined
  let port = 0
  const start = async (): Promise<void> => {
    const next = createServer((request, response) => {
      request.resume()
      const body = respond(new URL(request.url ?? '/', origin).pathname)
      response.writeHead(body === undefined ? 404 : 200, { 'content-type': 'application/json', connection: 'close' })
      response.end(JSON.stringify(body ?? { code: 'HUA_NOT_FOUND' }))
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
