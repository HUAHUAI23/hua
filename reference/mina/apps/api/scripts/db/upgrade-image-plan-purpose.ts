import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeImagePlanPurpose } from '../../src/db/upgrade-image-plan-purpose'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  console.log(`Updated ${await upgradeImagePlanPurpose(client)} image plans.`)
} finally {
  await client.end()
}
