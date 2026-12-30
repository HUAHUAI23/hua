import { getTableName, isTable } from 'drizzle-orm'
import type { Sql } from 'postgres'
import * as schema from '../../db/schema'
import { SCRIPT_BASIS_HOLDERS, ensureScriptReferenceFunctions, ensureScriptReferenceTriggers } from '../../db/script-reference-functions'

/** Build fresh test tables from the same definitions used by db:push. The
 * caller supplies a connection scoped to an isolated, empty PostgreSQL schema.
 * Module fixtures keep FKs between selected tables and explicitly supplied
 * existing tables; all checks and indexes remain in effect. */
/** Tables a selected table's own reads always join: building one without the other breaks its queries. */
const IMPLIED_TABLES: Readonly<Record<string, readonly string[]>> = {
  // Stage reads pin market methods through the shared snapshot table.
  script_stage_runs: ['script_shared_playbook_snapshots'],
  agent_sessions: ['editroom_materials', 'agent_execution_plans', 'agent_execution_targets'],
  workflow_run_node_tasks: ['story_asset_image_sync_jobs', 'story_asset_image_receipts'],
  story_asset_image_sync_jobs: ['story_asset_image_receipts'],
  // Their triggers write the derived basis links.
  ...Object.fromEntries(SCRIPT_BASIS_HOLDERS.map(holder => [holder.table, ['script_basis_links']])),
}

export async function createSchemaTables(client: Sql, requestedTableNames: readonly string[], existingTableNames: readonly string[] = []) {
  const tableNames = [...new Set(requestedTableNames.flatMap(name => [name, ...(IMPLIED_TABLES[name] ?? [])]))]
  const selected = new Set(tableNames)
  const tables = Object.fromEntries(Object.entries(schema).filter(([, value]) => isTable(value) && selected.has(getTableName(value))))
  if (Object.keys(tables).length !== selected.size) throw new Error('Unknown test schema table')
  const [scope] = await client<{ current_schema: string | null }[]>`SELECT current_schema()`
  if (!scope?.current_schema || scope.current_schema === 'public') throw new Error('Test tables require an isolated schema')
  // vector is installed once in public by the test database administrator;
  // all test tables still go into the caller's isolated schema.
  if (selected.has('knowledge_embeddings')) {
    await client`SELECT set_config('search_path', quote_ident(${scope.current_schema}) || ',public', false)`
  }
  // Their reference indexes and basis triggers call schema functions, created like db:push does.
  const referencing = ['script_checkpoints', 'script_generation_rounds', 'script_basis_links'].some(name => selected.has(name))
  if (referencing) await ensureScriptReferenceFunctions(client)
  const { generateDrizzleJson, generateMigration } = await import('drizzle-kit/api-postgres')
  const snapshot = await generateDrizzleJson(tables)
  const referenced = new Set([...tableNames, ...existingTableNames])
  snapshot.ddl = snapshot.ddl.filter((entry) => entry.entityType !== 'fks' || referenced.has(entry.tableTo))
  const statements = await generateMigration(await generateDrizzleJson({}), snapshot)
  await client.unsafe(statements.join('\n'))
  if (selected.has('script_basis_links')) await ensureScriptReferenceTriggers(client, selected)
}
