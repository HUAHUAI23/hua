import postgres from 'postgres'
import { upgradeDocumentHistoryRetention } from '../../src/db/upgrade-document-history-retention'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try { await upgradeDocumentHistoryRetention(client); console.log('Document history availability upgraded. No versions expired.') }
finally { await client.end({ timeout: 1 }) }
