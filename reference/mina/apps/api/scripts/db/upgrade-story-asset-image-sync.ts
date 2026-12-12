import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeStoryAssetImageSync } from '../../src/db/upgrade-story-asset-image-sync'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try { await upgradeStoryAssetImageSync(client); console.log('Silent story asset image synchronization schema installed.') }
finally { await client.end({ timeout: 1 }) }
