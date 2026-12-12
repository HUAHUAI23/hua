-- Read-only evidence for timeout tuning. No prompts, reasoning contents, URLs or credentials.
-- Run against the intended environment with a read-only connection. Old firstChunkMs values
-- included arbitrary events; only calls with progressEvents belong in the new timing sample.
WITH calls AS (
  SELECT 'studio' AS workbench, provider_name, model_id, credential_source,
    coalesce(chain_key, 'unknown') || ':' || regexp_replace(step_id, '\.[0-9]+', '.*', 'g') AS stage,
    diagnostics, duration_ms, error_code
  FROM agent_llm_calls WHERE started_at >= now() - interval '7 days' AND finish_reason IS DISTINCT FROM 'pending'
  UNION ALL
  SELECT 'script', provider_name, model_id, credential_source, purpose,
    diagnostics, duration_ms, error_code
  FROM script_llm_calls WHERE started_at >= now() - interval '7 days'
), samples AS (
  SELECT *, diagnostics ? 'progressEvents' AS observed,
    (diagnostics->>'firstChunkMs')::numeric AS first_progress_ms,
    (diagnostics->>'firstTextMs')::numeric AS first_text_ms,
    (diagnostics->>'maxProgressGapMs')::numeric AS max_gap_ms
  FROM calls
)
SELECT workbench, provider_name, model_id, credential_source, stage,
  count(*) AS calls,
  count(*) FILTER (WHERE observed) AS observed_calls,
  count(*) FILTER (WHERE NOT coalesce(observed, false)) AS legacy_calls,
  count(*) FILTER (WHERE error_code IS NOT NULL) AS failed_calls,
  count(*) FILTER (WHERE diagnostics->>'timeoutPhase' = 'first_chunk') AS first_progress_timeouts,
  count(*) FILTER (WHERE diagnostics->>'timeoutPhase' = 'idle') AS progress_idle_timeouts,
  count(*) FILTER (WHERE diagnostics->>'requestOutcome' = 'unknown') AS unknown_outcomes,
  round((percentile_cont(0.50) WITHIN GROUP (ORDER BY first_progress_ms) FILTER (WHERE observed))::numeric) AS first_progress_p50_ms,
  round((percentile_cont(0.95) WITHIN GROUP (ORDER BY first_progress_ms) FILTER (WHERE observed))::numeric) AS first_progress_p95_ms,
  round((percentile_cont(0.95) WITHIN GROUP (ORDER BY first_text_ms) FILTER (WHERE observed))::numeric) AS first_text_p95_ms,
  round((percentile_cont(0.95) WITHIN GROUP (ORDER BY max_gap_ms) FILTER (WHERE observed))::numeric) AS max_gap_p95_ms,
  round((percentile_cont(0.95) WITHIN GROUP (ORDER BY duration_ms) FILTER (WHERE error_code IS NULL))::numeric) AS successful_duration_p95_ms
FROM samples GROUP BY workbench, provider_name, model_id, credential_source, stage
ORDER BY observed_calls DESC, calls DESC;
