import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeProductHelp } from '../../src/db/upgrade-product-help'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeProductHelp(client)
  console.log('Help assistant structure is ready.')
} finally { await client.end({ timeout: 1 }) }
