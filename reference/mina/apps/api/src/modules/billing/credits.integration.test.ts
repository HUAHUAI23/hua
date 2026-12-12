import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { z } from 'zod'

import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { AesGcmSecretBox } from '../../lib/crypto/secret-box'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import type { AuthActor } from '../accounts/auth-context'
import { GrowthSettingsService } from '../growth/growth-settings.service'
import { MembershipCommerceService } from '../growth/membership-commerce.service'
import { MembershipService } from '../growth/membership.service'
import { DrizzleQuotaRepository } from '../growth/quota.drizzle-repository'
import { PaymentGatewayRegistry, type GatewaySession, type PaymentGateway, type TradeState } from '../payments/payment-gateway'
import { PaymentMethodsService } from '../payments/payment-methods.service'
import { PaymentSubjectRegistry } from '../payments/payment-subjects'
import { PaymentsRepository } from '../payments/payments.repository'
import { PaymentsService } from '../payments/payments.service'
import { mutateBalanceInTransaction } from './billing.drizzle-repository'
import { CREDIT_TOP_UP_SUBJECT, CreditTopUpService } from './credit-top-up.service'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `credits_test_${crypto.randomUUID().replaceAll('-', '')}`
const silent = { info: () => {}, warn: () => {}, error: () => {} }

/** A provider kept in memory: a trade is paid when the test says so. */
class FakeProvider implements PaymentGateway<{ qrExpiresMinutes: number }, { privateKey: string; alipayPublicKey: string }> {
  readonly provider = 'alipay' as const
  readonly configSchema = z.object({ appId: z.string(), qrExpiresMinutes: z.number().default(15) })
  readonly secretSchema = z.object({ privateKey: z.string().min(1), alipayPublicKey: z.string().min(1) })
  trades = new Map<string, TradeState>()
  validateSecret(): void {}
  keyPreview(): string { return 'fake' }
  pay(tradeNo: string, amountMinor: number) {
    this.trades.set(tradeNo, { state: 'paid', providerTradeId: `T${tradeNo}`, paidAmountMinor: amountMinor, payer: 'b***@example.com', providerState: 'TRADE_SUCCESS' })
  }
  open(): GatewaySession {
    return {
      create: async trade => ({ checkout: { kind: 'qr', content: `qr://${trade.tradeNo}` } }),
      query: async tradeNo => this.trades.get(tradeNo) ?? { state: 'waiting', exists: false },
      withdraw: async () => 'closed',
      parseNotification: () => { throw new Error('unused') },
      acknowledge: ok => ok ? 'success' : 'fail',
      test: async () => undefined,
    }
  }
}

