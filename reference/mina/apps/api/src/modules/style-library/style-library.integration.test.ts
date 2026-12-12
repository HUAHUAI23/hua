import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import { Hono } from 'hono'
import postgres from 'postgres'
import { StyleLibraryAdminInputSchema, type StyleLibraryItem } from '@mina/contracts/modules/style-library'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { upgradeStyleLibrary } from '../../db/upgrade-style-library'
import { HttpError } from '../../lib/http/http-error'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import type { AccountsService } from '../accounts/accounts.service'
import type { AuthActor } from '../accounts/auth-context'
import { DrizzleStyleLibraryRepository } from './drizzle-style-library.repository'
import { createStyleLibraryRoutes } from './style-library.routes'
import { StyleLibraryService } from './style-library.service'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL ?? (process.env.MINA_STYLE_LIBRARY_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const schemaName = `style_library_test_${crypto.randomUUID().replaceAll('-', '')}`
const actor: AuthActor = { accountId: 'owner', userId: 'operator', role: 'operator' }
const base = { name: 'Ink', summary: 'Ink wash.', imagePrompt: 'Ink textures.', videoPrompt: 'Slow camera.' }

describe.skipIf(!databaseUrl)('style library import and image links with PostgreSQL', () => {
  let control: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>
  let repository: DrizzleStyleLibraryRepository, app: Hono
  let role: AuthActor['role'] = 'operator'
  const request = (path: string, input?: unknown, method = input === undefined ? 'GET' : 'POST') => app.request(`/styles${path}`, {
    method, headers: { Authorization: 'Bearer test', 'Content-Type': 'application/json' }, ...(input === undefined ? {} : { body: JSON.stringify(input) }),
  })
  const create = async (extra: Record<string, unknown> = {}) => {
    role = 'operator'
    const response = await request('/admin', { ...base, ...extra })
    expect(response.status).toBe(201)
    return (await response.json() as { item: StyleLibraryItem }).item
  }

  beforeAll(async () => {
    control = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await control.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const url = new URL(normalizePostgresUrl(databaseUrl!)); url.searchParams.set('search_path', schemaName)
    client = postgres(url.toString(), { max: 1, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['users', 'accounts', 'media_objects', 'style_library_templates', 'style_library_tags', 'style_library_template_tags', 'style_library_template_media'])
    await client`INSERT INTO users (id, username, role) VALUES ('operator', 'operator', 'operator')`
    await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES ('owner', 'operator', 'Operations', 'owner')`
    await client`INSERT INTO media_objects (id, account_id, kind, status, bucket, storage_key, url, origin, purpose, retention)
      VALUES ('uploaded', 'owner', 'image', 'ready', 'test', 'test/image.png', 'https://storage.example/image.png', 'user_upload', 'public_library', 'library')`
    // Exercise the additive upgrade against an old table containing a real template.
    await client`ALTER TABLE style_library_templates DROP COLUMN cover_url, DROP COLUMN preview_urls`
    await client`INSERT INTO style_library_templates (id, slug, name, summary, image_profile, video_profile)
      VALUES ('legacy', 'legacy', 'Legacy', 'Keep me', '{"prompt":"Ink"}', '{"prompt":"Slow"}')`
    await upgradeStyleLibrary(client)
    await upgradeStyleLibrary(client)
    repository = new DrizzleStyleLibraryRepository(drizzle({ client }) as MinaDbClient)
    const media = { getMediaObject: async () => ({ id: 'uploaded', kind: 'image', status: 'ready', purpose: 'public_library' }) } as never
    const service = new StyleLibraryService(repository, {} as never, {} as never, media)
    app = new Hono().onError((error, c) => error instanceof HttpError
      ? c.json({ error: { code: error.code } }, error.status)
      : c.json({ error: { message: error.message } }, 500))
      .route('/styles', createStyleLibraryRoutes(service, { getActorForSessionToken: async () => ({ ...actor, role }) } as unknown as AccountsService, {} as never))
  }, 30_000)
  afterAll(async () => {
    if (client) await client.end()
    if (control) { await control.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await control.end() }
  })

  test('upgrades old templates without changing their contents and can be run twice', async () => {
    expect(await repository.find('legacy', true)).toMatchObject({ name: 'Legacy', summary: 'Keep me', media: [], previewUrls: [] })
  })

  test('operators and administrators may publish and read templates with no images', async () => {
    for (const nextRole of ['operator', 'admin'] as const) {
      role = nextRole
      const response = await request('/admin', { ...base, status: 'published', visible: true })
      expect(response.status).toBe(201)
      const { item } = await response.json() as { item: StyleLibraryItem }
      expect(item.media).toEqual([])
      expect((await repository.find(item.id))?.media).toEqual([])
    }
  })

  test('stores cover and preview URLs, deduplicates the gallery, and preserves them on edit', async () => {
    const coverUrl = 'https://images.example/cover.jpg', preview = 'https://images.example/preview.jpg'
    const item = await create({ coverUrl, previewUrls: [preview, coverUrl, preview], status: 'published', visible: true })
    expect(item.media.map(media => media.url)).toEqual([coverUrl, preview])
    expect(item.media.every(media => media.source === 'external')).toBe(true)
    expect(await repository.find(item.id)).toMatchObject({ coverUrl, previewUrls: [preview, coverUrl] })
    const update = await request(`/admin/${item.id}`, { ...base, name: 'Edited', coverUrl, previewUrls: [preview] }, 'PUT')
    expect(update.status).toBe(200)
    expect(await repository.find(item.id, true)).toMatchObject({ name: 'Edited', coverUrl, previewUrls: [preview] })
    // Omitting links in a full update clears them rather than retaining stale values.
    await request(`/admin/${item.id}`, base, 'PUT')
    expect(await repository.find(item.id, true)).toMatchObject({ media: [], previewUrls: [] })
  })

  test('uses a preview when no cover is provided and keeps uploaded media working alongside links', async () => {
    const preview = 'https://images.example/preview-only.jpg'
    const item = await create({ previewUrls: [preview], media: [{ mediaObjectId: 'uploaded', role: 'cover', sortOrder: 0 }] })
    expect(item.media[0]).toMatchObject({ id: 'uploaded', role: 'cover', url: `/api/style-library/${item.id}/media/uploaded` })
    expect(item.media[1]).toMatchObject({ url: preview, source: 'external' })
    const externalOnly = await create({ previewUrls: [preview], status: 'published', visible: true })
    expect(externalOnly.media[0]?.url).toBe(preview)
    expect(await repository.permanentRemovalMedia(item.id)).toEqual([{ id: 'uploaded', accountId: 'owner' }])
    const draft = await create({ coverUrl: preview })
    expect(await repository.permanentRemovalMedia(draft.id)).toEqual([])
  })

  test('refuses ordinary users and invalid URLs at the API boundary', async () => {
    role = 'user'
    expect((await request('/admin', base)).status).toBe(403)
    role = 'operator'
    expect((await request('/admin', { ...base, coverUrl: 'javascript:alert(1)' })).status).toBe(400)
    expect((await request('/admin', { ...base, previewUrls: ['file:///etc/passwd'] })).status).toBe(400)
    expect(StyleLibraryAdminInputSchema.parse(base).status).toBe('draft')
  })
})
