import '../../src/config/load-env'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { DEFAULT_DATABASE_URL } from '../../src/config/defaults'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { initialKnowledgeSummary } from '../../src/modules/knowledge/seeds/initial-knowledge'
import { syncInitialKnowledge } from '../../src/modules/knowledge/repositories/initial-knowledge.repository'

const args = Bun.argv.slice(2)
if (args.some(arg => arg !== '--dry-run')) throw new Error('Usage: bun run db:seed:knowledge [--dry-run]')
if (args.includes('--dry-run')) {
  console.log(JSON.stringify({ ...initialKnowledgeSummary(), dryRun: true }, null, 2))
} else {
  const client = postgres(normalizePostgresUrl(process.env.MINA_DATABASE_URL ?? DEFAULT_DATABASE_URL), { max: 1, prepare: false })
  try {
    console.log(JSON.stringify(await syncInitialKnowledge(drizzle({ client })), null, 2))
    console.log('Initial knowledge synchronized. The running API will index it after an embedding profile is configured; activation remains in the knowledge admin console.')
  } finally { await client.end() }
}
