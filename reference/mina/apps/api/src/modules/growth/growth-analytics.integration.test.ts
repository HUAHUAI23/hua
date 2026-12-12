import '../../config/load-env'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { GrowthMemberQuerySchema } from '@mina/contracts/modules/growth'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { upgradeGrowthAnalytics } from '../../db/upgrade-growth-analytics'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleGrowthAnalyticsRepository } from './growth-analytics.drizzle-repository'
import { MembershipCommerceService } from './membership-commerce.service'
import type { PaymentsService } from '../payments/payments.service'
import type { PaymentMethodsService } from '../payments/payment-methods.service'
import type { GrowthSettingsService } from './growth-settings.service'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `growth_analytics_test_${crypto.randomUUID().replaceAll('-', '')}`
const asOf = '2026-10-16T12:00:00.000Z'
const window = { from: '2026-10-10', to: '2026-10-16', asOf, environment: 'production' as const }

describe.skipIf(!databaseUrl)('growth analytics against PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let repository: DrizzleGrowthAnalyticsRepository

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!))
    scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 1, prepare: false, onnotice: () => {} })
    // The upgrade test also indexes top-ups and model calls, so their tables exist here too.
    await createSchemaTables(client, ['users', 'accounts', 'membership_tiers', 'membership_plans', 'membership_orders', 'membership_periods', 'payments', 'payment_methods', 'billing_top_ups', 'agent_llm_calls'])
    repository = new DrizzleGrowthAnalyticsRepository(drizzle({ client }) as MinaDbClient)
  })
  afterAll(async () => {
    await client?.end()
    await admin?.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
    await admin?.end()
  })
  beforeEach(async () => {
    await client`truncate membership_periods, membership_orders, payments, payment_methods, accounts, users, membership_plans, membership_tiers cascade`
    await client`insert into membership_tiers (id, name, window_hours, is_default) values ('pro', 'Professional', 5, false), ('default', 'Basic', 5, true)`
    await client`insert into payment_methods (id, provider, name, environment, config) values ('prod', 'alipay', 'Alipay', 'production', '{}'), ('sandbox', 'alipay', 'Test Alipay', 'sandbox', '{}')`
  })
  const account = async (id: string, expires: string | null = null, source = 'purchase', tierId: string | null = 'pro') => {
    await client`insert into users (id, username, display_name) values (${`u_${id}`}, ${id}, ${id})`
    await client`insert into accounts (id, owner_user_id, name, storage_root_prefix, membership_tier_id, membership_expires_at, membership_source)
      values (${id}, ${`u_${id}`}, ${id}, ${`users/${id}`}, ${tierId}, ${expires}, ${source})`
  }
  const order = async (id: string, accountId: string, amount: number, paidAt: string | null, options: { method?: string; status?: string; paymentStatus?: string; createdAt?: string; expiresAt?: string } = {}) => {
    const status = options.status ?? 'paid'
    const createdAt = options.createdAt ?? '2026-10-10T01:00:00.000Z'
    await client`insert into payments (id, trade_no, account_id, subject_type, subject_id, method_id, provider, amount_minor, currency, description, status, expires_at, next_check_at, paid_at, created_at)
      values (${`p_${id}`}, ${`P_${id}`}, ${accountId}, 'membership_order', ${id}, ${options.method ?? 'prod'}, 'alipay', ${amount}, 'CNY', 'Membership', ${options.paymentStatus ?? (status === 'paid' ? 'succeeded' : 'closed')}, ${options.expiresAt ?? '2026-10-17T00:00:00Z'}, ${asOf}, ${paidAt}, ${createdAt})`
    await client`insert into membership_orders (id, order_no, account_id, user_id, tier_id, tier_name, duration_days, amount_minor, currency, status, payment_id, expires_at, paid_at, created_at)
      values (${id}, ${`M_${id}`}, ${accountId}, ${`u_${accountId}`}, 'pro', 'Professional', 30, ${amount}, 'CNY', ${status}, ${`p_${id}`}, ${options.expiresAt ?? '2026-10-17T00:00:00Z'}, ${paidAt}, ${createdAt})`
  }

  test('uses paid UTC dates, excludes unsuccessful/refunded/future payments, deduplicates new buyers and isolates environments', async () => {
    await account('repeat')
    await account('new')
    await order('old', 'repeat', 500, '2026-10-09T23:59:59.999Z', { createdAt: '2026-10-09T00:00:00Z' })
    await order('at_start', 'repeat', 1000, '2026-10-10T00:00:00.000Z', { createdAt: '2026-10-09T00:00:00Z' })
    await order('first', 'new', 2000, '2026-10-16T11:00:00.000Z')
    await order('second', 'new', 3000, '2026-10-16T12:00:00.000Z')
    await order('future', 'new', 4000, '2026-10-16T12:00:00.001Z', { createdAt: '2026-10-17T00:00:00Z' })
    await order('next_day', 'new', 5000, '2026-10-17T00:00:00.000Z', { createdAt: '2026-10-17T00:00:00Z' })
    await order('refunded', 'new', 6000, '2026-10-12T00:00:00Z', { paymentStatus: 'refunded' })
    await order('failed', 'new', 7000, null, { status: 'cancelled', paymentStatus: 'failed' })
    await order('sandbox', 'new', 8000, '2026-10-11T00:00:00Z', { method: 'sandbox' })
    await order('pending', 'new', 9000, null, { status: 'pending', paymentStatus: 'pending' })
    await order('old_pending', 'repeat', 10000, null, { status: 'pending', expiresAt: '2026-10-16T11:59:59Z' })
    const overview = await repository.overview(window)
    expect(overview.summary).toMatchObject({ amountMinor: 6000, paidOrderCount: 3, newPaidMemberCount: 1, pendingOrderCount: 1, paymentSuccessRate: 0.5 })
    expect(overview.trend).toHaveLength(7)
    expect(overview.trend[0]).toEqual({ date: '2026-10-10', amountMinor: 1000, orderCount: 1 })
    expect(overview.trend[1]).toEqual({ date: '2026-10-11', amountMinor: 0, orderCount: 0 })
    expect(overview.trend.at(-1)).toEqual({ date: '2026-10-16', amountMinor: 5000, orderCount: 2 })
    expect(overview.methods).toEqual([{ id: 'prod', name: 'Alipay', amountMinor: 6000, orderCount: 3 }])
    expect((await repository.overview({ ...window, environment: 'sandbox' })).summary).toMatchObject({ amountMinor: 8000, paidOrderCount: 1, newPaidMemberCount: 1 })
    const oneDay = await repository.overview({ ...window, to: '2026-10-10' })
    expect(oneDay.summary.amountMinor).toBe(1000)
    expect(oneDay.trend).toHaveLength(1)
  })

  test('counts current explicit memberships once and filters expiry, tier, source, search and cursors', async () => {
    await account('z_permanent')
    await account('y_trial', '2026-10-23T12:00:00Z', 'trial')
    await account('x_expiring', '2026-10-17T00:00:00Z', 'admin')
    await account('w_expired', asOf)
    await account('v_active', '2026-10-23T12:00:00.001Z')
    await account('u_default', null, 'admin', 'default')
    await account('t_follower', null, 'admin', null)
    await account('s_deleted')
    await client`update accounts set deleted_at = ${asOf} where id = 's_deleted'`
    await client`update users set display_name = 'Studio_100%' where id = 'u_z_permanent'`
    await client`insert into membership_periods (id, account_id, tier_id, tier_name, source, starts_at, ends_at, superseded_at) values
      ('superseded', 'y_trial', 'pro', 'Professional', 'purchase', '2025-01-01Z', '2026-01-01Z', '2026-02-01Z'),
      ('first', 'y_trial', 'pro', 'Professional', 'trial', '2026-10-01Z', '2026-10-16Z', null),
      ('second', 'y_trial', 'pro', 'Professional', 'purchase', '2026-10-16Z', '2026-10-23Z', null)`
    await order('production', 'y_trial', 100, '2026-10-12T00:00:00Z')
    await order('sandbox', 'y_trial', 999, '2026-10-15T00:00:00Z', { method: 'sandbox' })
    const overview = await repository.overview(window)
    expect(overview.summary).toMatchObject({ activeMemberCount: 5, trialMemberCount: 1, expiringMemberCount: 2 })
    expect(overview.tiers.find(t => t.id === 'pro')?.memberCount).toBe(4)
    const members = (raw: Record<string, unknown>) => repository.members(GrowthMemberQuerySchema.parse(raw), asOf)
    const first = await members({ limit: 2 })
    expect(first.items.map(i => i.id)).toEqual(['z_permanent', 'y_trial'])
    expect(first.items[1]).toMatchObject({ startsAt: '2026-10-01T00:00:00.000Z', expiresAt: '2026-10-23T12:00:00.000Z', status: 'expiring', lastPaidAmountMinor: 100, lastPaidAt: '2026-10-12T00:00:00.000Z' })
    const second = await members({ limit: 2, cursor: first.nextCursor })
    expect(second.items.map(i => i.id)).toEqual(['x_expiring', 'v_active'])
    const last = await members({ limit: 2, cursor: second.nextCursor })
    expect(last.items.map(i => i.id)).toEqual(['u_default'])
    expect(last.nextCursor).toBeUndefined()
    expect((await members({ status: 'expired' })).items.map(i => i.id)).toEqual(['w_expired'])
    expect((await members({ status: 'expiring' })).items.map(i => i.id)).toEqual(['y_trial', 'x_expiring'])
    expect((await members({ source: 'trial' })).items.map(i => i.id)).toEqual(['y_trial'])
    expect((await members({ tierId: 'default' })).items.map(i => i.id)).toEqual(['u_default'])
    expect((await members({ q: '_100%' })).items.map(i => i.id)).toEqual(['z_permanent'])
    expect((await members({ q: 'no match' })).items).toEqual([])
    expect((await members({ status: 'permanent' })).items.map(i => i.id)).toEqual(['z_permanent', 'u_default'])
    expect((await members({ status: 'all' })).items).toHaveLength(6)
  })

  test('returns an explicit empty series and an unavailable rate, and keeps revenue snapshots of removed tiers', async () => {
    const empty = await repository.overview(window)
    expect(empty.summary).toMatchObject({ amountMinor: 0, paidOrderCount: 0, newPaidMemberCount: 0, activeMemberCount: 0, pendingOrderCount: 0, paymentSuccessRate: null })
    expect(empty.trend.every(d => d.amountMinor === 0 && d.orderCount === 0)).toBe(true)
    expect(empty.methods).toEqual([])
    await account('retired')
    await order('retired', 'retired', 123, '2026-10-11T00:00:00Z')
    await client`delete from membership_tiers where id = 'pro'`
    const result = await repository.overview(window)
    expect(result.summary.amountMinor).toBe(123)
    expect(result.summary.activeMemberCount).toBe(0)
    expect(result.tiers).toEqual([{ id: 'removed:Professional', name: 'Professional', memberCount: 0, amountMinor: 123 }])
  })

  test('the deployment upgrade is repeatable and leaves all three indexes valid', async () => {
    await client`drop index accounts_membership_expiry_idx, membership_orders_paid_at_idx, membership_orders_account_paid_idx,
      billing_top_ups_completed_account_idx, agent_llm_calls_started_account_idx`
    await upgradeGrowthAnalytics(client)
    await upgradeGrowthAnalytics(client)
    const rows = await client`select c.relname, i.indisvalid from pg_index i join pg_class c on c.oid = i.indexrelid join pg_namespace n on n.oid = c.relnamespace
      where n.nspname = ${schemaName} and c.relname in ('accounts_membership_expiry_idx', 'membership_orders_paid_at_idx', 'membership_orders_account_paid_idx', 'billing_top_ups_completed_account_idx', 'agent_llm_calls_started_account_idx')`
    expect(rows).toHaveLength(5)
    expect(rows.every(r => r.indisvalid)).toBe(true)
  })

  test('the order workspace filters creation dates and environment before applying its cursor', async () => {
    await account('buyer')
    await account('other')
    await order('before', 'buyer', 100, '2026-10-12T00:00:00Z', { createdAt: '2026-10-09T23:59:59.999Z' })
    await order('start', 'buyer', 100, '2026-10-12T00:00:00Z', { createdAt: '2026-10-10T00:00:00Z' })
    await order('end', 'buyer', 100, '2026-10-16T00:00:00Z', { createdAt: '2026-10-16T23:59:59.999Z' })
    await order('after', 'buyer', 100, null, { status: 'cancelled', createdAt: '2026-10-17T00:00:00Z' })
    await order('sandbox', 'buyer', 100, '2026-10-12T00:00:00Z', { method: 'sandbox' })
    await order('other', 'other', 100, '2026-10-12T00:00:00Z')
    // Payment hydration is independent of the database filtering under test.
    const payments = { findBySubjects: async () => [] } as unknown as PaymentsService
    const service = new MembershipCommerceService(drizzle({ client }) as MinaDbClient, payments, {} as PaymentMethodsService, {} as GrowthSettingsService, { ensureDefaultTier: async () => {}, forget: () => {} })
    const actor = { accountId: 'admin', userId: 'admin', role: 'admin' as const }
    const filter = { from: window.from, to: window.to, environment: 'production' as const, userId: 'u_buyer', limit: 1 }
    const first = await service.adminOrders(actor, filter)
    expect(first.items.map(i => i.id)).toEqual(['end'])
    const second = await service.adminOrders(actor, { ...filter, cursor: first.nextCursor! })
    expect(second.items.map(i => i.id)).toEqual(['start'])
    expect(second.nextCursor).toBeUndefined()
    expect((await service.adminOrders(actor, { ...filter, environment: 'sandbox', limit: 10 })).items.map(i => i.id)).toEqual(['sandbox'])
    expect((await service.adminOrders(actor, { ...filter, q: 'M_start' })).items.map(i => i.id)).toEqual(['start'])
    expect((await service.adminOrders(actor, { ...filter, status: 'cancelled' })).items).toEqual([])
  })
})
