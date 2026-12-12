import postgres from 'postgres'

import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { CREDIT_UNIT_VERSION, upgradeCreditUnit } from '../../src/db/upgrade-credit-unit'

const execute = Bun.argv.includes('--execute')
const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  const result = await upgradeCreditUnit(client, execute)
  if (result.skipped) console.log(`Credit unit migration v${CREDIT_UNIT_VERSION} is already complete.`)
  else if (execute) console.log(`Credit unit migration v${CREDIT_UNIT_VERSION} updated ${result.scaledRuleCount} pricing rules, ${result.scaledListingCount} market listings and settings: ${result.changed.join(', ')}.`)
  else console.log(`Dry run: would scale ${result.scaledRuleCount} pricing rules and ${result.scaledListingCount} market listings and update settings: ${result.changed.join(', ')}. Re-run with --execute to apply.`)
} finally { await client.end({ timeout: 1 }) }
