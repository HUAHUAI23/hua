import postgres from 'postgres'
import { upgradeProposalRetention } from '../../src/db/upgrade-proposal-retention'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try {
  await upgradeProposalRetention(client)
  console.log('Proposal availability and reference indexes upgraded. No copies expired.')
} finally { await client.end({ timeout: 1 }) }