describe.skipIf(!databaseUrl)('credits: top-ups and credit-paid memberships against PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let db: MinaDbClient
  let provider: FakeProvider
  let payments: PaymentsService
  let topUps: CreditTopUpService
  let commerce: MembershipCommerceService
  let membership: MembershipService
  let methodId: string
  let marketOn = true
  const adminActor: AuthActor = { accountId: 'admin_acc', userId: 'admin_acc_user', role: 'admin' }
  const buyer: AuthActor = { accountId: 'acc', userId: 'acc_user', role: 'user' }
  const balance = async (id = buyer.accountId) => Number((await client<{ b: string }[]>`select credit_balance as b from accounts where id = ${id}`)[0]!.b)

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!))
    scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 8, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['users', 'accounts', 'billing_holds', 'billing_transactions', 'billing_top_ups', 'membership_tiers', 'membership_plans',
      'membership_orders', 'membership_periods', 'payment_methods', 'payments', 'payment_events', 'account_quota_usage', 'quota_grants', 'invitations', 'system_settings', 'auth_events'])
    db = drizzle({ client }) as unknown as MinaDbClient
    for (const id of ['admin_acc', 'acc']) {
      await client.unsafe(`insert into users (id, username) values ('${id}_user', '${id}')`)
      await client.unsafe(`insert into accounts (id, owner_user_id, name, storage_root_prefix) values ('${id}', '${id}_user', '${id}', 'users/${id}')`)
    }
    provider = new FakeProvider()
    const repository = new PaymentsRepository(db)
    const secretBox = new AesGcmSecretBox({ currentVersion: 1, keys: new Map([[1, new Uint8Array(32).fill(7)]]) })
    const methods = new PaymentMethodsService(db, repository, new PaymentGatewayRegistry([provider as unknown as PaymentGateway]), secretBox, true)
    const subjects = new PaymentSubjectRegistry()
    payments = new PaymentsService(repository, methods, subjects, { logger: silent })
    topUps = new CreditTopUpService(db, payments, methods, { platformAiEnabled: async () => false, marketEnabled: () => marketOn })
    subjects.register(CREDIT_TOP_UP_SUBJECT, topUps)
    const settings = new GrowthSettingsService(db)
    settings.applyRows([{ key: 'growth.enabled', config: { enabled: true }, revision: 1, updatedAt: new Date().toISOString() }])
    const quotaRepository = new DrizzleQuotaRepository(db, () => settings.requireMembership())
    commerce = new MembershipCommerceService(db, payments, methods, settings, {
      ensureDefaultTier: () => quotaRepository.ensureDefaultTier(), forget: () => {}, logger: silent,
      creditsAccess: accountId => topUps.creditsAccess(accountId),
    })
    membership = new MembershipService(db, settings, () => quotaRepository.ensureDefaultTier())
    const method = await methods.create(adminActor, { provider: 'alipay', name: '支付宝', environment: 'production', config: { appId: '2021000000000000', qrExpiresMinutes: 15 }, secret: { privateKey: 'k'.repeat(80), alipayPublicKey: 'p'.repeat(80) } })
    await methods.setEnabled(adminActor, method.id, { enabled: true, expectedRevision: method.revision })
    methodId = method.id
  }, 60_000)

  afterAll(async () => {
    await client?.end()
    await admin?.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
    await admin?.end()
  })

  test('a paid top-up credits the pack and its bonus exactly once', async () => {
    const catalog = await topUps.catalog(buyer.accountId)
    expect(catalog.enabled).toBe(true)
    const pack = catalog.packs.find(item => item.bonusCredits > 0)!
    const order = await topUps.createOrder(buyer, { packId: pack.id, methodId })
    expect(order.payment?.checkout?.kind).toBe('qr')
    // A repeated checkout of the same pack hands back the open order.
    expect((await topUps.createOrder(buyer, { packId: pack.id, methodId })).id).toBe(order.id)
    provider.pay(order.payment!.tradeNo, pack.amountMinor)
    await Promise.all([payments.sync(order.payment!.id), payments.sync(order.payment!.id)])
    const paid = await topUps.order(buyer.accountId, order.id, true)
    expect(paid.status).toBe('succeeded')
    expect(await balance()).toBe(pack.credits + pack.bonusCredits)
    const [rows] = await client<{ count: number }[]>`select count(*)::int as count from billing_transactions where account_id = 'acc' and type = 'top_up'`
    expect(rows!.count).toBe(1)
  })

  test('with the market and platform AI off, credits cannot be bought; a balance still shows them', async () => {
    marketOn = false
    try {
      await expect(topUps.createOrder(buyer, { packId: 'pack-10', methodId })).rejects.toMatchObject({ code: 'CREDIT_TOP_UP_UNAVAILABLE' })
      expect(await topUps.creditsAccess(buyer.accountId)).toMatchObject({ visible: true, purchasable: false })
      expect(await topUps.creditsAccess(adminActor.accountId)).toMatchObject({ visible: false, purchasable: false })
    } finally {
      marketOn = true
    }
  })

  test('credits buy a membership in one transaction; too few credits buy nothing', async () => {
    const tier = await membership.create(adminActor, { name: '积分会员', windowHours: 5, imageLimit: 10, videoLimit: null, tokenLimit: null,
      plans: [{ durationDays: 30, priceMinor: 3990, listPriceMinor: null, creditPrice: 50, enabled: true }] })
    const planId = tier.plans[0]!.id
    expect(tier.plans[0]!.creditPrice).toBe(50)
    const catalog = await commerce.catalog(buyer.accountId)
    expect(catalog.credits?.enabled).toBe(true)

    const before = await balance()
    const order = await commerce.createOrder(buyer, { planId, payWith: 'credits' })
    expect(order).toMatchObject({ status: 'paid', paymentKind: 'credits', creditAmount: 50 })
    expect(await balance()).toBe(before - 50)
    const [account] = await client<{ tier: string | null }[]>`select membership_tier_id as tier from accounts where id = 'acc'`
    expect(account!.tier).toBe(tier.id)

    await client`update accounts set credit_balance = 10 where id = 'acc'`
    await expect(commerce.createOrder(buyer, { planId, payWith: 'credits' })).rejects.toMatchObject({ code: 'CREDITS_INSUFFICIENT' })
    const [periods] = await client<{ count: number }[]>`select count(*)::int as count from membership_periods where account_id = 'acc' and source = 'purchase'`
    expect(periods!.count).toBe(1)
    expect(await balance()).toBe(10)
  })

  test('the balance helper never lets a debit go below zero', async () => {
    await client`update accounts set credit_balance = 1 where id = 'acc'`
    await expect(db.transaction(tx => mutateBalanceInTransaction(tx, {
      id: 'btx_x', accountId: 'acc', amount: -2, currency: 'credit', description: 'x', idempotencyKey: 'x', sourceType: 'system', type: 'admin_adjustment', timestamp: new Date().toISOString(),
    }))).rejects.toThrow('Insufficient')
  })
})
