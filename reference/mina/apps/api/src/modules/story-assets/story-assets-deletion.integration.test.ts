import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { normalizePostgresUrl } from '../../db/database-url'
import { DrizzleStoryAssetsRepository } from './story-assets.drizzle-repository'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `asset_delete_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!url)('state deletion repairs episode usages atomically', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, repository: DrizzleStoryAssetsRepository
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(url!), { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(normalizePostgresUrl(url!)); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 1, onnotice: () => {} })
    repository = new DrizzleStoryAssetsRepository(drizzle({ client }))
    await client`CREATE TABLE story_asset_variants (id text PRIMARY KEY, account_id text, story_asset_id text,
      inherits_from_variant_id text, deleted_at timestamptz, updated_at timestamptz)`
    await client`CREATE TABLE story_asset_images (id text PRIMARY KEY, account_id text, story_asset_id text,
      variant_id text, deleted_at timestamptz, updated_at timestamptz)`
    await client`CREATE TABLE episode_assets (episode_id text, account_id text, story_asset_id text,
      usages jsonb, updated_at timestamptz)`
    await client`INSERT INTO story_asset_variants (id, account_id, story_asset_id, inherits_from_variant_id)
      VALUES ('base', 'owner', 'hero', null), ('old', 'owner', 'hero', 'base'), ('child', 'owner', 'hero', 'old')`
    await client`INSERT INTO story_asset_images (id, account_id, story_asset_id, variant_id)
      VALUES ('old-img', 'owner', 'hero', 'old'), ('keep-img', 'owner', 'hero', 'child')`
    const usages = [{ variantId: 'old', segmentKey: '1-1' }, { variantId: 'child', segmentKey: '1-2', renderKeys: ['side'] }]
    await client`INSERT INTO episode_assets VALUES
      ('episode1', 'owner', 'hero', ${JSON.stringify(usages)}::jsonb, null),
      ('episode2', 'owner', 'hero', ${JSON.stringify(usages)}::jsonb, null),
      ('unrelated', 'other', 'hero', ${JSON.stringify(usages)}::jsonb, null)`
  })
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end({ timeout: 1 }) }
  })
  test('rolls back episode and image changes when deletion fails', async () => {
    await client`ALTER TABLE story_asset_variants ADD CONSTRAINT reject_delete CHECK (deleted_at IS NULL)`
    await expect(repository.softDeleteVariant({ accountId: 'owner', storyAssetId: 'hero', variantId: 'old', timestamp: new Date().toISOString() })).rejects.toThrow()
    expect((await client`SELECT usages FROM episode_assets WHERE episode_id = 'episode1'`)[0]?.usages).toHaveLength(2)
    expect((await client`SELECT deleted_at FROM story_asset_images WHERE id = 'old-img'`)[0]?.deleted_at).toBeNull()
    await client`ALTER TABLE story_asset_variants DROP CONSTRAINT reject_delete`
  })
  test('removes only the deleted state’s usages, across episodes, preserving other states and tenants', async () => {
    expect(await repository.softDeleteVariant({ accountId: 'owner', storyAssetId: 'hero', variantId: 'old', timestamp: new Date().toISOString() })).toBe(true)
    const links = await client`SELECT episode_id, usages FROM episode_assets ORDER BY episode_id`
    expect(links[0]).toEqual({ episode_id: 'episode1', usages: [{ variantId: 'child', segmentKey: '1-2', renderKeys: ['side'] }] })
    expect(links[1]?.usages).toEqual(links[0]?.usages)
    expect(links[2]?.usages).toHaveLength(2)
    const states = await client`SELECT id FROM story_asset_variants WHERE deleted_at IS NULL ORDER BY id`
    expect(states.map(row => row.id)).toEqual(['base', 'child'])
    expect((await client`SELECT id FROM story_asset_images WHERE deleted_at IS NULL`).map(row => row.id)).toEqual(['keep-img'])
    expect((await client`SELECT inherits_from_variant_id FROM story_asset_variants WHERE id = 'child'`)[0]?.inherits_from_variant_id).toBe('base')
  })
})
