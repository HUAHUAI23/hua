import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'

import type { SaveWorkspacePromotionsConfig } from '@mina/contracts/modules/workspace-promotions'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import type { AuthActor } from '../accounts/auth-context'
import { WorkspacePromotionsService, createWorkspacePromotionsSettings, type WorkspacePromotionMedia } from './workspace-promotions.service'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `workspace_promo_${crypto.randomUUID().replaceAll('-', '')}`
const admin: AuthActor = { userId: 'u_admin', accountId: 'a_admin', role: 'admin' }
const operator: AuthActor = { userId: 'u_operator', accountId: 'a_operator', role: 'operator' }
const member: AuthActor = { userId: 'u_member', accountId: 'a_member', role: 'user' }

describe.skipIf(!databaseUrl)('workspace promotions with isolated PostgreSQL', () => {
  let control: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  const discarded: string[] = []
  const media: WorkspacePromotionMedia = {
    assertImage: async (accountId, mediaObjectId) => { if (!mediaObjectId.startsWith(`${accountId}:`)) throw new Error('not yours') },
    readBody: async (_ownerAccountId, mediaObjectId) => ({ body: new TextEncoder().encode(mediaObjectId), mimeType: 'image/webp' }),
    discard: async (_ownerAccountId, mediaObjectId) => { discarded.push(mediaObjectId) },
  }
  let service: WorkspacePromotionsService

  beforeAll(async () => {
    control = postgres(databaseUrl!, { max: 1, prepare: false, onnotice() {} })
    await control.unsafe(`CREATE SCHEMA "${scope}"`)
    const url = new URL(databaseUrl!); url.searchParams.set('search_path', scope)
    client = postgres(url.toString(), { max: 5, prepare: false, onnotice() {} })
    await createSchemaTables(client, ['users', 'accounts', 'system_settings', 'auth_events'])
    for (const actor of [admin, operator, member]) await client`INSERT INTO users(id,email,role) VALUES (${actor.userId},${`${actor.userId}@example.test`},${actor.role})`
    db = drizzle({ client }) as unknown as MinaDbClient
    service = new WorkspacePromotionsService(createWorkspacePromotionsSettings(db), media)
  })

  afterAll(async () => {
    if (client) await client.end()
    if (control) { await control.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await control.end() }
  })

  test('only operators can save; enabled promotions publish and replaced images are released', async () => {
    expect((await service.publicView()).modal).toBeNull()
    const initial = await service.adminView(admin)
    const input: SaveWorkspacePromotionsConfig = {
      expectedRevision: initial.revision,
      modal: {
        enabled: true,
        destination: 'membership',
        cooldown: '6h',
        copy: { labelZhHans: '查看会员', labelEn: 'Explore membership' },
        images: { light: { outputMediaObjectId: 'a_operator:output-light', sourceMediaObjectId: 'a_operator:source-light', crop: { x: 0, y: 0, width: 800, height: 1_000 } }, dark: { outputMediaObjectId: 'a_operator:output-dark', sourceMediaObjectId: 'a_operator:source-dark', crop: { x: 0, y: 0, width: 800, height: 1_000 } } },
      },
      banner: { enabled: true, destination: 'credit_top_up', cooldown: '3h', copy: { labelZhHans: '去充值', labelEn: 'Top up' } },
    }
    await expect(service.save(member, input)).rejects.toMatchObject({ status: 403 })
    const saved = await service.save(operator, input)
    expect(saved.config.modal.images.light?.output.ownerAccountId).toBe(operator.accountId)
    expect(saved.config.modal.images.dark?.output.ownerAccountId).toBe(operator.accountId)
    expect(saved.imageUrls.light).toContain('output-light')
    expect(saved.imageUrls.dark).toContain('output-dark')
    expect((await service.publicView()).banner?.destination).toBe('credit_top_up')
    expect(new TextDecoder().decode((await service.image('light')).body)).toBe('a_operator:output-light')
    expect(new TextDecoder().decode((await service.image('dark')).body)).toBe('a_operator:output-dark')
    await expect(service.save(admin, { ...input, modal: { ...input.modal, images: { ...input.modal.images, light: { ...input.modal.images.light!, outputMediaObjectId: 'a_operator:foreign', sourceMediaObjectId: 'a_operator:source-light' } } }, expectedRevision: saved.revision })).rejects.toMatchObject({ code: 'WORKSPACE_PROMOTION_IMAGE_INVALID' })

    const disabled = await service.save(admin, {
      expectedRevision: saved.revision,
      modal: { ...saved.config.modal, enabled: false, images: { light: null, dark: null } },
      banner: saved.config.banner,
    })
    expect(disabled.config.modal.images).toEqual({ light: null, dark: null })
    expect(disabled.config.modal.enabled).toBe(false)
    expect(discarded.toSorted()).toEqual(['a_operator:output-dark', 'a_operator:output-light', 'a_operator:source-dark', 'a_operator:source-light'])
  })
})
