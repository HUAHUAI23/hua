import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeChainCallerContext } from '../../src/db/upgrade-chain-caller-context'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeChainCallerContext(client)
  console.log('Chain caller context column is ready.')
} finally { await client.end({ timeout: 1 }) }
