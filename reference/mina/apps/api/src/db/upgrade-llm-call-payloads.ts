import type { Sql } from 'postgres'

/** Bounded, idempotent split of large trace bodies. Keep legacy columns until
 * every reader has deployed the payload fallback and the migration is verified. */
export async function upgradeLlmCallPayloads(client: Sql, options: { compactLegacy?: boolean; backfill?: boolean } = {}) {
  await client`ALTER TABLE agent_llm_calls ADD COLUMN IF NOT EXISTS request_details_expired_at timestamptz`
  // The backfill below filters on this marker; runtime-retention adds it too (idempotent).
  await client`ALTER TABLE script_llm_calls ADD COLUMN IF NOT EXISTS request_details_expired_at timestamptz`
  await client`CREATE INDEX IF NOT EXISTS agent_llm_calls_retention_idx ON agent_llm_calls(started_at,id)
    WHERE request_details_expired_at IS NULL AND finish_reason IS NOT NULL AND finish_reason <> 'pending'`
  await client`CREATE TABLE IF NOT EXISTS agent_llm_call_payloads (
    call_id text PRIMARY KEY REFERENCES agent_llm_calls(id) ON DELETE CASCADE,
    request_system text NOT NULL,request_messages jsonb NOT NULL,response_text text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now())`
  await client`CREATE INDEX IF NOT EXISTS agent_llm_payloads_created_idx ON agent_llm_call_payloads(created_at,call_id)`
  await client`CREATE TABLE IF NOT EXISTS agent_llm_call_results (
    call_id text PRIMARY KEY REFERENCES agent_llm_calls(id) ON DELETE CASCADE,
    response_text text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`
  await client`CREATE INDEX IF NOT EXISTS agent_llm_results_created_idx ON agent_llm_call_results(created_at,call_id)`
  await client`CREATE TABLE IF NOT EXISTS script_llm_call_payloads (
    call_id text PRIMARY KEY REFERENCES script_llm_calls(id) ON DELETE CASCADE,
    request_system text NOT NULL,request_messages jsonb NOT NULL,response_text text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),updated_at timestamptz NOT NULL DEFAULT now())`
  await client`CREATE INDEX IF NOT EXISTS script_llm_payloads_created_idx ON script_llm_call_payloads(created_at,call_id)`
  await client`CREATE TABLE IF NOT EXISTS script_llm_call_results (
    call_id text PRIMARY KEY REFERENCES script_llm_calls(id) ON DELETE CASCADE,
    response_text text NOT NULL, created_at timestamptz NOT NULL DEFAULT now(), updated_at timestamptz NOT NULL DEFAULT now())`
  await client`CREATE INDEX IF NOT EXISTS script_llm_results_created_idx ON script_llm_call_results(created_at,call_id)`
  // Structure-only rollouts leave existing rows on the legacy read fallback.
  if (options.backfill === false) return
  for (;;) {
    const agent = await client`INSERT INTO agent_llm_call_payloads(call_id,request_system,request_messages,response_text,created_at,updated_at)
      SELECT id,request_system,request_messages,response_text,created_at,updated_at FROM agent_llm_calls c
      WHERE request_details_expired_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM agent_llm_call_payloads p WHERE p.call_id = c.id)
      ORDER BY id LIMIT 100 ON CONFLICT DO NOTHING`
    const script = await client`INSERT INTO script_llm_call_payloads(call_id,request_system,request_messages,response_text,created_at,updated_at)
      SELECT id,request_system,request_messages,response_text,created_at,updated_at FROM script_llm_calls c
      WHERE request_details_expired_at IS NULL
        AND NOT EXISTS (SELECT 1 FROM script_llm_call_payloads p WHERE p.call_id = c.id)
      ORDER BY id LIMIT 100 ON CONFLICT DO NOTHING`
    if (!agent.count && !script.count) break
  }
  // Results are independent of request TTL. Include payload-only rows written
  // during the first additive rollout, and preserve genuinely empty responses.
  for (const kind of ['agent', 'script'] as const) {
    const ledger = client(`${kind}_llm_calls`), payload = client(`${kind}_llm_call_payloads`), results = client(`${kind}_llm_call_results`)
    for (;;) {
      const inserted = await client`INSERT INTO ${results}(call_id,response_text,created_at,updated_at)
        SELECT c.id,coalesce(p.response_text,c.response_text),c.created_at,c.updated_at FROM ${ledger} c
        LEFT JOIN ${payload} p ON p.call_id = c.id
        WHERE NOT EXISTS (SELECT 1 FROM ${results} r WHERE r.call_id = c.id)
        ORDER BY c.id LIMIT 100 ON CONFLICT DO NOTHING`
      if (!inserted.count) break
    }
    // Explicit cutover only, after all old writers have stopped. Each statement
    // checks the independent copy before clearing legacy data, in bounded pages.
    if (options.compactLegacy) {
      // Keyset pages over the primary key: comparing copies detoasts large bodies,
      // so a page must never rescan rows that earlier pages already examined.
      // Rows whose copies differ are skipped and keep their legacy bodies.
      for (let after = '';;) {
        const page = await client<{ id: string }[]>`SELECT id FROM ${ledger} WHERE id > ${after} ORDER BY id LIMIT 100`
        if (!page.length) break
        const last = page.at(-1)!.id
        await client`WITH batch AS (
          SELECT c.id FROM ${ledger} c JOIN ${results} r ON r.call_id = c.id
          LEFT JOIN ${payload} p ON p.call_id = c.id
          WHERE c.id > ${after} AND c.id <= ${last}
            AND (c.request_system <> '' OR c.request_messages <> '[]'::jsonb OR c.response_text <> '')
            AND (c.request_details_expired_at IS NOT NULL OR (p.request_system = c.request_system AND p.request_messages = c.request_messages))
            AND (c.response_text = '' OR r.response_text = c.response_text)
          FOR UPDATE OF c)
          UPDATE ${ledger} c SET request_system = '',request_messages = '[]'::jsonb,response_text = ''
          FROM batch WHERE c.id = batch.id`
        after = last
      }
      for (let after = '';;) {
        const page = await client<{ call_id: string }[]>`SELECT call_id FROM ${payload} WHERE call_id > ${after} ORDER BY call_id LIMIT 100`
        if (!page.length) break
        const last = page.at(-1)!.call_id
        await client`WITH batch AS (
          SELECT p.call_id FROM ${payload} p JOIN ${results} r ON r.call_id = p.call_id
          WHERE p.call_id > ${after} AND p.call_id <= ${last} AND p.response_text <> '' AND p.response_text = r.response_text
          FOR UPDATE OF p)
          UPDATE ${payload} p SET response_text = '' FROM batch WHERE p.call_id = batch.call_id`
        after = last
      }
    }
  }
}
