import '../../config/load-env'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { createHash } from 'node:crypto'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { upgradeVouchers } from '../../db/upgrade-vouchers'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import type { AuthActor } from '../accounts/auth-context'
import { DrizzleVoucherRepository } from './voucher.repository'
import { VoucherService } from './voucher.service'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `voucher_test_${crypto.randomUUID().replaceAll('-', '')}`
// Membership expiry is evaluated against PostgreSQL now().
const now = new Date()
const memberActor: AuthActor = { userId: 'member', accountId: 'member-account', role: 'user' }
const digest = (code: string) => createHash('sha256').update(code.trim().toUpperCase().replace(/[\s-]/g, '')).digest('hex')

describe.skipIf(!databaseUrl)('voucher redemption persistence', () => {
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let service: VoucherService
  let repository: DrizzleVoucherRepository
  const forgotten: string[] = []

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!))
    scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 5, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['users', 'accounts', 'membership_tiers', 'membership_periods', 'billing_transactions', 'auth_events'])
    await upgradeVouchers(client)
    await upgradeVouchers(client)
    repository = new DrizzleVoucherRepository(drizzle({ client }) as MinaDbClient)
    service = new VoucherService(repository, null, accountId => forgotten.push(accountId), () => now)
  })

  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) {
      await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
      await admin.end({ timeout: 1 })
    }
  })

  beforeEach(async () => {
    forgotten.length = 0
    await client`TRUNCATE voucher_redemptions, voucher_codes, voucher_batches, billing_transactions, membership_periods, accounts, membership_tiers, auth_events, users CASCADE`
    await client`INSERT INTO users (id, role) VALUES ('admin', 'admin'), ('member', 'user')`
    await client`INSERT INTO membership_tiers (id, name, window_hours) VALUES ('pro', 'Pro', 24), ('old', 'Old', 24)`
    await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix, membership_tier_id, membership_expires_at, membership_source)
      VALUES ('admin-account', 'admin', 'Admin', 'test/admin', null, null, null),
        ('member-account', 'member', 'Member', 'test/member', 'old', ${new Date(now.getTime() + 10 * 86_400_000).toISOString()}, 'admin')`
    await client`INSERT INTO membership_periods (id, account_id, tier_id, tier_name, source, starts_at, ends_at, created_by_user_id)
      VALUES ('old-period', 'member-account', 'old', 'Old', 'admin', ${new Date(now.getTime() - 10 * 86_400_000).toISOString()}, ${new Date(now.getTime() + 10 * 86_400_000).toISOString()}, 'admin')`
  })

  const addCode = async (batchId: string, code: string, reward: 'membership' | 'credits', expiresAt: Date | null = null) => {
    await client`INSERT INTO voucher_batches (id, idempotency_key, request_hash, reward_type, tier_id, tier_name, membership_days, credit_amount, quantity, expires_at, created_by_user_id, created_at)
      VALUES (${batchId}, ${crypto.randomUUID()}, 'hash', ${reward}, ${reward === 'membership' ? 'pro' : null}, ${reward === 'membership' ? 'Pro' : null}, ${reward === 'membership' ? 30 : null}, ${reward === 'credits' ? '12.500000' : null}, 1, ${expiresAt?.toISOString() ?? null}, 'admin', ${now.toISOString()})`
    await client`INSERT INTO voucher_codes (id, batch_id, code_digest, masked_code) VALUES (${`code_${batchId}`}, ${batchId}, ${digest(code)}, 'MINA-••••-••••-••••-••••-••••-••••-••••-1234')`
  }

  test('switches to the voucher tier and appends remaining finite days; same-user retries are idempotent', async () => {
    const code = 'MINA-1111-2222-3333-4444-5555-6666-7777-8888'
    await addCode('member-batch', code, 'membership')
    const [first, retry] = await Promise.all([service.redeem(memberActor, { code }), service.redeem(memberActor, { code })])
    expect(first.item).toEqual(retry.item)
    expect(first.item.membershipExpiresAt).toBe(new Date(now.getTime() + 40 * 86_400_000).toISOString())
    expect(forgotten).toEqual(['member-account', 'member-account'])
    const [account] = await client`SELECT membership_tier_id, membership_expires_at, membership_source FROM accounts WHERE id = 'member-account'`
    expect(account).toMatchObject({ membership_tier_id: 'pro', membership_source: 'voucher' })
    const expiresAt = account?.membership_expires_at
    if (expiresAt === null || expiresAt === undefined) throw new Error('Expected the account expiry to be set.')
    const expectedExpiresAt = first.item.membershipExpiresAt
    if (!expectedExpiresAt) throw new Error('Expected the redemption expiry to be set.')
    expect(Date.parse(String(expiresAt))).toBe(Date.parse(expectedExpiresAt))
    const rows = await client`SELECT source, tier_name, superseded_at FROM membership_periods WHERE account_id = 'member-account' ORDER BY created_at`
    expect(rows).toHaveLength(2)
    expect(rows[0]!.superseded_at).not.toBeNull()
    expect(rows[1]).toMatchObject({ source: 'voucher', tier_name: 'Pro', superseded_at: null })
  })

  test('permanent memberships reject a time-limited code without consuming it', async () => {
    const code = 'MINA-AAAA-BBBB-CCCC-DDDD-EEEE-FFFF-GGGG-HHHH'
    await addCode('permanent-batch', code, 'membership')
    await client`UPDATE accounts SET membership_expires_at = null WHERE id = 'member-account'`
    await client`UPDATE membership_periods SET superseded_at = ${now.toISOString()} WHERE id = 'old-period'`
    await client`INSERT INTO membership_periods (id, account_id, tier_id, tier_name, source, starts_at, ends_at, created_by_user_id)
      VALUES ('permanent-period', 'member-account', 'old', 'Old', 'admin', ${new Date(now.getTime() - 10 * 86_400_000).toISOString()}, null, 'admin')`
    await expect(service.redeem(memberActor, { code })).rejects.toMatchObject({ code: 'VOUCHER_MEMBERSHIP_PERMANENT' })
    const [voucher] = await client`SELECT status FROM voucher_codes WHERE id = 'code_permanent-batch'`
    expect(voucher?.status).toBe('available')
  })

  test('credit redemption updates the existing balance ledger once', async () => {
    const code = 'MINA-9999-8888-7777-6666-5555-4444-3333-2222'
    await addCode('credit-batch', code, 'credits')
    await client`UPDATE accounts SET credit_balance = '3.000000' WHERE id = 'member-account'`
    const first = await service.redeem(memberActor, { code })
    const retry = await service.redeem(memberActor, { code })
    expect(first.item.creditBalance).toBe(15.5)
    expect(retry.item.creditBalance).toBe(15.5)
    const [account] = await client`SELECT credit_balance FROM accounts WHERE id = 'member-account'`
    expect(Number(account?.credit_balance)).toBe(15.5)
    const [ledger] = await client`SELECT amount, source_type, source_id FROM billing_transactions WHERE account_id = 'member-account'`
    expect(ledger).toMatchObject({ amount: '12.500000', source_type: 'voucher', source_id: 'code_credit-batch' })
  })

  test('revocation and expiry reject redemption without writing a ledger row', async () => {
    const revokedCode = 'MINA-1010-2020-3030-4040-5050-6060-7070-8080'
    await addCode('revoked-batch', revokedCode, 'credits')
    await repository.revokeBatch('revoked-batch', 'admin', now)
    await expect(service.redeem(memberActor, { code: revokedCode })).rejects.toMatchObject({ code: 'VOUCHER_REVOKED' })

    const expiredCode = 'MINA-1212-2323-3434-4545-5656-6767-7878-8989'
    await addCode('expired-batch', expiredCode, 'credits', new Date(now.getTime() - 1))
    await expect(service.redeem(memberActor, { code: expiredCode })).rejects.toMatchObject({ code: 'VOUCHER_EXPIRED' })
    const [count] = await client`SELECT count(*)::int AS count FROM billing_transactions WHERE account_id = 'member-account'`
    expect(count?.count).toBe(0)
  })

  test('listing batches clears expired encrypted code recovery payloads', async () => {
    await addCode('retention-batch', 'MINA-ABCD-BCDE-CDEF-DEFA-EFAB-FABC-ABCD-BCDE', 'credits')
    await client`UPDATE voucher_batches SET sealed_codes = '{"ciphertext":"expired"}'::jsonb, codes_recoverable_until = ${new Date(now.getTime() - 1).toISOString()} WHERE id = 'retention-batch'`
    await repository.listBatches({})
    const [batch] = await client`SELECT sealed_codes FROM voucher_batches WHERE id = 'retention-batch'`
    expect(batch?.sealed_codes).toBeNull()
  })
})
