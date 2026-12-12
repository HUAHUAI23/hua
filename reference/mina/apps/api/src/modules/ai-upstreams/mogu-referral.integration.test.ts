import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { upgradeMoguReferral } from '../../db/upgrade-mogu-referral'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { defaultInvitePolicy } from '../growth/growth-settings.service'
import { DrizzleMoguReferralRepository } from './mogu-referral.drizzle-repository'
import { MoguReferralService } from './mogu-referral.service'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL ?? (process.env.MINA_MOGU_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const schemaName = `mogu_test_${crypto.randomUUID().replaceAll('-', '')}`

describe.skipIf(!databaseUrl)('Mogu referrals against PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>
  let client: ReturnType<typeof postgres>
  let repository: DrizzleMoguReferralRepository
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const url = new URL(normalizePostgresUrl(databaseUrl!))
    url.searchParams.set('search_path', schemaName)
    client = postgres(url.toString(), { max: 4, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['users', 'accounts', 'invitations', 'system_settings', 'auth_events'])
    // Exercise an existing installation and repeated upgrades, preserving users.
    await client`ALTER TABLE users DROP COLUMN mogu_invite_code`
    await client`INSERT INTO users (id, role) VALUES ('admin', 'admin'), ('inviter', 'user'), ('friend', 'user'), ('uninvited', 'user'), ('grandchild', 'user')`
    await upgradeMoguReferral(client)
    await upgradeMoguReferral(client)
    for (const id of ['admin', 'inviter', 'friend', 'uninvited', 'grandchild']) {
      await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES (${`account-${id}`}, ${id}, ${id}, ${`users/${id}`})`
    }
    for (const [id, inviter, invitee] of [['first', 'inviter', 'friend'], ['second', 'friend', 'grandchild']]) {
      await client`INSERT INTO invitations (id, inviter_account_id, invitee_user_id, invitee_account_id, channel, invite_code, reward_status, policy_snapshot)
        VALUES (${id!}, ${`account-${inviter}`}, ${invitee!}, ${`account-${invitee}`}, 'link', 'MINA-CODE', 'unrewarded', ${client.json(defaultInvitePolicy())})`
    }
    repository = new DrizzleMoguReferralRepository(drizzle({ client }) as MinaDbClient)
  })
  afterAll(async () => {
    await client?.end()
    await admin?.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`)
    await admin?.end()
  })

  test('migration preserves users and code assignments update the direct relationship immediately', async () => {
    const service = new MoguReferralService(repository)
    const actor = (userId: string) => ({ userId, role: 'admin' as const, accountId: `account-${userId}` })
    expect(await repository.userCode('friend')).toBe('')
    expect(await repository.userCode('missing')).toBeUndefined()
    await service.saveSettings(actor('admin'), { expectedRevision: 0, config: { portalUrl: 'https://mogu.example/login?from=mina', defaultInviteCode: 'DEFAULT' } })
    await service.saveUserCode(actor('admin'), 'inviter', { inviteCode: 'BEE877GXFNW8' })
    await service.saveUserCode(actor('admin'), 'friend', { inviteCode: 'FRIEND' })
    expect(await service.portalLink(actor('friend'))).toEqual({ url: 'https://mogu.example/login?from=mina&invite_code=BEE877GXFNW8' })
    expect(await service.portalLink(actor('grandchild'))).toEqual({ url: 'https://mogu.example/login?from=mina&invite_code=FRIEND' })
    expect(await service.portalLink(actor('uninvited'))).toEqual({ url: 'https://mogu.example/login?from=mina&invite_code=DEFAULT' })
    await service.saveUserCode(actor('admin'), 'inviter', { inviteCode: '' })
    expect(new URL((await service.portalLink(actor('friend'))).url).searchParams.get('invite_code')).toBe('DEFAULT')
    await client`UPDATE users SET deleted_at = now() WHERE id = 'friend'`
    expect(new URL((await service.portalLink(actor('grandchild'))).url).searchParams.get('invite_code')).toBe('DEFAULT')
    expect(await repository.saveUserCode('friend', 'DELETED', 'admin')).toBe(false)
    const events = await client`SELECT metadata FROM auth_events ORDER BY created_at`
    expect(events.map(row => row.metadata.action)).toEqual(['mogu_referral.update', 'mogu_invite_code.update', 'mogu_invite_code.update', 'mogu_invite_code.update'])
  })

  test('global compare-and-set allows one concurrent writer', async () => {
    const writes = await Promise.all(['A', 'B'].map(defaultInviteCode => repository.saveSettings({
      expectedRevision: 1, config: { portalUrl: 'https://mogu.example/login', defaultInviteCode },
    }, 'admin')))
    expect(writes.filter(Boolean)).toHaveLength(1)
    expect((await repository.settings())?.revision).toBe(2)
  })
})
