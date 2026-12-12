import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { normalizePostgresUrl } from './database-url'
import { upgradeQualityReviewSwitch } from './upgrade-quality-review-switch'
import { createSchemaTables } from '../test/db/create-schema-tables'

const url = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const suffix = crypto.randomUUID().replaceAll('-', '')
const tables = ['accounts', 'projects', 'workflows', 'generation_profiles']

describe.skipIf(!url)('quality review switch additive upgrade', () => {
  let admin: postgres.Sql, upgraded: postgres.Sql, fresh: postgres.Sql
  const columns = async (client: postgres.Sql) => (await client`SELECT column_name, data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema=current_schema() AND table_name='generation_profiles' ORDER BY column_name`).map(row => Object.values(row).join('|'))
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(url!), { max: 1, prepare: false, onnotice: () => {} })
    const open = async (name: string) => {
      await admin.unsafe(`CREATE SCHEMA "${name}"`)
      const scoped = new URL(normalizePostgresUrl(url!)); scoped.searchParams.set('search_path', name)
      return postgres(scoped.toString(), { max: 2, prepare: false, onnotice: () => {} })
    }
    upgraded = await open(`review_switch_old_${suffix}`); fresh = await open(`review_switch_new_${suffix}`)
    await createSchemaTables(upgraded, tables)
    await upgraded`ALTER TABLE generation_profiles DROP COLUMN quality_review`
    await createSchemaTables(fresh, tables)
    await upgraded`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES ('account', 'user', 'Test', 'test/account')`
    await upgraded`INSERT INTO generation_profiles (id, account_id, shot_continuity) VALUES ('profile', 'account', false)`
  })
  afterAll(async () => {
    await upgraded?.end({ timeout: 1 }); await fresh?.end({ timeout: 1 })
    await admin?.unsafe(`DROP SCHEMA IF EXISTS "review_switch_old_${suffix}" CASCADE`)
    await admin?.unsafe(`DROP SCHEMA IF EXISTS "review_switch_new_${suffix}" CASCADE`)
    await admin?.end({ timeout: 1 })
  })

  test('adds the column as a fresh schema has it, twice without harm, and existing layers follow the level above', async () => {
    await upgradeQualityReviewSwitch(upgraded)
    await upgradeQualityReviewSwitch(upgraded)
    expect(await columns(upgraded)).toEqual(await columns(fresh))
    const [row] = await upgraded`SELECT shot_continuity, quality_review FROM generation_profiles WHERE id = 'profile'`
    expect(row).toEqual({ shot_continuity: false, quality_review: null })
  })
})
