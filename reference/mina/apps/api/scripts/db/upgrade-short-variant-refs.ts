import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeShortVariantRefs } from '../../src/db/upgrade-short-variant-refs'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeShortVariantRefs(client)
  console.log('State refs are now unique per asset scope. Existing refs, storyboards and canvases preserved.')
} finally { await client.end({ timeout: 1 }) }
