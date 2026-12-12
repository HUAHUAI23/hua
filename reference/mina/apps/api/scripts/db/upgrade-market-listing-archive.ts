import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeMarketListingArchive } from '../../src/db/upgrade-market-listing-archive'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeMarketListingArchive(client)
  console.log('Market listing archive structure is ready.')
} finally { await client.end({ timeout: 1 }) }
