import '../../src/config/load-env'
import postgres from 'postgres'
import { DEFAULT_DATABASE_URL } from '../../src/config/defaults'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { syncKnowledgeDatabase } from '../../src/db/sync-knowledge'

const client = postgres(normalizePostgresUrl(process.env.MINA_DATABASE_URL ?? DEFAULT_DATABASE_URL), { max: 1, prepare: false })
try {
  await syncKnowledgeDatabase(client)
  console.log('Knowledge rules and singleton defaults synchronized; existing data and settings preserved.')
} finally { await client.end() }
