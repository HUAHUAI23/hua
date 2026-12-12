import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { DrizzleAssetLibraryRepository } from './asset-library.drizzle-repository'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `text_assets_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!url)('text assets PostgreSQL persistence', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, repository: DrizzleAssetLibraryRepository
  const timestamp = '2026-10-13T00:00:00.000Z'
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(normalizePostgresUrl(url!)); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 1, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['accounts', 'media_objects', 'asset_library_folders', 'asset_library_items', 'asset_tags', 'asset_library_item_tags'])
    await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES ('a', 'u', 'Account', 'a'), ('b', 'v', 'Other', 'b')`
    await client`INSERT INTO media_objects (id, account_id, kind, status, bucket, storage_key, url, origin, purpose, retention)
      VALUES ('media', 'a', 'image', 'ready', 'media', 'a/media', 'mina://media/media', 'user_upload', 'asset_library', 'library')`
    await client`INSERT INTO asset_library_items (id, account_id, media_object_id, display_name, source_type) VALUES ('legacy', 'a', 'media', 'Legacy media', 'local_upload')`
    repository = new DrizzleAssetLibraryRepository(drizzle({ client }) as MinaDbClient)
  }, 30_000)
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end({ timeout: 1 }) }
  })
  test('media-backed assets remain readable and text constraints reject absent or mixed content', async () => {
    expect((await repository.findItemById('a', 'legacy'))?.mediaObjectId).toBe('media')
    await expect(Promise.resolve(client`INSERT INTO asset_library_items (id, account_id, display_name, source_type) VALUES ('empty', 'a', 'Empty', 'local_upload')`)).rejects.toMatchObject({ code: '23514' })
    await expect(Promise.resolve(client`INSERT INTO asset_library_items (id, account_id, media_object_id, text_content, display_name, source_type) VALUES ('mixed', 'a', 'media', 'Text', 'Mixed', 'local_upload')`)).rejects.toMatchObject({ code: '23514' })
  }, 15_000)
  test('text participates in the same tagged, paginated, account-scoped reads and updates', async () => {
    const tags = await repository.ensureSystemTags('a', timestamp)
    const styleTag = tags.find(tag => tag.systemKey === 'image_style')!
    const text = await repository.createItem({ accountId: 'a', id: 'text', displayName: 'Text style', textContent: 'Soft light', sourceType: 'local_upload', sourceRef: {}, tagIds: [styleTag.id], timestamp })
    expect(text.mediaObject).toBeUndefined()
    expect(text.textContent).toBe('Soft light')
    const list = (extra: { kind?: 'text' | 'image'; tagIds?: string[]; cursor?: string } = {}) => repository.listItems({ accountId: 'a', limit: 1, sort: 'name', tagMatch: 'all', tagIds: [], ...extra })
    expect((await list({ kind: 'text', tagIds: [styleTag.id] })).items.map(item => item.id)).toEqual(['text'])
    expect((await list({ kind: 'image' })).items.map(item => item.id)).toEqual(['legacy'])
    const first = await list()
    expect(first.nextCursor).toBeDefined()
    expect((await list({ cursor: first.nextCursor! })).items.map(item => item.id)).toEqual(['text'])
    expect(await repository.findItemById('b', 'text')).toBeUndefined()
    expect((await repository.listItems({ accountId: 'b', limit: 10, sort: 'recent', tagMatch: 'all', tagIds: [] })).items).toEqual([])
    await repository.updateItem({ accountId: 'a', itemId: 'text', textContent: 'New style', tagIds: [], timestamp })
    const used = await repository.useItem({ accountId: 'a', itemId: 'text', timestamp })
    expect(used?.textContent).toBe('New style')
    expect(used?.usageCount).toBe(1)
    expect(used?.tags).toEqual([])
    await repository.deleteItem({ accountId: 'a', itemId: 'text', timestamp })
    expect((await list({ kind: 'text' })).items).toEqual([])
    expect(await repository.findItemById('a', 'text')).toBeUndefined()
  })
})
