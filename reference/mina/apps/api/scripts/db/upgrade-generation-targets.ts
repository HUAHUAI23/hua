import postgres from 'postgres'
import { upgradeGenerationTargets } from '../../src/db/upgrade-generation-targets'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeGenerationTargets(client)
  console.log('Generation targets upgraded. Draft text and execution ownership preserved.')
} finally { await client.end({ timeout: 1 }) }
