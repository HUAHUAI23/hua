import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeAssetProduction } from '../../src/db/upgrade-asset-production'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeAssetProduction(client)
  console.log('Asset production metadata and episode usages are ready. Existing assets, images and canvases preserved.')
} finally { await client.end({ timeout: 1 }) }
