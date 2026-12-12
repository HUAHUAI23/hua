import type { Sql } from 'postgres'

/**
 * Document versions an immutable script record points at, as `documentId@version` keys. Checkpoint
 * and round records are large snapshots; retention asks "does anything still point at this
 * version?" for every candidate, so GIN indexes over these keys (see schema.ts) answer it without
 * reading whole accounts of snapshots. The functions only reshape the record and are IMMUTABLE so
 * they can back an index. They must exist before db:push creates those indexes.
 *
 * Each call parses a whole snapshot (about 2 ms on canary), which `COST` states. Without it the
 * planner takes the default of a trivial function and, asked for a first match inside retention's
 * per-candidate `exists`, prefers reading every snapshot over the index once a table is large.
 */
export const SCRIPT_REFERENCE_FUNCTIONS = [`
CREATE OR REPLACE FUNCTION script_checkpoint_version_refs(record jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE COST 10000 AS $$
  SELECT coalesce(array_agg(DISTINCT ref), '{}') FROM (
    SELECT (item->>'id') || '@' || (item->>'version')
      FROM jsonb_array_elements(
        CASE WHEN jsonb_typeof(record->'beforeDocuments') = 'array' THEN record->'beforeDocuments' ELSE '[]'::jsonb END
        || CASE WHEN jsonb_typeof(record->'afterDocuments') = 'array' THEN record->'afterDocuments' ELSE '[]'::jsonb END) item
    UNION ALL
    SELECT scope.key || '@' || version
      FROM jsonb_each(CASE WHEN jsonb_typeof(record->'scopeVersions') = 'object' THEN record->'scopeVersions' ELSE '{}'::jsonb END) scope,
        jsonb_array_elements_text(CASE WHEN jsonb_typeof(scope.value) = 'array' THEN scope.value ELSE '[]'::jsonb END) version
  ) refs(ref) WHERE ref IS NOT NULL
$$`, `
CREATE OR REPLACE FUNCTION script_round_version_refs(record jsonb) RETURNS text[]
LANGUAGE sql IMMUTABLE PARALLEL SAFE COST 10000 AS $$
  SELECT coalesce(array_agg(DISTINCT ref), '{}') FROM (
    SELECT (item->>'id') || '@' || (item->>'revision')
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(record->'candidate'->'inputRefs') = 'array' THEN record->'candidate'->'inputRefs' ELSE '[]'::jsonb END) item
    UNION ALL
    SELECT (item->>'documentId') || '@' || (item->>'sourceVersion')
      FROM jsonb_array_elements(CASE WHEN jsonb_typeof(record->'targetTasks') = 'array' THEN record->'targetTasks' ELSE '[]'::jsonb END) item
    UNION ALL
    -- The basis each candidate target was written from: { targetDocumentId: { upstreamDocumentId: version } }.
    SELECT basis.key || '@' || (basis.value #>> '{}')
      FROM jsonb_each(CASE WHEN jsonb_typeof(record->'candidate'->'basisRefs') = 'object' THEN record->'candidate'->'basisRefs' ELSE '{}'::jsonb END) target,
        jsonb_each(CASE WHEN jsonb_typeof(target.value) = 'object' THEN target.value ELSE '{}'::jsonb END) basis
  ) refs(ref) WHERE ref IS NOT NULL
$$`, `
CREATE OR REPLACE FUNCTION script_basis_links_sync() RETURNS trigger LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP <> 'INSERT' THEN
    DELETE FROM script_basis_links WHERE holder_table = TG_TABLE_NAME AND holder_id = OLD.id;
  END IF;
  IF TG_OP = 'DELETE' OR jsonb_typeof(NEW.basis_refs) IS DISTINCT FROM 'object' THEN RETURN NULL; END IF;
  -- TG_ARGV[0] = 'expiring': an expired version or draft no longer holds its basis. Nested, because
  -- PL/pgSQL resolves record fields when it prepares a statement and documents have no such column.
  IF TG_ARGV[0] = 'expiring' THEN
    IF NEW.details_expired_at IS NOT NULL THEN RETURN NULL; END IF;
  END IF;
  INSERT INTO script_basis_links (document_id, version, holder_table, holder_id)
    SELECT entry.key, (entry.value #>> '{}')::integer, TG_TABLE_NAME, NEW.id
      FROM jsonb_each(NEW.basis_refs) entry WHERE jsonb_typeof(entry.value) = 'number'
    ON CONFLICT DO NOTHING;
  RETURN NULL;
END
$$`]

/** Tables whose `basis_refs` the links mirror; `expiring` ones stop holding it once their details expire. */
export const SCRIPT_BASIS_HOLDERS = [
  { table: 'script_documents', expiring: false },
  { table: 'script_document_versions', expiring: true },
  { table: 'script_document_proposals', expiring: true },
] as const

const basisTriggers = ({ table, expiring }: (typeof SCRIPT_BASIS_HOLDERS)[number]) => {
  const argument = expiring ? "'expiring'" : ''
  const changed = `OLD.basis_refs IS DISTINCT FROM NEW.basis_refs${expiring ? ' OR OLD.details_expired_at IS DISTINCT FROM NEW.details_expired_at' : ''}`
  // Separate triggers so each condition may name the row it has; rows without a basis never fire one.
  return [
    `DROP TRIGGER IF EXISTS script_basis_links_insert ON ${table}`,
    `CREATE TRIGGER script_basis_links_insert AFTER INSERT ON ${table} FOR EACH ROW
      WHEN (NEW.basis_refs IS NOT NULL) EXECUTE FUNCTION script_basis_links_sync(${argument})`,
    `DROP TRIGGER IF EXISTS script_basis_links_update ON ${table}`,
    `CREATE TRIGGER script_basis_links_update AFTER UPDATE OF basis_refs${expiring ? ', details_expired_at' : ''} ON ${table} FOR EACH ROW
      WHEN (${changed}) EXECUTE FUNCTION script_basis_links_sync(${argument})`,
    `DROP TRIGGER IF EXISTS script_basis_links_delete ON ${table}`,
    `CREATE TRIGGER script_basis_links_delete AFTER DELETE ON ${table} FOR EACH ROW
      WHEN (OLD.basis_refs IS NOT NULL) EXECUTE FUNCTION script_basis_links_sync(${argument})`,
  ]
}

/** Idempotent; created in the connection's current schema, where the indexed tables live. */
export async function ensureScriptReferenceFunctions(client: Pick<Sql, 'unsafe'>): Promise<void> {
  for (const statement of SCRIPT_REFERENCE_FUNCTIONS) await client.unsafe(statement)
}

/**
 * Installs the triggers that derive `script_basis_links`, after the tables exist (db:push runs it
 * after drizzle-kit, like the knowledge invariants). `tables` limits it to holders that exist, for
 * test schemas built from a subset of tables.
 */
export async function ensureScriptReferenceTriggers(client: Pick<Sql, 'unsafe'>, tables?: ReadonlySet<string>): Promise<void> {
  for (const holder of SCRIPT_BASIS_HOLDERS) {
    if (tables && !tables.has(holder.table)) continue
    for (const statement of basisTriggers(holder)) await client.unsafe(statement)
  }
}
