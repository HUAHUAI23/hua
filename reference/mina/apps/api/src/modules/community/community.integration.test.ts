import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import type { SaveCommunityChannel } from '@mina/contracts/modules/community'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import type { AuthActor } from '../accounts/auth-context'
import { createCommunityRoutes } from './community.routes'
import { CommunityService, createCommunitySettings, type CommunityMedia } from './community.service'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `community_${crypto.randomUUID().replaceAll('-', '')}`
const DAY = 86_400_000
const admin: AuthActor = { userId: 'u_admin', accountId: 'a_admin', role: 'admin' }
const other: AuthActor = { userId: 'u_other', accountId: 'a_other', role: 'admin' }
const member: AuthActor = { userId: 'u_member', accountId: 'a_member', role: 'user' }
const operator: AuthActor = { userId: 'u_operator', accountId: 'a_operator', role: 'operator' }

describe.skipIf(!databaseUrl)('community channels with isolated PostgreSQL', () => {
  let control: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  let now = Date.parse('2026-10-20T00:00:00Z')
  const discarded: string[] = []
  /** Every image belongs to the account named in its id: `a_admin:qr1`. */
  const media: CommunityMedia = {
    assertImage: async (accountId, id) => { if (!id.startsWith(`${accountId}:`)) throw new Error('not yours') },
    readBody: async () => ({ body: new Uint8Array([1]), mimeType: 'image/png' }),
    discard: async (_owner, id) => { discarded.push(id) },
  }
  let service: CommunityService
  const crop = { x: 10, y: 20, size: 300 }
  const wechat = (image: SaveCommunityChannel['image'], enabled = true): SaveCommunityChannel =>
    ({ kind: 'wechat_group', enabled, handle: '', image, validity: { kind: 'days', days: 7 } })
  const douyin: SaveCommunityChannel = { kind: 'douyin', enabled: false, handle: '71902733929', image: null, validity: { kind: 'forever' } }
  const save = async (actor: AuthActor, channels: SaveCommunityChannel[]) =>
    service.save(actor, { channels, expectedRevision: (await service.adminView(admin)).revision })

  beforeAll(async () => {
    control = postgres(databaseUrl!, { max: 1, prepare: false, onnotice() {} })
    await control.unsafe(`CREATE SCHEMA "${scope}"`)
    const url = new URL(databaseUrl!); url.searchParams.set('search_path', scope)
    client = postgres(url.toString(), { max: 5, prepare: false, onnotice() {} })
    await createSchemaTables(client, ['users', 'accounts', 'system_settings', 'auth_events'])
    for (const actor of [admin, other, member, operator]) await client`INSERT INTO users(id,email,role) VALUES (${actor.userId},${`${actor.userId}@example.test`},${actor.role})`
    db = drizzle({ client }) as unknown as MinaDbClient
    service = new CommunityService(createCommunitySettings(db), media, () => now)
  })
  afterAll(async () => {
    if (client) await client.end()
    if (control) { await control.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await control.end() }
  })

  test('nothing is offered until a channel is switched on with a code', async () => {
    expect(service.visible()).toBe(false)
    expect(service.publicView().channels).toEqual([])
    await expect(save(admin, [wechat(null), douyin])).rejects.toMatchObject({ code: 'COMMUNITY_IMAGE_REQUIRED' })
    await expect(save(member, [wechat(null, false), douyin])).rejects.toMatchObject({ status: 403 })
    // Operators run the community page as administrators do.
    expect((await save(operator, [wechat(null, false), douyin])).channels).toHaveLength(2)
  })

  test('a saved code is public; another administrator may cut it again without restarting its validity', async () => {
    const saved = await save(admin, [wechat({ qrMediaObjectId: 'a_admin:qr1', sourceMediaObjectId: 'a_admin:src1', crop }), douyin])
    const channel = saved.channels.find(item => item.kind === 'wechat_group')!
    expect(channel.image?.qr).toEqual({ mediaObjectId: 'a_admin:qr1', ownerAccountId: 'a_admin' })
    expect(channel.validUntil).toBe(new Date(now + 7 * DAY).toISOString())
    // Administrators read the code and its original through the API, whoever uploaded them.
    expect(channel.qrUrl).toBe('/api/admin/community/channels/wechat_group/qr?v=a_admin:qr1')
    expect((await service.adminImage(other, 'wechat_group', 'source')).mimeType).toBe('image/png')
    await expect(service.adminImage(member, 'wechat_group', 'qr')).rejects.toMatchObject({ status: 403 })
    expect(service.visible()).toBe(true)
    expect(service.publicView().channels).toEqual([{ kind: 'wechat_group', handle: '', expired: false, imageUrl: '/api/community/channels/wechat_group/image?v=a_admin:qr1' }])
    const response = await createCommunityRoutes(service).request('/channels/wechat_group/image')
    expect(response.status).toBe(200)
    expect(response.headers.get('content-type')).toBe('image/png')

    // Someone else's image never gets in.
    await expect(save(other, [wechat({ qrMediaObjectId: 'a_admin:qr9', sourceMediaObjectId: 'a_admin:src1', crop }), douyin])).rejects.toThrow('not yours')
    // A new cut of the same original: the old cut goes, the original and its validity stay.
    now += DAY
    const recut = await save(other, [wechat({ qrMediaObjectId: 'a_other:qr2', sourceMediaObjectId: 'a_admin:src1', crop: { ...crop, x: 12 } }), douyin])
    const after = recut.channels.find(item => item.kind === 'wechat_group')!
    expect(after.image?.source.ownerAccountId).toBe('a_admin')
    expect(after.image?.qr.ownerAccountId).toBe('a_other')
    expect(after.validUntil).toBe(channel.validUntil)
    expect(discarded).toEqual(['a_admin:qr1'])
  })

  test('an expired code is announced, not served; a new original starts the validity over', async () => {
    now += 7 * DAY
    expect(service.publicView().channels).toEqual([{ kind: 'wechat_group', handle: '', expired: true, imageUrl: null }])
    await expect(service.image('wechat_group')).rejects.toMatchObject({ status: 404 })
    expect((await service.adminView(admin)).channels[0]!.expired).toBe(true)

    discarded.length = 0
    const replaced = await save(admin, [wechat({ qrMediaObjectId: 'a_admin:qr3', sourceMediaObjectId: 'a_admin:src3', crop }), douyin])
    expect(replaced.channels[0]).toMatchObject({ expired: false, validUntil: new Date(now + 7 * DAY).toISOString() })
    expect(discarded.toSorted()).toEqual(['a_admin:src1', 'a_other:qr2'])
  })
})
