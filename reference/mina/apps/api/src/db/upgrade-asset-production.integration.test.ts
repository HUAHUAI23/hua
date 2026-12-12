import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { normalizePostgresUrl } from './database-url'
import { upgradeAssetProduction } from './upgrade-asset-production'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `asset_production_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!url)('asset production additive migration', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(url!), { max: 1, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const scoped = new URL(normalizePostgresUrl(url!)); scoped.searchParams.set('search_path', scope)
    client = postgres(scoped.toString(), { max: 1, onnotice: () => {} })
    await client`CREATE TABLE story_asset_variants (id text PRIMARY KEY, is_default boolean, description text)`
    await client`CREATE TABLE episode_assets (id text PRIMARY KEY, variant_id text)`
    await client`INSERT INTO story_asset_variants VALUES ('old', true, '旧教室')`
    await client`INSERT INTO episode_assets VALUES ('episode', 'old')`
  })
  afterAll(async () => {
    await client?.end({ timeout: 1 })
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end({ timeout: 1 }) }
  })
  test('is idempotent, preserves old defaults and treats missing metadata as unknown', async () => {
    await upgradeAssetProduction(client)
    await upgradeAssetProduction(client)
    expect([...(await client`SELECT * FROM story_asset_variants`)]).toEqual([{ id: 'old', is_default: true, description: '旧教室', production_context: null }])
    expect([...(await client`SELECT * FROM episode_assets`)]).toEqual([{ id: 'episode', variant_id: 'old', usages: null }])
    const context = { population: { mode: 'extras', description: '同班学生按座位分布' }, references: [{ renderKey: 'blackboard', title: '黑板正面', description: '讲台方向' }] }
    const usages = [{ variantId: 'old', shotId: 'shot_3', renderKeys: ['blackboard'] }]
    await client`UPDATE story_asset_variants SET production_context = ${client.json(context)}`
    await client`UPDATE episode_assets SET usages = ${client.json(usages)}`
    expect((await client`SELECT production_context FROM story_asset_variants`)[0]?.production_context).toEqual(context)
    expect((await client`SELECT usages FROM episode_assets`)[0]?.usages).toEqual(usages)
  })
})
