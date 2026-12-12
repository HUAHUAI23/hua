import '../../config/load-env'
import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { TaskQuotaChargeSchema } from '@mina/contracts/modules/tasks'
import { defaultInvitePolicy } from './growth-settings.service'
import { DrizzleInvitesRepository } from './invites.repository'
import { InvitesService } from './invites.service'
import { DrizzleQuotaRepository } from './quota.drizzle-repository'
import { QuotaService } from './quota.service'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `growth_quota_test_${crypto.randomUUID().replaceAll('-', '')}`

describe.skipIf(!databaseUrl)('membership quota against PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let db: MinaDbClient
  let repository: DrizzleQuotaRepository

  const account = async (id: string, ip?: string) => {
    await client.unsafe(`insert into users (id, username, registered_ip_address) values ('${id}_user', '${id}', ${ip ? `'${ip}'` : 'null'})`)
    await client.unsafe(`insert into accounts (id, owner_user_id, name, storage_root_prefix) values ('${id}', '${id}_user', '${id}', 'users/${id}')`)
  }
  const tier = async (id: string, limits: { image?: number | null; video?: number | null; token?: number | null; hours?: number }) => {
    await client.unsafe(`insert into membership_tiers (id, name, rank, is_default, window_hours, image_limit, video_limit, token_limit)
      values ('${id}', '${id}', 1, false, ${limits.hours ?? 5}, ${limits.image ?? 'null'}, ${limits.video ?? 'null'}, ${limits.token ?? 'null'})`)
  }
  const assign = (accountId: string, tierId: string) => client.unsafe(`update accounts set membership_tier_id = '${tierId}' where id = '${accountId}'`)
  const grant = (accountId: string, amounts: { image?: number; video?: number; token?: number }, expires = 'null') => client.unsafe(`
    insert into quota_grants (id, account_id, source, image_granted, image_remaining, video_granted, video_remaining, token_granted, token_remaining, expires_at)
    values ('grant_${crypto.randomUUID()}', '${accountId}', 'invite_inviter', ${amounts.image ?? 0}, ${amounts.image ?? 0},
      ${amounts.video ?? 0}, ${amounts.video ?? 0}, ${amounts.token ?? 0}, ${amounts.token ?? 0}, ${expires})`)

  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!))
    scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 12, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['users', 'accounts', 'membership_tiers', 'account_quota_usage', 'quota_grants', 'invitations', 'invite_codes', 'sessions'])
    db = drizzle({ client }) as MinaDbClient
    repository = new DrizzleQuotaRepository(db)
  })

  afterAll(async () => {
    await client?.end()
    await admin?.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
    await admin?.end()
  })

  beforeEach(async () => {
    await client.unsafe('truncate invitations, invite_codes, quota_grants, account_quota_usage, sessions, accounts, users, membership_tiers cascade')
    await repository.ensureDefaultTier()
  })

  test('the default tier exists once and is unlimited, so nothing changes until an administrator sets limits', async () => {
    await repository.ensureDefaultTier()
    const [count] = await client`select count(*)::int as n from membership_tiers where is_default`
    expect(count!.n).toBe(1)
    await account('free')
    for (let i = 0; i < 5; i++) expect(await repository.consumeWindow('free', 'video', 1)).toMatchObject({ bucket: 'window' })
    const snapshot = await repository.snapshot('free')
    expect(snapshot.limits).toMatchObject({ isDefault: true, videoLimit: null })
    expect(snapshot.window?.videosUsed).toBe(5)
  })

  test('the window allowance is spent first, then rewards soonest-expiring first, then nothing', async () => {
    await account('acc')
    await tier('t2', { image: 2 })
    await assign('acc', 't2')
    await grant('acc', { image: 1 }, `now() + interval '30 days'`)
    await grant('acc', { image: 1 }, `now() + interval '1 day'`)
    expect(await repository.consumeWindow('acc', 'image', 1)).toMatchObject({ bucket: 'window' })
    expect(await repository.consumeWindow('acc', 'image', 1)).toMatchObject({ bucket: 'window' })
    expect(await repository.consumeWindow('acc', 'image', 1)).toBeUndefined()
    const first = await repository.consumeGrant('acc', 'image', 1)
    const [soonest] = await client`select id from quota_grants where expires_at < now() + interval '2 days'`
    expect(first).toEqual({ bucket: 'grant', grantId: soonest!.id })
    expect(await repository.consumeGrant('acc', 'image', 1)).toMatchObject({ bucket: 'grant' })
    expect(await repository.consumeGrant('acc', 'image', 1)).toBeUndefined()
    expect(await repository.windowEndsAt('acc')).toBeString()
  })

  test('an expired reward is never spent', async () => {
    await account('acc')
    await tier('t0', { video: 0 })
    await assign('acc', 't0')
    await grant('acc', { video: 3 }, `now() - interval '1 second'`)
    expect(await repository.consumeWindow('acc', 'video', 1)).toBeUndefined()
    expect(await repository.consumeGrant('acc', 'video', 1)).toBeUndefined()
  })

  test('a closed window resets every counter in the consuming statement', async () => {
    await account('acc')
    await tier('t1', { image: 1, video: 1 })
    await assign('acc', 't1')
    expect(await repository.consumeWindow('acc', 'image', 1)).toBeDefined()
    expect(await repository.consumeWindow('acc', 'video', 1)).toBeDefined()
    expect(await repository.consumeWindow('acc', 'image', 1)).toBeUndefined()
    await client`update account_quota_usage set window_ends_at = now() - interval '1 second'`
    const charge = await repository.consumeWindow('acc', 'image', 1)
    expect(charge).toMatchObject({ bucket: 'window' })
    const snapshot = await repository.snapshot('acc')
    expect(snapshot.window).toMatchObject({ imagesUsed: 1, videosUsed: 0, tokensUsed: 0 })
  })

  test('every charge the database hands out is a valid task quota charge and refunds exactly', async () => {
    await account('acc')
    await tier('t2', { image: 2 })
    await assign('acc', 't2')
    await grant('acc', { image: 1 })
    const window = (await repository.consumeWindow('acc', 'image', 1))!
    await repository.consumeWindow('acc', 'image', 1)
    const fromGrant = (await repository.consumeGrant('acc', 'image', 1))!
    for (const charge of [window, fromGrant]) expect(TaskQuotaChargeSchema.parse(charge)).toEqual(charge)
    expect(window.bucket === 'window' ? window.windowStartedAt : '').toMatch(/^\d{4}-\d\d-\d\dT\d\d:\d\d:\d\d\.\d{6}Z$/)
    // The normalised text still names the stored instant to the microsecond.
    await repository.refund('acc', 'image', 1, window)
    expect((await repository.snapshot('acc')).window?.imagesUsed).toBe(1)
  })

  test('a refund returns the unit to its window, and only while that window is open', async () => {
    await account('acc')
    await tier('t1', { image: 1 })
    await assign('acc', 't1')
    const charge = (await repository.consumeWindow('acc', 'image', 1))!
    await repository.refund('acc', 'image', 1, charge)
    expect((await repository.snapshot('acc')).window?.imagesUsed).toBe(0)
    expect(await repository.consumeWindow('acc', 'image', 1)).toBeDefined()
    await repository.refund('acc', 'image', 1, { bucket: 'window', windowStartedAt: '2020-01-01T00:00:00.000000+00:00' })
    expect((await repository.snapshot('acc')).window?.imagesUsed).toBe(1)
  })

  test('concurrent consumers across connections never exceed the limit', async () => {
    await account('acc')
    await tier('t10', { video: 10 })
    await assign('acc', 't10')
    // The first round also races to create the usage row; the second runs against an existing one.
    const results = await Promise.all(Array.from({ length: 30 }, () => repository.consumeWindow('acc', 'video', 1)))
    expect(results.filter(Boolean)).toHaveLength(10)
    expect((await repository.snapshot('acc')).window?.videosUsed).toBe(10)
    await client`update account_quota_usage set window_ends_at = now() - interval '1 second'`
    const again = await Promise.all(Array.from({ length: 30 }, () => repository.consumeWindow('acc', 'video', 1)))
    expect(again.filter(Boolean)).toHaveLength(10)
    expect((await repository.snapshot('acc')).window?.videosUsed).toBe(10)
  })

  test('racing first uses on fresh accounts never count past the limit', async () => {
    await tier('t3', { image: 3 })
    for (let round = 0; round < 25; round++) {
      const id = `race${round}`
      await account(id)
      await assign(id, 't3')
      const results = await Promise.all(Array.from({ length: 12 }, () => repository.consumeWindow(id, 'image', 1)))
      expect(results.filter(Boolean)).toHaveLength(3)
    }
  })

  test('token spend fills the window to its limit, then rewards soonest-expiring first, then overruns the window', async () => {
    await account('acc')
    await tier('tt', { token: 5_000 })
    await assign('acc', 'tt')
    await grant('acc', { token: 700 }, `now() + interval '30 days'`)
    await grant('acc', { token: 300 }, `now() + interval '1 day'`)
    expect(await repository.hasTokens('acc')).toBe(true)
    await repository.spendTokens('acc', 4_000)
    expect((await repository.snapshot('acc')).window?.tokensUsed).toBe(4_000)
    // 1 000 fit the window, 300 + 700 empty both rewards, the last 500 run past the limit.
    await repository.spendTokens('acc', 2_500)
    expect((await repository.snapshot('acc')).window?.tokensUsed).toBe(5_500)
    expect((await client`select token_remaining::int as left from quota_grants`).map(row => row.left)).toEqual([0, 0])
    expect(await repository.hasTokens('acc')).toBe(false)
    // A new window starts from what the next call used, not from the overrun.
    await client`update account_quota_usage set window_ends_at = now() - interval '1 second'`
    expect(await repository.hasTokens('acc')).toBe(true)
    await repository.spendTokens('acc', 1_200)
    expect((await repository.snapshot('acc')).window?.tokensUsed).toBe(1_200)
  })

  test('an unlimited tier counts every token and never runs out', async () => {
    await account('acc')
    await repository.spendTokens('acc', 250_000)
    expect(await repository.hasTokens('acc')).toBe(true)
    expect((await repository.snapshot('acc')).window?.tokensUsed).toBe(250_000)
  })

  test('an expired assignment falls back to the default tier', async () => {
    await account('acc')
    await tier('t0', { image: 0 })
    await client`update accounts set membership_tier_id = 't0', membership_expires_at = now() - interval '1 minute' where id = 'acc'`
    expect(await repository.consumeWindow('acc', 'image', 1)).toBeDefined()
    expect((await repository.snapshot('acc')).limits?.isDefault).toBe(true)
  })

  test('the service fails closed on an exhausted quota and caches that answer', async () => {
    await account('acc')
    await tier('t0', { image: 0 })
    await assign('acc', 't0')
    const service = new QuotaService(repository, () => true)
    await expect(service.consumeTask('acc', 'image')).rejects.toMatchObject({ status: 429, code: 'QUOTA_IMAGE_EXHAUSTED' })
    await grant('acc', { image: 1 })
    // Still answered from the replica's mark until it lapses or the replica is told otherwise.
    await expect(service.consumeTask('acc', 'image')).rejects.toMatchObject({ code: 'QUOTA_IMAGE_EXHAUSTED' })
    service.forget('acc')
    expect(await service.consumeTask('acc', 'image')).toMatchObject({ bucket: 'grant' })
  })

  test('a call is charged exactly what it used, however long it ran, and the window then refuses the next one', async () => {
    await account('acc')
    await tier('tt', { token: 100_000 })
    await assign('acc', 'tt')
    const service = new QuotaService(repository, () => true)
    // A call let in near the limit still counts in full once it reports, and a retried trace write counts once.
    await service.assertTokens('acc')
    await service.recordTokens('acc', 90_000, 'call-1')
    await service.recordTokens('acc', 90_000, 'call-1')
    await service.assertTokens('acc')
    await service.recordTokens('acc', 30_000, 'call-2')
    expect((await repository.snapshot('acc')).window?.tokensUsed).toBe(120_000)
    await expect(service.assertTokens('acc')).rejects.toMatchObject({ status: 429, code: 'QUOTA_TOKEN_EXHAUSTED', params: { resetsAt: expect.any(String) } })
    expect((await service.membership('acc')).meters.find(meter => meter.kind === 'token')).toMatchObject({ used: 120_000, limit: 100_000 })
  })

  test('nothing is counted while enforcement is off', async () => {
    await account('acc')
    await tier('t0', { image: 0 })
    await assign('acc', 't0')
    const service = new QuotaService(repository, () => false)
    expect(await service.consumeTask('acc', 'image')).toBeUndefined()
    await service.assertTokens('acc')
  })

  test('an invitation pays both sides once, honours the cap and rejects a shared address', async () => {
    await account('inviter', '10.0.0.1')
    await account('friend')
    await account('second')
    await account('sibling')
    const invites = new DrizzleInvitesRepository(db)
    const policy = { ...defaultInvitePolicy(), rewardTrigger: 'phone_verified' as const, maxRewardedInvites: 1 }
    const service = new InvitesService(invites, () => policy)
    const code = await invites.codeFor('inviter')
    expect(await invites.codeFor('inviter')).toBe(code)
    expect(await service.publicInvite(code)).toMatchObject({ valid: true, inviteeReward: policy.inviteeReward })
    // Typed by hand: lower case, spaced, an O for a zero. Still the same code.
    expect(await service.publicInvite(` ${code.slice(0, 4).toLowerCase()} ${code.slice(4).replaceAll('0', 'o')}`)).toMatchObject({ valid: true })

    await service.onRegistered({ accountId: 'friend', userId: 'friend_user', inviteCode: code, inviteChannel: 'code', phoneVerified: false, ipAddress: '10.0.0.2' })
    expect((await invites.overview('inviter')).stats).toMatchObject({ invited: 1, pending: 1 })
    await service.onPhoneVerified('friend_user')
    await service.onPhoneVerified('friend_user')
    const overview = await invites.overview('inviter')
    expect(overview.stats).toMatchObject({ rewarded: 1, pending: 0 })
    expect(overview.rewards.granted).toEqual(policy.inviterReward)

    await service.onRegistered({ accountId: 'second', userId: 'second_user', inviteCode: code, phoneVerified: true, ipAddress: '10.0.0.3' })
    await service.onRegistered({ accountId: 'sibling', userId: 'sibling_user', inviteCode: code, phoneVerified: true, ipAddress: '10.0.0.1' })
    // A second code never moves a relationship that already exists.
    await service.onRegistered({ accountId: 'sibling', userId: 'sibling_user', inviteCode: code, phoneVerified: true, ipAddress: '10.0.0.9' })
    const list = await invites.list('inviter', { limit: 10 })
    expect(list.items.map(item => [item.invitee.userId, item.channel, item.rewardStatus, item.rejectReason, item.inviterSkipReason])).toEqual([
      ['sibling_user', 'link', 'rejected', 'same_ip', undefined],
      ['second_user', 'link', 'rewarded', undefined, 'limit_reached'],
      ['friend_user', 'code', 'rewarded', undefined, undefined],
    ])
    expect((await invites.overview('inviter')).stats).toEqual({ invited: 3, rewarded: 1, pending: 0, unrewarded: 2 })
    // The capped invitation still welcomed its invitee; the shared-address one paid nobody.
    const grants = await client`select account_id, source from quota_grants order by account_id`
    expect(grants.map(row => `${row.account_id}:${row.source}`)).toEqual(['friend:invite_invitee', 'inviter:invite_inviter', 'second:invite_invitee'])

    const page = await invites.list('inviter', { limit: 2 })
    expect(page.items).toHaveLength(2)
    const rest = await invites.list('inviter', { limit: 2, cursor: page.nextCursor })
    expect(rest.items.map(item => item.invitee.userId)).toEqual(['friend_user'])
    expect(rest.nextCursor).toBeUndefined()
  })

  test('with rewards off a code still records the relationship and its risk facts, and pays nobody', async () => {
    await account('promoter', '10.0.0.1')
    await account('lead')
    await account('alt')
    const invites = new DrizzleInvitesRepository(db)
    const policy = { ...defaultInvitePolicy(), enabled: false }
    const service = new InvitesService(invites, () => policy)
    const code = await invites.codeFor('promoter')
    const lookup = await service.publicInvite(code)
    expect(lookup).toMatchObject({ valid: true })
    expect(lookup.inviteeReward).toBeUndefined()

    await service.onRegistered({ accountId: 'lead', userId: 'lead_user', inviteCode: code, inviteChannel: 'code', phoneVerified: true, ipAddress: '10.0.0.2' })
    await service.onRegistered({ accountId: 'alt', userId: 'alt_user', inviteCode: code, phoneVerified: true, ipAddress: '10.0.0.1' })
    const rows = await client`select invitee_user_id, channel, invite_code, same_ip, reward_status, reject_reason, settled_at is not null as settled
      from invitations order by invitee_user_id`
    expect(rows.map(row => ({ ...row }))).toEqual([
      { invitee_user_id: 'alt_user', channel: 'link', invite_code: code, same_ip: true, reward_status: 'none', reject_reason: null, settled: true },
      { invitee_user_id: 'lead_user', channel: 'code', invite_code: code, same_ip: false, reward_status: 'none', reject_reason: null, settled: true },
    ])
    expect(await client`select 1 from quota_grants`).toHaveLength(0)
    expect((await invites.overview('promoter')).stats).toEqual({ invited: 2, rewarded: 0, pending: 0, unrewarded: 2 })

    // Rotating the code retires it for new sign-ups; the relationships stay with the account.
    const next = await invites.rotate('promoter')
    expect(next).not.toBe(code)
    expect(await service.publicInvite(code)).toEqual({ valid: false })
    expect((await invites.list('promoter', { limit: 10 })).items).toHaveLength(2)
  })

  test('a ban while an invitation waits stops the inviter reward, and a sweep settles what the switch missed', async () => {
    await account('inviter')
    await account('friend')
    await account('late')
    const invites = new DrizzleInvitesRepository(db)
    const policy = { ...defaultInvitePolicy(), rewardTrigger: 'phone_verified' as const }
    let growthOn = true
    const service = new InvitesService(invites, () => policy, undefined, undefined, () => growthOn)
    const code = await invites.codeFor('inviter')

    await service.onRegistered({ accountId: 'friend', userId: 'friend_user', inviteCode: code, phoneVerified: false })
    await client.unsafe(`update users set status = 'blocked' where id = 'inviter_user'`)
    await service.onPhoneVerified('friend_user')
    expect((await invites.list('inviter', { limit: 10 })).items[0]).toMatchObject({ rewardStatus: 'rewarded', inviterSkipReason: 'inviter_blocked' })
    expect((await client`select account_id from quota_grants`).map(row => row.account_id)).toEqual(['friend'])
    await client.unsafe(`update users set status = 'active' where id = 'inviter_user'`)

    // The invitee verifies a phone while growth is off: the hook does nothing.
    await service.onRegistered({ accountId: 'late', userId: 'late_user', inviteCode: code, phoneVerified: false })
    growthOn = false
    await client.unsafe(`update users set phone = '+8613800000000' where id = 'late_user'`)
    await service.onPhoneVerified('late_user')
    expect((await invites.pendingForInvitee('late_user'))?.rewardStatus).toBe('pending')
    growthOn = true
    await service.settleStranded()
    expect(await invites.pendingForInvitee('late_user')).toBeUndefined()
    expect((await client`select account_id from quota_grants order by account_id`).map(row => row.account_id)).toEqual(['friend', 'inviter', 'late'])
  })
})
