import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeModelProgress } from '../../src/db/upgrade-model-progress'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try { await upgradeModelProgress(client); console.log('Independent model progress storage added.') }
finally { await client.end({ timeout: 1 }) }
