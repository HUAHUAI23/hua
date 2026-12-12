import postgres from 'postgres'
import { upgradeTaskExecution } from '../../src/db/upgrade-task-execution'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeTaskExecution(client)
  console.log('Task execution fencing upgraded. Existing task data preserved.')
} finally { await client.end({ timeout: 1 }) }
