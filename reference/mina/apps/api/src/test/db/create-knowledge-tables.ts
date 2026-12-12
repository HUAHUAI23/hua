import type { Sql } from 'postgres'
import { minaTableNames } from '../../db/schema-tables'
import { syncKnowledgeDatabase } from '../../db/sync-knowledge'
import { createSchemaTables } from './create-schema-tables'

/** Module fixtures provide their own assistant run table; all knowledge DDL is real. */
export async function createKnowledgeTables(client: Sql) {
  await createSchemaTables(client, minaTableNames.filter(name => name.startsWith('knowledge_')), ['chat_assistant_runs'])
  await syncKnowledgeDatabase(client)
}
