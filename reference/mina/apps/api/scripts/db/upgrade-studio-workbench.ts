import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeStudioWorkbench } from '../../src/db/upgrade-studio-workbench'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeStudioWorkbench(client)
  console.log('Production workbench schema upgraded. Existing scripts and episode IDs preserved.')
} finally { await client.end({ timeout: 1 }) }
