import '../../config/load-env'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { z } from 'zod'

import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { AesGcmSecretBox } from '../../lib/crypto/secret-box'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import type { AuthActor } from '../accounts/auth-context'
import { GrowthSettingsService } from '../growth/growth-settings.service'
import { MembershipCommerceService, MEMBERSHIP_ORDER_SUBJECT } from '../growth/membership-commerce.service'
import { MembershipService } from '../growth/membership.service'
import { DrizzleQuotaRepository } from '../growth/quota.drizzle-repository'
import { QuotaService } from '../growth/quota.service'
import { PaymentGatewayError, PaymentGatewayRegistry, type GatewaySession, type PaymentGateway, type TradeState, type WithdrawOutcome } from './payment-gateway'
import { PaymentMethodsService } from './payment-methods.service'
import { PaymentSubjectRegistry } from './payment-subjects'
import { PaymentsRepository } from './payments.repository'
import { PaymentsService } from './payments.service'
import { WechatPayGateway } from './gateways/wechat/wechat-gateway'
import { signedWechatResponse, wechatConfig, wechatNotification, wechatSecret, wechatTrade } from './gateways/wechat/wechat-test-fixtures'
import { createPaymentNotifyRoutes } from './payments.routes'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `payments_test_${crypto.randomUUID().replaceAll('-', '')}`
const silent = { info: () => {}, warn: () => {}, error: () => {} }

/** A provider kept in memory: trades appear when "scanned", and every call is counted. */
class FakeProvider implements PaymentGateway<{ qrExpiresMinutes: number }, { privateKey: string; alipayPublicKey: string }> {
  readonly provider = 'alipay' as const
  readonly configSchema = z.object({ appId: z.string(), qrExpiresMinutes: z.number().default(15) })
  readonly secretSchema = z.object({ privateKey: z.string().min(1), alipayPublicKey: z.string().min(1) })
  trades = new Map<string, TradeState>()
  calls: { method: string; tradeNo: string }[] = []
  /** The next create times out the way a provider sometimes does: it may or may not have created the trade. */
  failNextCreate = false
  /** Holds every query until released, to line up concurrent callers. */
  queryGate: Promise<void> | undefined

  validateSecret(): void {}
  keyPreview(): string { return 'fake' }
  pay(tradeNo: string, amountMinor: number) {
    this.trades.set(tradeNo, { state: 'paid', providerTradeId: `T${tradeNo}`, paidAmountMinor: amountMinor, payer: 'b***@example.com', providerState: 'TRADE_SUCCESS' })
  }
  open(): GatewaySession {
    return {
      create: async trade => {
        this.calls.push({ method: 'create', tradeNo: trade.tradeNo })
        if (this.failNextCreate) { this.failNextCreate = false; throw new PaymentGatewayError('ALIPAY_NETWORK_ERROR', { retryable: true }) }
        return { checkout: { kind: 'qr', content: `qr://${trade.tradeNo}` } }
      },
      query: async tradeNo => {
        this.calls.push({ method: 'query', tradeNo })
        await this.queryGate
        return this.trades.get(tradeNo) ?? { state: 'waiting', exists: false }
      },
      withdraw: async (tradeNo): Promise<WithdrawOutcome> => {
        this.calls.push({ method: 'withdraw', tradeNo })
        const trade = this.trades.get(tradeNo)
        if (trade?.state === 'paid') return 'recheck'
        this.trades.set(tradeNo, { state: 'closed', providerState: 'TRADE_CLOSED' })
        return 'closed'
      },
      parseNotification: body => {
        const params = Object.fromEntries(new URLSearchParams(body))
        if (params.sign !== 'ok') throw new Error('bad signature')
        return { tradeNo: params.out_trade_no!, eventId: params.notify_id!, trade: this.trades.get(params.out_trade_no!) ?? { state: 'waiting', exists: true } }
      },
      acknowledge: ok => ok ? 'success' : 'fail',
      test: async () => undefined,
    }
  }
}

