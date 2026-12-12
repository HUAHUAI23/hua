-- Incident-specific, bounded SELECT only. Use a session with
-- default_transaction_read_only=on, statement_timeout=5s and lock_timeout=500ms.
-- No credentials, prompts, creative text or provider addresses are exported.
WITH rounds AS (
  SELECT id, record FROM script_generation_rounds
  WHERE stage_run_id='script_stage_run_53b29de2-94c2-40b1-aad1-6961e70d4923'
    AND record->>'step'='6'
  ORDER BY record->>'createdAt' DESC LIMIT 10
), calls AS (
  SELECT c.* FROM script_step_runs s JOIN script_llm_calls c ON c.step_run_id=s.id
  WHERE s.stage_run_id='script_stage_run_53b29de2-94c2-40b1-aad1-6961e70d4923' AND s.step=6
), sampled_calls AS (
  SELECT row_number() OVER(ORDER BY started_at) AS call_no, duration_ms, input_tokens, output_tokens,
    error_code, diagnostics->>'failurePhase' AS failure_phase,
    diagnostics->>'queueWaitMs' AS queue_wait_ms, diagnostics->>'requestCharacters' AS request_characters,
    length(response_text) AS response_characters, started_at, finished_at
  FROM calls WHERE step_run_id='script_step_run_fcb52f06-505f-428e-8506-25ff4547f61c'
), context_fields AS (
  SELECT k AS field,length(v::text) AS json_characters FROM script_llm_calls c
  CROSS JOIN LATERAL jsonb_each((c.request_messages->0->>'content')::jsonb) f(k,v)
  WHERE c.id='script_llm_call_8ccedca17bfbcc1112617fb925b4ddca58aec30acbbe8d1df698cd8eb10daaaa'
)
SELECT jsonb_pretty(jsonb_build_object(
  'observedAt',now(),
  'databaseReadOnly',current_setting('default_transaction_read_only'),
  'statementTimeout',current_setting('statement_timeout'),
  'databaseVersion',current_setting('server_version'),
  'scope','One script, stage 3 step 6; metadata and counts only; no model requests or database writes',
  'scriptId','script_7038bd68-bfe4-458f-a817-3a7182245bff',
  'stage',(SELECT jsonb_build_object('stage',stage,'step',step,'cursorFrom',cursor_from,'cursorTo',cursor_to,
    'status',status,'pauseReason',pause_reason,'updatedAt',updated_at,'generationRoundId',generation_round_id)
    FROM script_stage_runs WHERE id='script_stage_run_53b29de2-94c2-40b1-aad1-6961e70d4923'),
  'rounds',(SELECT jsonb_agg(jsonb_build_object('id',id,'createdAt',record->>'createdAt',
    'status',record->>'status','settings',record->'settings','tokensUsed',record->'tokensUsed',
    'inputHash',record->>'inputHash',
    'targets',(SELECT jsonb_agg(jsonb_build_object('episode',v->'episodeNumber','status',v->'status',
      'inputHash',v->'inputHash','characters',length(v->>'content'),'reusedFromId',v->'reusedFromId'))
      FROM jsonb_array_elements(record->'targetTasks')v)) ORDER BY record->>'createdAt') FROM rounds),
  'sampledStepRunId','script_step_run_fcb52f06-505f-428e-8506-25ff4547f61c',
  'sampledCalls',(SELECT jsonb_agg(to_jsonb(c) ORDER BY call_no) FROM sampled_calls c),
  'totals',(SELECT jsonb_build_object('successCalls',count(*) FILTER(WHERE error_code IS NULL),
    'failedTraces',count(*) FILTER(WHERE error_code IS NOT NULL),'inputTokens',sum(input_tokens),
    'outputTokens',sum(output_tokens),'totalTokens',sum(coalesce(input_tokens,0)+coalesce(output_tokens,0)),
    'failureDurationMinMs',min(duration_ms) FILTER(WHERE error_code IS NOT NULL),
    'failureDurationMaxMs',max(duration_ms) FILTER(WHERE error_code IS NOT NULL)) FROM calls),
  'contextFieldSizes',(SELECT jsonb_agg(to_jsonb(f) ORDER BY json_characters DESC) FROM context_fields f)
));
