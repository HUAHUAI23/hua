import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeMembershipImports } from '../../src/db/upgrade-membership-imports'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeMembershipImports(client)
  console.log('Membership grant batch tables are ready.')
} finally { await client.end({ timeout: 1 }) }
