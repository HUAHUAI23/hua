import '../../src/config/load-env'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { DEFAULT_DATABASE_URL } from '../../src/config/defaults'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { prepareKnowledgeDatabase } from '../../src/db/knowledge-capabilities'
import { ensureScriptReferenceFunctions, ensureScriptReferenceTriggers } from '../../src/db/script-reference-functions'
import { syncKnowledgeDatabase } from '../../src/db/sync-knowledge'
import { syncInitialKnowledge } from '../../src/modules/knowledge/repositories/initial-knowledge.repository'

const client = postgres(normalizePostgresUrl(process.env.MINA_DATABASE_URL ?? DEFAULT_DATABASE_URL), { max: 1, prepare: false })
try {
  await prepareKnowledgeDatabase(client)
  // Index expressions in schema.ts call these, so they exist before drizzle-kit creates the indexes.
  await ensureScriptReferenceFunctions(client)
  const command = Bun.spawn(['bunx', '--no-install', 'drizzle-kit', 'push', '--config', 'drizzle.config.ts', ...Bun.argv.slice(2)], {
    cwd: new URL('../../', import.meta.url).pathname,
    stdin: 'inherit', stdout: 'inherit', stderr: 'inherit',
  })
  const exitCode = await command.exited
  if (exitCode !== 0) process.exitCode = exitCode
  else {
    // Triggers need their tables, so they follow drizzle-kit (like the knowledge invariants).
    await ensureScriptReferenceTriggers(client)
    await syncKnowledgeDatabase(client)
    const seed = await syncInitialKnowledge(drizzle({ client }))
    console.log('Database schema and knowledge rules synchronized; existing rollout settings preserved.')
    console.log(`Initial knowledge ${seed.installed ? 'installed' : 'already installed'}: ${seed.entities} entries, ${seed.projections} projections. Configure an embedding profile to build its index automatically.`)
  }
} finally { await client.end() }
