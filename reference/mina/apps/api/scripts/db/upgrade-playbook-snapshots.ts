import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradePlaybookSnapshots } from '../../src/db/upgrade-playbook-snapshots'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try { await upgradePlaybookSnapshots(client); console.log('Pinned playbook snapshots normalized.') }
finally { await client.end({ timeout: 1 }) }
