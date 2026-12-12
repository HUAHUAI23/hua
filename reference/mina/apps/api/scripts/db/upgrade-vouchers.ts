import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeVouchers } from '../../src/db/upgrade-vouchers'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeVouchers(client)
  console.log('Voucher batch and redemption tables are ready.')
} finally {
  await client.end({ timeout: 1 })
}
