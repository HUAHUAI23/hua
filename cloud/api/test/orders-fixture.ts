import { randomBytes } from 'node:crypto'
import { uuidv7 } from '@hua/ids'
import { createApiApp } from '../src/app.ts'
import type { DeviceInfo } from '../src/auth/contracts.ts'
import type { CloudDatabase } from '../src/db/client.ts'
import { accounts, users } from '../src/db/schema.ts'
import { putProduct, saleProducts } from '../src/growth/products.ts'
import { Orders } from '../src/orders/service.ts'
import { orderSubjects } from '../src/orders/subjects.ts'
import { AlipayGateway } from '../src/payments/alipay/gateway.ts'
import { PaymentMethods } from '../src/payments/methods.ts'
import { SecretBox } from '../src/payments/secret-box.ts'
import { PaymentSettlement, type SettlementOptions } from '../src/payments/settlement.ts'
import { WechatGateway } from '../src/payments/wechat/gateway.ts'
import { alipayServer, credential, merchant_id } from './alipay-fixture.ts'
import { signIn } from './auth-contract.ts'
import { createAuthApp, RouteRepository } from './auth-fixture.ts'
import { upgrade } from './postgres.ts'
import { wechatCredential, wechatMerchantId, wechatServer } from './wechat-fixture.ts'

const sale = { currency: 'CNY' as const, method_ids: ['alipay' as const, 'wechat' as const], price_minor: '9900' }
const membership = {
  ...sale, kind: 'membership' as const, tier: 'studio', period_months: 1, features: ['video'],
  quotas: { monthly_credits: '1000', concurrency: 3, space_quota_bytes: '0' },
}
export const products = {
  studio: membership,
  pro: { ...membership, tier: 'pro' },
  space: { ...sale, kind: 'space_addon' as const, period_months: 1, space_quota_bytes: '1073741824' },
  credits: { ...sale, kind: 'credit_top_up' as const, credits: '9007199254740993', price_minor: '9999999999' },
}

type Answer = Parameters<typeof alipayServer>[0]
export const missing = { code: '40004', msg: 'Business Failed', sub_code: 'ACQ.TRADE_NOT_EXIST' }
export const accepts: Answer = call => call.method === 'alipay.trade.query' ? missing : {
  code: '10000', msg: 'Success', qr_code: 'https://qr.alipay.com/' + String(call.biz.out_trade_no),
}
export const unreachable: Answer = () => { throw new Error('offline') }
type WechatAnswer = Parameters<typeof wechatServer>[0]
export const wechatAccepts: WechatAnswer = call => call.path === '/v3/pay/transactions/native'
  ? { json: { code_url: 'weixin://wxpay/bizpayurl?pr=' + String(call.body?.out_trade_no) } }
  : { status: 404, json: { code: 'ORDER_NOT_EXIST', message: 'Missing order' } }

/** The production routes and services on PostgreSQL. Only the providers' servers are simulated. */
export async function setupOrders(db: CloudDatabase, settlementOptions?: SettlementOptions) {
  await upgrade(db)
  const provider = { answer: accepts, wechatAnswer: wechatAccepts, gate: Promise.resolve() }
  const server = alipayServer(call => provider.answer(call))
  const wechat = wechatServer(call => provider.wechatAnswer(call), { now: Date.now() })
  const secrets = new SecretBox('1', new Map([['1', randomBytes(32)]]))
  const credentials = new Map<string, object>([['alipay', credential], ['wechat', wechatCredential]])
  const methods = new PaymentMethods({
    gateways: { wechat: new WechatGateway({ fetch: wechat.fetch }), alipay: new AlipayGateway({ fetch: async (url, init) => {
      const response = await server.fetch(url, init)
      await provider.gate
      return response
    } }) },
    credentials,
    secrets, publicBaseUrl: 'https://cloud.example.test',
  })
  const channel = (name: 'alipay' | 'wechat', expected_version = '0', enabled = true) => db.transaction(tx =>
    methods.put(tx, name, {
      provider: name, key_ref: name, merchant_id: name === 'wechat' ? wechatMerchantId : merchant_id, expected_version, enabled,
    }))
  await channel('alipay')
  await channel('wechat')
  const publish = (id: string, product: typeof products[keyof typeof products], expected_version = '0', enabled = true) =>
    db.transaction(tx => putProduct(tx, id, { expected_version, enabled, product }))
  for (const [id, product] of Object.entries(products)) await publish(id, product)

  const repository = new RouteRepository()
  const [owner] = repository.profiles.values()
  if (!owner) throw new Error('Expected a test account')
  let current = owner.userId
  repository.findCredential = async () => ({ userId: current, passwordHash: 'test-password-hash' })
  const second = { ...owner, userId: uuidv7(), accountId: uuidv7() }
  repository.profiles.set(second.userId, second)
  for (const { userId, accountId } of [owner, second]) {
    await db.insert(users).values({ id: userId, email: userId + '@example.test', displayName: 'Buyer' })
    await db.insert(accounts).values({ id: accountId, ownerUserId: userId })
  }
  const payments = new PaymentSettlement(db, methods, orderSubjects, settlementOptions)
  const orders = new Orders(db, methods, payments)
  const { auth, rateLimiter } = createAuthApp(repository, new Date())
  const app = createApiApp({
    auth, rateLimiter, orders, payments, publicBaseUrl: 'https://cloud.example.test', secureCookies: true, clientIp: () => '192.0.2.1',
    listPlans: (after, limit) => saleProducts(db, { after, limit }),
  })
  async function signInOther(target: DeviceInfo) {
    current = second.userId
    return (await signIn(app, target)).access_token
  }
  return {
    app, methods, orders, payments, credentials, provider, server, wechat, secrets, channel, publish, signInOther,
    accountId: owner.accountId, otherId: second.accountId,
  }
}

export const request = (product_id: keyof typeof products, method_id: 'alipay' | 'wechat' = 'alipay') =>
  ({ product_id, product_version: '1', method_id })
