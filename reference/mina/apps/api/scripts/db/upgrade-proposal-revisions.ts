import postgres from 'postgres'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeProposalRevisions } from '../../src/db/upgrade-proposal-revisions'

const client = postgres(normalizePostgresUrl(apiEnv.databaseUrl), { max: 1, prepare: false })
try { await upgradeProposalRevisions(client); console.log('Proposal revision structures added and backfilled.') }
finally { await client.end({ timeout: 1 }) }
