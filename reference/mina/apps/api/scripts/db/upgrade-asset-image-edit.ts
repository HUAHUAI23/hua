import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeAssetImageEdit } from '../../src/db/upgrade-asset-image-edit'

const url = normalizePostgresUrl(apiEnv.databaseUrl)
const target = new URL(url)
console.log(`Upgrading ${target.hostname}:${target.port}${target.pathname}`)
const client = postgres(url, { max: 1, prepare: false, onnotice: () => {} })
try {
  await upgradeAssetImageEdit(client)
  const [column] = await client`SELECT data_type, is_nullable, column_default FROM information_schema.columns
    WHERE table_schema = current_schema() AND table_name = 'story_asset_image_sync_jobs' AND column_name = 'replace_primary'`
  console.log(column ? `Asset image edit structure is ready (replace_primary ${column.data_type}, nullable ${column.is_nullable}, default ${column.column_default}).`
    : 'No story_asset_image_sync_jobs table here; nothing to upgrade.')
} finally { await client.end({ timeout: 1 }) }