describe.skipIf(!databaseUrl)('payments and paid membership against PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let db: MinaDbClient
  let provider: FakeProvider
  let settings: GrowthSettingsService
  let methods: PaymentMethodsService
  let payments: PaymentsService
  let commerce: MembershipCommerceService
  let quota: QuotaService
  let methodId: string
  let now = Date.now()

  const adminActor: AuthActor = { accountId: 'admin_acc', userId: 'admin_acc_user', role: 'admin' }
  const buyer: AuthActor = { accountId: 'acc', userId: 'acc_user', role: 'user' }

  const build = () => {
    provider = new FakeProvider()
    const repository = new PaymentsRepository(db)
    const secretBox = new AesGcmSecretBox({ currentVersion: 1, keys: new Map([[1, new Uint8Array(32).fill(7)]]) })
    methods = new PaymentMethodsService(db, repository, new PaymentGatewayRegistry([provider as unknown as PaymentGateway]), secretBox, true)
    const subjects = new PaymentSubjectRegistry()
    payments = new PaymentsService(repository, methods, subjects, { logger: silent, now: () => now })
    const quotaRepository = new DrizzleQuotaRepository(db, () => settings.requireMembership())
    quota = new QuotaService(quotaRepository, () => settings.quotaActive(), { requireMembership: () => settings.requireMembership(), logger: silent })
    commerce = new MembershipCommerceService(db, payments, methods, settings, {
      ensureDefaultTier: () => quotaRepository.ensureDefaultTier(), forget: accountId => quota.forget(accountId), logger: silent, now: () => now,
    })
    subjects.register(MEMBERSHIP_ORDER_SUBJECT, commerce)
    return { repository, membership: new MembershipService(db, settings, () => quotaRepository.ensureDefaultTier()) }
  }
  let parts: ReturnType<typeof build>

  const useWechat = () => {
    const trades = new Map<string, Record<string, unknown>>()
    const gateway = new WechatPayGateway({ now: () => now, fetch: async (url, init) => {
      if (url.endsWith('/native')) {
        const body = JSON.parse(String(init.body))
        trades.set(body.out_trade_no, wechatTrade({ out_trade_no: body.out_trade_no, amount: body.amount, trade_state: 'NOTPAY' }))
        return signedWechatResponse({ code_url: 'weixin://wxpay/bizpayurl?pr=test' }, 200, now)
      }
      const tradeNo = new URL(url).pathname.split('/out-trade-no/')[1]!.split('/')[0]!
      const trade = trades.get(tradeNo)
      if (!trade) return signedWechatResponse({ code: 'ORDER_NOT_EXIST' }, 404, now)
      if (init.method === 'POST') {
        if (trade.trade_state === 'SUCCESS') return signedWechatResponse({ code: 'ORDERPAID' }, 403, now)
        trades.set(tradeNo, { ...trade, trade_state: 'CLOSED' })
        return signedWechatResponse({}, 204, now)
      }
      return signedWechatResponse(trade, 200, now)
    } })
    const repository = new PaymentsRepository(db)
    const secretBox = new AesGcmSecretBox({ currentVersion: 1, keys: new Map([[1, new Uint8Array(32).fill(7)]]) })
    methods = new PaymentMethodsService(db, repository, new PaymentGatewayRegistry([gateway]), secretBox, true)
    const subjects = new PaymentSubjectRegistry()
    payments = new PaymentsService(repository, methods, subjects, { logger: silent, now: () => now })
    commerce = new MembershipCommerceService(db, payments, methods, settings, {
      ensureDefaultTier: () => new DrizzleQuotaRepository(db).ensureDefaultTier(), forget: () => {}, logger: silent, now: () => now,
    })
    subjects.register(MEMBERSHIP_ORDER_SUBJECT, commerce)
    return { trades, routes: createPaymentNotifyRoutes(payments) }
  }

  const wechatMethod = async () => {
    const method = await methods.create(adminActor, { provider: 'wechat_pay', name: '微信支付', environment: 'production', config: wechatConfig, secret: wechatSecret })
    await methods.setEnabled(adminActor, method.id, { enabled: true, expectedRevision: method.revision })
    return method
  }

  test('WeChat credentials are sealed, masked on read, retained on updates, and available at checkout', async () => {
    useWechat()
    const method = await wechatMethod()
    expect(method).not.toHaveProperty('secret')
    expect(method.config).toHaveProperty('mchId', wechatConfig.mchId)
    const raw = await client`select secret from payment_methods where id = ${method.id}`
    expect(JSON.stringify(raw)).not.toContain('BEGIN PRIVATE KEY')
    expect(JSON.stringify(raw)).not.toContain(wechatSecret.apiV3Key)
    const updated = await methods.update(adminActor, method.id, { expectedRevision: 2, method: { provider: 'wechat_pay', name: '微信扫码', environment: 'production', config: wechatConfig, secret: {} } })
    expect(updated.secrets).toMatchObject({ merchantPrivateKey: true, apiV3Key: true, platformPublicKey: true, platformKeyId: true })
    expect(await methods.test(adminActor, method.id)).toHaveProperty('ok', true)
    expect(await methods.checkoutMethods()).toContainEqual({ id: method.id, name: '微信扫码', provider: 'wechat_pay' })
  })

  test('WeChat raw HTTP callbacks, duplicate notifications and concurrent query fulfil a membership exactly once', async () => {
    const wx = useWechat()
    // Two methods share credentials; routing must reach the method pinned to the order.
    await wechatMethod()
    const method = await wechatMethod()
    const pro = await tierWithPlans('微信会员', 1, { image: 100 }, [{ durationDays: 30, priceMinor: 3990 }])
    const order = await commerce.createOrder(buyer, { planId: pro.plans[0]!.id, methodId: method.id })
    const payment = await paymentOf(order.id)
    const trade = wechatTrade({ out_trade_no: payment.trade_no, success_time: new Date(now).toISOString() })
    wx.trades.set(payment.trade_no, trade)
    const notification = wechatNotification(trade, {}, now)
    const send = () => wx.routes.request('/wechat_pay', { method: 'POST', body: notification.body, headers: { ...notification.headers, 'content-type': 'application/json' } })
    const [first, repeat] = await Promise.all([send(), send(), payments.sync(payment.id)])
    expect(first.status).toBe(200)
    expect(await first.text()).toBe('')
    expect(repeat.status).toBe(200)
    expect((await commerce.order('acc', order.id, false)).status).toBe('paid')
    expect(await periodsOf()).toHaveLength(1)
    const events = await client`select kind from payment_events where payment_id = ${payment.id}`
    expect(events.filter(event => event.kind === 'succeeded')).toHaveLength(1)
    expect(events.filter(event => event.kind === 'notified')).toHaveLength(1)
  })

  test('WeChat forged, foreign-merchant and amount-mismatched callbacks never grant membership; expiry closes the remote order', async () => {
    const wx = useWechat()
    const method = await wechatMethod()
    const pro = await tierWithPlans('微信会员', 1, { image: 100 }, [{ durationDays: 30, priceMinor: 3990 }])
    const order = await commerce.createOrder(buyer, { planId: pro.plans[0]!.id, methodId: method.id })
    const payment = await paymentOf(order.id)
    const trade = wechatTrade({ out_trade_no: payment.trade_no, success_time: new Date(now).toISOString() })
    const valid = wechatNotification(trade, {}, now)
    const forged = await wx.routes.request('/wechat_pay', { method: 'POST', body: valid.body, headers: { ...valid.headers, 'wechatpay-signature': 'forged' } })
    expect(forged.status).toBe(400)
    expect(await forged.json()).toHaveProperty('code', 'FAIL')
    const foreign = wechatNotification({ ...trade, mchid: 'other' }, {}, now)
    expect((await payments.notify('wechat_pay', foreign.body, foreign.headers)).status).toBe(400)
    const wrongAmount = wechatNotification({ ...trade, amount: { total: 1, currency: 'CNY' } }, {}, now)
    await payments.notify('wechat_pay', wrongAmount.body, wrongAmount.headers)
    expect(await periodsOf()).toHaveLength(0)
    expect((await paymentOf(order.id)).status).toBe('pending')
    now += 16 * 60_000
    await client`update payments set next_check_at = now() - interval '1 second' where id = ${payment.id}`
    await payments.advance()
    expect(wx.trades.get(payment.trade_no)?.trade_state).toBe('CLOSED')
    expect((await paymentOf(order.id)).status).toBe('closed')
  })

  const setting = (key: string, config: unknown) => settings.applyRows([{ key, config, revision: Date.now(), updatedAt: new Date().toISOString() }])
  const account = async (id: string) => {
    await client.unsafe(`insert into users (id, username) values ('${id}_user', '${id}')`)
    await client.unsafe(`insert into accounts (id, owner_user_id, name, storage_root_prefix) values ('${id}', '${id}_user', '${id}', 'users/${id}')`)
  }
  const tierWithPlans = async (name: string, rank: number, limits: { image: number | null }, plans: { durationDays: number; priceMinor: number }[]) => {
    const tier = await parts.membership.create(adminActor, { name, windowHours: 5, imageLimit: limits.image, videoLimit: null, tokenLimit: null,
      plans: plans.map(plan => ({ ...plan, listPriceMinor: null, enabled: true })) })
    await client`update membership_tiers set rank = ${rank} where id = ${tier.id}`
    return tier
  }
  const accountRow = async (id = 'acc') => (await client<{ membership_tier_id: string | null; membership_expires_at: Date | null; membership_source: string | null }[]>`
    select membership_tier_id, membership_expires_at, membership_source from accounts where id = ${id}`)[0]!
  const periodsOf = (id = 'acc') => client<{ source: string; tier_id: string; superseded_at: Date | null; paid_minor: string; carried_minor: string }[]>`
    select source, tier_id, superseded_at, paid_minor::text, carried_minor::text from membership_periods where account_id = ${id} order by created_at`.then(rows => [...rows])
  const paymentOf = async (orderId: string) => (await client<{ id: string; trade_no: string; status: string; close_reason: string | null; amount_minor: string }[]>`
    select id, trade_no, status, close_reason, amount_minor::text from payments where subject_id = ${orderId} order by created_at desc`)[0]!

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!))
    scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 12, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['users', 'accounts', 'membership_tiers', 'membership_plans', 'membership_orders', 'membership_periods',
      'payment_methods', 'payments', 'payment_events', 'account_quota_usage', 'quota_grants', 'invitations', 'system_settings', 'auth_events'])
    db = drizzle({ client }) as MinaDbClient
  })

  afterAll(async () => {
    await client?.end()
    await admin?.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
    await admin?.end()
  })

  beforeEach(async () => {
    await client.unsafe(`truncate payment_events, payments, payment_methods, membership_periods, membership_orders, membership_plans,
      account_quota_usage, quota_grants, invitations, auth_events, system_settings, accounts, users, membership_tiers cascade`)
    now = Date.now()
    settings = new GrowthSettingsService(db, { onActivate: async tx => { await commerce.startTrials(tx) } })
    // The stored revision, so a later save in a test applies over it.
    settings.applyRows([{ key: 'growth.enabled', config: { enabled: true }, revision: 1, updatedAt: new Date().toISOString() }])
    parts = build()
    await account('admin_acc')
    await client`insert into system_settings (key, config, revision) values ('growth.enabled', ${JSON.stringify({ enabled: true })}::jsonb, 1)`
    await account('acc')
    const method = await methods.create(adminActor, { provider: 'alipay', name: '支付宝', environment: 'sandbox',
      config: { appId: '2021000000000001', qrExpiresMinutes: 15 }, secret: { privateKey: 'k'.repeat(80), alipayPublicKey: 'p'.repeat(80) } })
    await methods.setEnabled(adminActor, method.id, { enabled: true, expectedRevision: method.revision })
    methodId = method.id
  })

  test('checkout opens one order with a code; paying it grants the membership once, whichever path reports it first', async () => {
    const pro = await tierWithPlans('专业版', 1, { image: 100 }, [{ durationDays: 30, priceMinor: 3990 }])
    const order = await commerce.createOrder(buyer, { planId: pro.plans[0]!.id, methodId })
    expect(order).toMatchObject({ status: 'pending', amountMinor: 3990, payment: { status: 'pending', checkout: { kind: 'qr' } } })
    const payment = await paymentOf(order.id)
    provider.pay(payment.trade_no, 3990)

    // The notification, the payer's polling and the scheduler all learn it at the same moment.
    let release!: () => void
    provider.queryGate = new Promise(resolve => { release = resolve })
    await client`update payments set next_check_at = now() - interval '1 second'`
    const racing = Promise.all([
      payments.notify('alipay', new URLSearchParams({ out_trade_no: payment.trade_no, notify_id: 'n1', sign: 'ok' }).toString()),
      payments.notify('alipay', new URLSearchParams({ out_trade_no: payment.trade_no, notify_id: 'n1', sign: 'ok' }).toString()),
      commerce.order('acc', order.id, true),
      payments.advance(),
    ])
    await Bun.sleep(50)
    release()
    const [first, repeat] = await racing
    expect(first).toEqual({ status: 200, body: 'success' })
    expect(repeat).toEqual({ status: 200, body: 'success' })

    expect((await commerce.order('acc', order.id, false))).toMatchObject({ status: 'paid', payment: { status: 'succeeded' } })
    expect(await periodsOf()).toEqual([expect.objectContaining({ source: 'purchase', tier_id: pro.id, paid_minor: '3990' })])
    expect(await accountRow()).toMatchObject({ membership_tier_id: pro.id, membership_source: 'purchase' })
    const events = await client<{ kind: string }[]>`select kind from payment_events where payment_id = ${payment.id}`
    expect(events.filter(event => event.kind === 'succeeded')).toHaveLength(1)
    // The same notification id is journalled once.
    expect(events.filter(event => event.kind === 'notified')).toHaveLength(1)
  })

  test('a refused notification signature is answered "fail" and changes nothing', async () => {
    const pro = await tierWithPlans('专业版', 1, { image: 100 }, [{ durationDays: 30, priceMinor: 3990 }])
    const order = await commerce.createOrder(buyer, { planId: pro.plans[0]!.id, methodId })
    const payment = await paymentOf(order.id)
    provider.pay(payment.trade_no, 3990)
    expect(await payments.notify('alipay', new URLSearchParams({ out_trade_no: payment.trade_no, sign: 'forged' }).toString())).toEqual({ status: 400, body: 'fail' })
    expect((await paymentOf(order.id)).status).toBe('pending')
  })

  test('a paid amount other than the one asked for is never settled', async () => {
    const pro = await tierWithPlans('专业版', 1, { image: 100 }, [{ durationDays: 30, priceMinor: 3990 }])
    const order = await commerce.createOrder(buyer, { planId: pro.plans[0]!.id, methodId })
    const payment = await paymentOf(order.id)
    provider.pay(payment.trade_no, 1)
    await commerce.order('acc', order.id, true)
    expect((await paymentOf(order.id)).status).toBe('pending')
    expect(await periodsOf()).toEqual([])
  })

  test('a repeated checkout reuses the open order; another plan supersedes it and withdraws its code', async () => {
    const pro = await tierWithPlans('专业版', 1, { image: 100 }, [{ durationDays: 30, priceMinor: 3990 }, { durationDays: 365, priceMinor: 39900 }])
    const first = await commerce.createOrder(buyer, { planId: pro.plans[0]!.id, methodId })
    const again = await Promise.all([
      commerce.createOrder(buyer, { planId: pro.plans[0]!.id, methodId }),
      commerce.createOrder(buyer, { planId: pro.plans[0]!.id, methodId }),
    ])
    expect(again.map(order => order.id)).toEqual([first.id, first.id])
    expect(provider.calls.filter(call => call.method === 'create')).toHaveLength(1)

    const yearly = await commerce.createOrder(buyer, { planId: pro.plans[1]!.id, methodId })
    expect(yearly.id).not.toBe(first.id)
    expect((await commerce.order('acc', first.id, false)).status).toBe('cancelled')
    await payments.advance()
    expect(await paymentOf(first.id)).toMatchObject({ status: 'closed', close_reason: 'superseded' })
    expect(provider.calls.some(call => call.method === 'withdraw')).toBe(true)
  })

  test('a checkout that timed out is retried with a fresh code, and the lost one is withdrawn', async () => {
    const pro = await tierWithPlans('专业版', 1, { image: 100 }, [{ durationDays: 30, priceMinor: 3990 }])
    provider.failNextCreate = true
    await expect(commerce.createOrder(buyer, { planId: pro.plans[0]!.id, methodId })).rejects.toMatchObject({ status: 502, code: 'PAYMENT_CREATE_FAILED' })
    const retry = await commerce.createOrder(buyer, { planId: pro.plans[0]!.id, methodId })
    expect(retry.payment).toMatchObject({ status: 'pending', checkout: { kind: 'qr' } })
    const rows = await client<{ status: string; close_requested_at: Date | null }[]>`select status, close_requested_at from payments order by created_at`
    expect(rows.map(row => [row.status, row.close_requested_at !== null])).toEqual([['creating', true], ['pending', false]])
    // The lost attempt is withdrawn once it is old enough to be sure its request ended.
    now += 3 * 60_000
    await client`update payments set created_at = created_at - interval '3 minutes', next_check_at = now() - interval '1 second' where status = 'creating'`
    await payments.advance()
    expect((await client<{ status: string }[]>`select status from payments order by created_at`).map(row => row.status)).toEqual(['closed', 'pending'])
  })

  test('two replicas claiming at once never check one payment twice', async () => {
    const pro = await tierWithPlans('专业版', 1, { image: 100 }, [{ durationDays: 30, priceMinor: 3990 }])
    for (let index = 0; index < 6; index++) {
      await account(`buyer${index}`)
      await commerce.createOrder({ accountId: `buyer${index}`, userId: `buyer${index}_user`, role: 'user' }, { planId: pro.plans[0]!.id, methodId })
    }
    await client`update payments set next_check_at = now() - interval '1 second'`
    provider.calls = []
    // Three scheduler passes at once stand in for three replicas: claims are decided in PostgreSQL.
    await Promise.all([payments.advance(), payments.advance(), payments.advance()])
    const queried = provider.calls.filter(call => call.method === 'query').map(call => call.tradeNo)
    expect(new Set(queried).size).toBe(queried.length)
    expect(queried).toHaveLength(6)
  })

  test('the payer\'s polling reaches the provider at most once per interval, however many tabs ask', async () => {
    const pro = await tierWithPlans('专业版', 1, { image: 100 }, [{ durationDays: 30, priceMinor: 3990 }])
    const order = await commerce.createOrder(buyer, { planId: pro.plans[0]!.id, methodId })
    provider.calls = []
    await Promise.all(Array.from({ length: 8 }, () => commerce.order('acc', order.id, true)))
    expect(provider.calls.filter(call => call.method === 'query')).toHaveLength(1)
  })

  test('an unpaid code is withdrawn after it expires, and a payment arriving later is still honoured', async () => {
    const pro = await tierWithPlans('专业版', 1, { image: 100 }, [{ durationDays: 30, priceMinor: 3990 }])
    const order = await commerce.createOrder(buyer, { planId: pro.plans[0]!.id, methodId })
    const payment = await paymentOf(order.id)
    now += 16 * 60_000
    await client`update payments set next_check_at = now() - interval '1 second'`
    await payments.advance()
    expect(await paymentOf(order.id)).toMatchObject({ status: 'closed', close_reason: 'expired' })
    expect((await commerce.order('acc', order.id, false)).status).toBe('expired')

    // The payer had scanned in the last second; the provider reports it afterwards.
    provider.pay(payment.trade_no, 3990)
    await payments.notify('alipay', new URLSearchParams({ out_trade_no: payment.trade_no, notify_id: 'late', sign: 'ok' }).toString())
    expect((await commerce.order('acc', order.id, false)).status).toBe('paid')
    expect(await accountRow()).toMatchObject({ membership_tier_id: pro.id })
  })

  test('cancelling closes the order now and withdraws the code on the next pass', async () => {
    const pro = await tierWithPlans('专业版', 1, { image: 100 }, [{ durationDays: 30, priceMinor: 3990 }])
    const order = await commerce.createOrder(buyer, { planId: pro.plans[0]!.id, methodId })
    expect((await commerce.cancelOrder('acc', order.id)).status).toBe('cancelled')
    await payments.advance()
    expect(await paymentOf(order.id)).toMatchObject({ status: 'closed', close_reason: 'cancelled' })
  })

  test('renewing extends, switching tiers converts what is left, and the catalogue previews both', async () => {
    const pro = await tierWithPlans('专业版', 1, { image: 100 }, [{ durationDays: 30, priceMinor: 3000 }])
    const max = await tierWithPlans('旗舰版', 2, { image: null }, [{ durationDays: 30, priceMinor: 9000 }])
    const buy = async (planId: string) => {
      const order = await commerce.createOrder(buyer, { planId, methodId })
      provider.pay((await paymentOf(order.id)).trade_no, order.amountMinor)
      await commerce.order('acc', order.id, true)
      return commerce.order('acc', order.id, false)
    }
    const first = await buy(pro.plans[0]!.id)
    const catalog = await commerce.catalog('acc')
    expect(catalog.tiers.find(tier => tier.id === pro.id)).toMatchObject({ current: true, plans: [{ outcome: { kind: 'extend' } }] })
    expect(catalog.tiers.find(tier => tier.id === max.id)?.plans[0]?.outcome).toMatchObject({ kind: 'switch', carriedDays: 10 })
    const renewal = await buy(pro.plans[0]!.id)
    expect(Date.parse(renewal.membershipEndsAt!) - Date.parse(first.membershipEndsAt!)).toBe(30 * 86_400_000)

    // Two paid months of ¥30 are ¥60 of value: twenty days of the ¥90 tier, on top of its own thirty.
    const upgraded = await buy(max.plans[0]!.id)
    const days = Math.round((Date.parse(upgraded.membershipEndsAt!) - now) / 86_400_000)
    expect(days).toBeGreaterThanOrEqual(49)
    expect(days).toBeLessThanOrEqual(50)
    const periods = await periodsOf()
    expect(periods.filter(period => period.superseded_at === null)).toEqual([expect.objectContaining({ tier_id: max.id })])
    expect(await accountRow()).toMatchObject({ membership_tier_id: max.id, membership_source: 'purchase' })
  })

  test('switching growth on starts a trial for each account without a membership, however long ago it signed up; once per account', async () => {
    const pro = await tierWithPlans('专业版', 1, { image: 100 }, [{ durationDays: 30, priceMinor: 3000 }])
    const revision = async () => (await client<{ revision: number }[]>`select revision from system_settings where key = 'growth.enabled'`)[0]!.revision
    await settings.saveSwitch(adminActor, { enabled: false, expectedRevision: await revision() })

    // Signed up a year ago while growth was off: no trial then.
    await account('veteran')
    await client`update accounts set created_at = now() - interval '365 days' where id = 'veteran'`
    await commerce.grantTrial('veteran')
    expect(await periodsOf('veteran')).toEqual([])
    // A permanent membership is left alone; an account that already had its trial gets no second one.
    await parts.membership.assign(adminActor, 'acc_user', { tierId: pro.id, expiresAt: null })
    await account('tried')
    await client`insert into membership_periods (id, account_id, tier_id, tier_name, source, starts_at, ends_at)
      values ('mper_old', 'tried', ${pro.id}, '专业版', 'trial', now() - interval '20 days', now() - interval '17 days')`
    expect((await settings.membershipAccessView(adminActor)).stats).toMatchObject({ withoutMembership: 3, trialEligible: 2 })

    await settings.saveSwitch(adminActor, { enabled: true, expectedRevision: await revision() })
    const veteran = await accountRow('veteran')
    expect(veteran.membership_source).toBe('trial')
    expect(Math.round((new Date(veteran.membership_expires_at!).getTime() - Date.now()) / 86_400_000)).toBe(3)
    expect(await accountRow('admin_acc')).toMatchObject({ membership_source: 'trial' })
    expect(await accountRow('acc')).toMatchObject({ membership_tier_id: pro.id, membership_expires_at: null, membership_source: 'admin' })
    expect(await accountRow('tried')).toMatchObject({ membership_tier_id: null })
    expect(await quota.consumeTask('veteran', 'image')).toMatchObject({ bucket: 'window' })
    await expect(quota.consumeTask('tried', 'image')).rejects.toMatchObject({ status: 402, code: 'MEMBERSHIP_REQUIRED' })

    // Off and on again: nobody starts over.
    await settings.saveSwitch(adminActor, { enabled: false, expectedRevision: await revision() })
    await settings.saveSwitch(adminActor, { enabled: true, expectedRevision: await revision() })
    expect((await periodsOf('veteran')).length).toBe(1)
    expect((await settings.membershipAccessView(adminActor)).stats.trialEligible).toBe(0)
    // A sign-up while growth is on starts its own trial; a second call changes nothing.
    await account('fresh')
    await commerce.grantTrial('fresh')
    await commerce.grantTrial('fresh')
    expect((await periodsOf('fresh')).map(period => period.source)).toEqual(['trial'])
  })

  test('a trial starts at sign-up; once a membership is required, an account without one cannot use its own keys', async () => {
    await tierWithPlans('专业版', 1, { image: 100 }, [{ durationDays: 30, priceMinor: 3000 }])
    setting('growth.membership-access', { trial: { enabled: true, days: 3, tierId: null }, requireMembership: true })
    await account('newbie')
    await commerce.grantTrial('newbie')
    const trial = await accountRow('newbie')
    expect(trial.membership_source).toBe('trial')
    expect(Math.round((new Date(trial.membership_expires_at!).getTime() - Date.now()) / 86_400_000)).toBe(3)
    expect(await quota.consumeTask('newbie', 'image')).toMatchObject({ bucket: 'window' })
    expect((await quota.membership('newbie')).access).toBe('trial')

    // The trial ran out: no default tier to fall back on, and rewards do not stand in for it.
    await client`update accounts set membership_expires_at = now() - interval '1 second' where id = 'newbie'`
    await client`insert into quota_grants (id, account_id, source, image_granted, image_remaining, video_granted, video_remaining, token_granted, token_remaining)
      values ('g1', 'newbie', 'invite_invitee', 5, 5, 0, 0, 0, 0)`
    quota.forget('newbie')
    await expect(quota.consumeTask('newbie', 'image')).rejects.toMatchObject({ status: 402, code: 'MEMBERSHIP_REQUIRED' })
    await expect(quota.assertTokens('newbie')).rejects.toMatchObject({ code: 'MEMBERSHIP_REQUIRED' })
    expect(await quota.membership('newbie')).toMatchObject({ access: 'none', requireMembership: true, meters: [] })

    // Not required: the same account falls back to the default tier as before.
    setting('growth.membership-access', { trial: { enabled: true, days: 3, tierId: null }, requireMembership: false })
    quota.forget('newbie')
    expect(await quota.consumeTask('newbie', 'image')).toMatchObject({ bucket: 'window' })
  })

  test('an administrator\'s assignment replaces the current membership and is kept in its history', async () => {
    const pro = await tierWithPlans('专业版', 1, { image: 100 }, [{ durationDays: 30, priceMinor: 3000 }])
    await commerce.grantTrial('acc')
    await parts.membership.assign(adminActor, 'acc_user', { tierId: pro.id, expiresAt: null })
    expect(await accountRow()).toMatchObject({ membership_tier_id: pro.id, membership_expires_at: null, membership_source: 'admin' })
    expect((await periodsOf()).map(period => [period.source, period.superseded_at === null])).toEqual([['trial', false], ['admin', true]])
    // A permanent membership of the tier is not for sale to its holder.
    await expect(commerce.createOrder(buyer, { planId: pro.plans[0]!.id, methodId })).rejects.toMatchObject({ code: 'MEMBERSHIP_PLAN_PERMANENT' })
    await parts.membership.assign(adminActor, 'acc_user', { tierId: null, expiresAt: null })
    expect(await accountRow()).toMatchObject({ membership_tier_id: null, membership_source: null })
  })

  test('plans are saved with their tier, durations can be swapped, and orders keep their snapshot', async () => {
    const pro = await tierWithPlans('专业版', 1, { image: 100 }, [{ durationDays: 30, priceMinor: 3000 }, { durationDays: 90, priceMinor: 8000 }])
    const order = await commerce.createOrder(buyer, { planId: pro.plans[0]!.id, methodId })
    const [monthly, quarterly] = pro.plans
    const saved = await parts.membership.update(adminActor, pro.id, { name: '专业版', windowHours: 5, imageLimit: 100, videoLimit: null, tokenLimit: null,
      plans: [{ id: monthly!.id, durationDays: 90, priceMinor: 7000, listPriceMinor: 9000, enabled: true }, { id: quarterly!.id, durationDays: 30, priceMinor: 2500, enabled: false }] })
    expect(saved.plans.map(plan => [plan.durationDays, plan.priceMinor, plan.enabled])).toEqual([[30, 2500, false], [90, 7000, true]])
    expect(await commerce.order('acc', order.id, false)).toMatchObject({ durationDays: 30, amountMinor: 3000 })
    await expect(commerce.createOrder(buyer, { planId: quarterly!.id, methodId })).rejects.toMatchObject({ code: 'MEMBERSHIP_PLAN_NOT_FOUND' })
  })
})
