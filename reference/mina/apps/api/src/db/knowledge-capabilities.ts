import type { Sql } from 'postgres'

export interface KnowledgeDatabaseCapabilities {
  postgresVersion: string
  vectorVersion: string | null
  vectorAvailable: boolean
  ready: boolean
  missing: string[]
}
/** Read-only probe; extension installation is limited to the explicit db:push command. */
export async function inspectKnowledgeDatabase(client: Sql): Promise<KnowledgeDatabaseCapabilities> {
  const [server] = await client<{ server_version: string }[]>`SHOW server_version`
  const [extension] = await client<{ installed_version: string | null }[]>`SELECT installed_version FROM pg_available_extensions WHERE name = 'vector'`
  const vectorVersion = extension?.installed_version ?? null
  const missing: string[] = []
  if (!vectorVersion) missing.push(extension ? 'vector_extension_not_installed' : 'vector_extension_unavailable')
  if (vectorVersion) {
    const [probe] = await client<{ dimensions: number; distance: number }[]>`SELECT vector_dims('[1,0,0]'::vector) AS dimensions, '[1,0,0]'::vector <=> '[1,0,0]'::vector AS distance`
    if (probe?.dimensions !== 3 || probe.distance !== 0) missing.push('vector_exact_search_probe_failed')
  }
  return { postgresVersion: server!.server_version, vectorVersion, vectorAvailable: Boolean(extension), ready: missing.length === 0, missing }
}

export async function prepareKnowledgeDatabase(client: Sql): Promise<KnowledgeDatabaseCapabilities> {
  let capabilities = await inspectKnowledgeDatabase(client)
  if (!capabilities.vectorAvailable) throw new Error('Install the pgvector package for this PostgreSQL server before db:push.')
  if (!capabilities.vectorVersion) {
    try { await client`CREATE EXTENSION IF NOT EXISTS vector WITH SCHEMA public` }
    catch { throw new Error('Cannot enable pgvector with this database account. Ask the database administrator to run CREATE EXTENSION IF NOT EXISTS vector in the target database, then retry db:push.') }
    capabilities = await inspectKnowledgeDatabase(client)
  }
  if (!capabilities.ready) throw new Error(`Knowledge database prerequisites missing: ${capabilities.missing.join(', ')}`)
  return capabilities
}
