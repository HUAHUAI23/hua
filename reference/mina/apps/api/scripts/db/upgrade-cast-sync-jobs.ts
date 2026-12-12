import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeCastSyncJobs } from '../../src/db/upgrade-cast-sync-jobs'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try { await upgradeCastSyncJobs(client); console.log('Durable character indexing jobs added.') }
finally { await client.end({ timeout: 1 }) }
