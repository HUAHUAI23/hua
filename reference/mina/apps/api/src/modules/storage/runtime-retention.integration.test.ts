import { afterAll, beforeAll, beforeEach, describe, expect, test } from 'bun:test'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { DEFAULT_RUNTIME_RETENTION_POLICY, RUNTIME_RETENTION_READINESS, RuntimeRetentionPolicySchema } from '@mina/contracts/modules/storage'
import { retentionPolicyWithAllDisabled } from '../../test/builders/runtime-retention-policy'
import type { MinaDbClient } from '../../db/client'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { upgradeRuntimeRetention } from '../../db/upgrade-runtime-retention'
import { ScriptLlmTraceService } from '../screenwriting/services/script-llm-trace.service'
import { RuntimeRetentionService } from './runtime-retention.service'
import { DrizzleAgentLlmCallsRepository } from '../agent/repositories/drizzle-llm-calls.repository'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const scope = `runtime_retention_${crypto.randomUUID().replaceAll('-', '')}`
const START = Date.parse('2026-10-01T00:00:00Z'), DAY = 86_400_000

describe.skipIf(!databaseUrl)('runtime retention with isolated PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  let now: number, service: RuntimeRetentionService
  const policy = () => {
    const result = retentionPolicyWithAllDisabled()
    result.rules.callRequests = { enabled: true, days: 1 }; result.batchSize = 2
    return result
  }
  const seed = async (id: string, patch: { started?: number; finished?: number; step?: string | null; finishReason?: string | null } = {}) => {
    await client`INSERT INTO script_llm_calls(id,account_id,script_id,step_run_id,purpose,model_tier,provider_name,
      request_system,request_messages,response_text,finish_reason,diagnostics,input_tokens,output_tokens,cached_tokens,duration_ms,started_at,finished_at)
      VALUES (${id},'account','script',${patch.step === undefined ? 'step' : patch.step},'creative','main','fake',
      ${'request '.repeat(2000)},'[ {"role":"user","content":"original input"} ]'::jsonb,'durable result',
      ${patch.finishReason === undefined ? 'stop' : patch.finishReason},'{"requestHash":"stable-hash","usageKnown":true,"classificationVersion":2}'::jsonb,
      101,51,7,100,${new Date(patch.started ?? START + DAY).toISOString()},${new Date(patch.finished ?? START + DAY + 1000).toISOString()})`
    await client`INSERT INTO script_llm_call_payloads(call_id,request_system,request_messages,response_text)
      VALUES (${id},${'request '.repeat(2000)},'[ {"role":"user","content":"original input"} ]'::jsonb,'durable result')`
    await client`INSERT INTO script_llm_call_results(call_id,response_text) VALUES (${id},'durable result')`
  }
  beforeAll(async () => {
    admin = postgres(databaseUrl!, { max: 1, prepare: false, onnotice() {} })
    await admin.unsafe(`CREATE SCHEMA "${scope}"`)
    const url = new URL(databaseUrl!); url.searchParams.set('search_path', scope)
    client = postgres(url.toString(), { max: 5, prepare: false, onnotice() {} })
    await createSchemaTables(client, ['users','accounts','scripts','script_stage_runs', 'script_playbook_snapshots', 'script_cast_sync_jobs','script_step_runs',
      'script_llm_calls', 'script_llm_call_payloads', 'script_llm_call_results','script_run_events','script_event_streams','script_model_progress','runtime_retention_settings','runtime_retention_runs',
      'chat_threads','chat_messages','chat_assistant_runs','agent_llm_calls','agent_llm_call_payloads','agent_llm_call_results','billing_holds',
      // A default policy enables every category, so the full sweep touches history tables too.
      'script_generation_configs','script_generation_rounds','script_generation_targets','script_generation_target_chunks','script_checkpoints',
      'script_rollback_previews','script_configuration_requests','script_documents','script_document_versions','script_document_proposals',
      'script_document_proposal_revisions','script_sessions','script_session_messages','script_cast_entries','script_step_run_outputs',
      'script_delivery_checks'])
    await client`INSERT INTO users(id,email) VALUES ('admin','admin@example.test')`
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix) VALUES ('account','admin','Test','test')`
    await client`INSERT INTO scripts(id,account_id,title,locale) VALUES ('script','account','Retention','en')`
    await client`INSERT INTO script_stage_runs(id,account_id,script_id,stage) VALUES ('stage','account','script',1),('active','account','script',2)`
    await client`INSERT INTO script_step_runs(id,account_id,stage_run_id,stage,step,status)
      VALUES ('step','account','stage',1,1,'succeeded'),('active-step','account','active',2,1,'running')`
    db = drizzle({ client }) as MinaDbClient
  })
  beforeEach(async () => {
    await client`TRUNCATE script_llm_call_results, script_llm_call_payloads, script_llm_calls, script_run_events, script_event_streams, script_model_progress, runtime_retention_settings, runtime_retention_runs CASCADE`
    await client`TRUNCATE chat_threads,chat_messages,chat_assistant_runs,agent_llm_calls,agent_llm_call_payloads,agent_llm_call_results,billing_holds CASCADE`
    await client`UPDATE script_stage_runs SET status = CASE WHEN id = 'active' THEN 'running' ELSE 'stage_done' END`
    await client`UPDATE script_step_runs SET status = CASE WHEN id = 'active-step' THEN 'running' ELSE 'succeeded' END, error_code = NULL`
    now = START; service = new RuntimeRetentionService(db, () => now)
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${scope}" CASCADE`); await admin.end() }
  })

  test('collection is on by default, starts after a 24-hour grace and never reaches pre-policy data', async () => {
    expect((await service.get()).policy).toEqual(DEFAULT_RUNTIME_RETENTION_POLICY)
    expect(Object.values(DEFAULT_RUNTIME_RETENTION_POLICY.rules).every(rule => rule.enabled)).toBe(true)
    expect(DEFAULT_RUNTIME_RETENTION_POLICY.rules.checkpoints.days).toBe('forever')
    expect((await client`SELECT count(*)::int AS count FROM runtime_retention_settings`)[0]!.count).toBe(0)
    await seed('legacy', { started: START - 10 * DAY, finished: START - 10 * DAY + 1000 })
    // The first scheduled pass persists the default and deletes nothing.
    expect(await service.sweep()).toBeUndefined()
    const created = await service.get()
    expect(created).toMatchObject({ revision: 0, newDataFrom: new Date(START).toISOString(), effectiveAt: new Date(START + DAY).toISOString() })
    await seed('new', { started: START + DAY, finished: START + DAY + 1000 })
    now = START + 365 * DAY
    expect((await service.sweep())?.callRequests).toBe(1)
    const rows = await client`SELECT id, request_details_expired_at FROM script_llm_calls ORDER BY id`
    expect(rows.map(row => [row.id, row.request_details_expired_at !== null])).toEqual([['legacy', false], ['new', true]])
    // An administrator saving revision 0 replaces the default without moving its data boundary.
    const saved = await service.update('admin', { policy: policy(), expectedRevision: 0 })
    expect(saved).toMatchObject({ revision: 1, newDataFrom: created.newDataFrom })
    await client`TRUNCATE runtime_retention_settings, runtime_retention_runs`
    for (const category of Object.keys(RUNTIME_RETENTION_READINESS) as (keyof typeof RUNTIME_RETENTION_READINESS)[]) {
      if (RUNTIME_RETENTION_READINESS[category]) continue
      const invalid = policy(); invalid.rules[category].enabled = true
      await expect(service.update('admin', { policy: invalid, expectedRevision: 0 })).rejects.toThrow()
    }
    expect(RuntimeRetentionPolicySchema.safeParse({ ...policy(), budgetSeconds: 0 }).success).toBe(false)
    expect(RuntimeRetentionPolicySchema.safeParse({ ...policy(), rules: { ...policy().rules, callRequests: { enabled: true, days: 0 } } }).success).toBe(false)
  })

  test('CAS, 24-hour grace, legacy exclusion, active protection and exact request expiry keep usage and results intact', async () => {
    const first = await service.update('admin', { policy: policy(), expectedRevision: 0 })
    expect(first.newDataFrom).toBe(new Date(START).toISOString())
    await expect(service.update('admin', { policy: policy(), expectedRevision: 0 })).rejects.toMatchObject({ status: 409 })
    await seed('old', { started: START - DAY, finished: START - 1000 })
    await seed('expired'); await seed('active', { step: 'active-step' }); await seed('unowned', { step: null })
    await seed('pending', { finishReason: 'pending' }); await seed('recent', { started: START + 14.5 * DAY, finished: START + 14.5 * DAY + 1000 })
    now += 1000
    expect(await service.sweep()).toBeUndefined()
    const traces = new ScriptLlmTraceService(db), usageBefore = await traces.usage('account','script')
    now = START + 15 * DAY
    expect((await service.preview()).callRequests).toBe(1)
    expect((await service.sweep())?.callRequests).toBe(1)
    expect(await traces.usage('account','script')).toEqual(usageBefore)
    const calls = await client`SELECT * FROM script_llm_calls ORDER BY id`
    for (const call of calls) {
      expect(call.response_text).toBe('durable result')
      expect(call.diagnostics.requestHash).toBe('stable-hash')
      if (call.id === 'expired') { expect(call.request_system).toBe(''); expect(call.request_messages).toEqual([]); expect(call.request_details_expired_at).not.toBeNull() }
      else { expect(call.request_system).not.toBe(''); expect(call.request_details_expired_at).toBeNull() }
    }
    expect(await client`SELECT * FROM script_llm_call_payloads WHERE call_id = 'expired'`).toHaveLength(0)
    expect((await client`SELECT count(*)::int AS n FROM script_llm_call_payloads p JOIN script_llm_calls c ON c.id = p.call_id WHERE c.request_details_expired_at IS NULL`)[0]!.n).toBeGreaterThan(0)
    const trace = await traces.trace('account','script','step')
    expect(trace.items.find(item => item.id === 'expired')?.requestDetailsExpiredAt).toBe(new Date(now).toISOString())
    expect((await traces.trace('other-account','script','step')).items).toEqual([])
    expect((await service.listRuns()).items).toHaveLength(1)
    now += 11 * 60_000
    await service.sweep()
    expect((await service.listRuns()).items).toHaveLength(1)
  })

  test('script payload expiry requires independent results and settled, known usage within the owning account', async () => {
    const configured = policy(); configured.batchSize = 100
    await service.update('admin', { policy: configured, expectedRevision: 0 })
    for (const id of ['payload-only', 'unknown-usage', 'unknown-outcome', 'safe']) await seed(id)
    // Rehearse the previous rollout where the payload could hold the only result.
    await client`UPDATE script_llm_calls SET response_text = ''`
    await client`DELETE FROM script_llm_call_results WHERE call_id = 'payload-only'`
    await client`UPDATE script_llm_calls SET diagnostics = diagnostics || '{"usageKnown":false}'::jsonb WHERE id = 'unknown-usage'`
    await client`UPDATE script_llm_calls SET diagnostics = diagnostics || '{"requestOutcome":"unknown"}'::jsonb WHERE id = 'unknown-outcome'`
    await client`INSERT INTO billing_holds(id,account_id,operation_key,source_type,source_id,status,original_amount,currency,reason,description)
      VALUES ('script-hold','account','script-hold','ai_call','safe','held',1,'CNY','usage','usage')`
    now += 10 * DAY
    expect((await service.preview()).callRequests).toBe(0)
    expect(await service.sweep()).toBeUndefined()
    await client`UPDATE billing_holds SET status = 'captured' WHERE id = 'script-hold'`
    await client`UPDATE script_step_runs SET error_code = 'AI_BILLING_FAILED' WHERE id = 'step'`
    expect((await service.preview()).callRequests).toBe(0)
    now += 11 * 60_000
    expect(await service.sweep()).toBeUndefined()
    await client`UPDATE script_step_runs SET error_code = NULL WHERE id = 'step'`
    // Another tenant's unsettled hold must not alter this account's policy.
    await client`INSERT INTO accounts(id,owner_user_id,name,storage_root_prefix)
      VALUES ('other-account','admin','Other','other') ON CONFLICT DO NOTHING`
    await client`INSERT INTO billing_holds(id,account_id,operation_key,source_type,source_id,status,original_amount,currency,reason,description)
      VALUES ('other-hold','other-account','other-hold','ai_call','other-call','held',1,'CNY','usage','usage')`
    now += 11 * 60_000
    expect((await service.preview()).callRequests).toBe(1)
    expect((await service.sweep())?.callRequests).toBe(1)
    expect((await client`SELECT id FROM script_llm_calls WHERE request_details_expired_at IS NOT NULL`).map(row => row.id)).toEqual(['safe'])
    const traces = await new ScriptLlmTraceService(db).trace('account', 'script', 'step')
    expect(traces.items.every(item => item.responseText === 'durable result')).toBe(true)
    expect(await client`SELECT * FROM script_llm_call_payloads WHERE call_id = 'payload-only'`).toHaveLength(1)
    expect(await client`SELECT * FROM script_llm_call_payloads WHERE call_id = 'safe'`).toHaveLength(0)
  })

  test('replicas share a transaction lease, respect batch/cadence and do not resurrect expired copies', async () => {
    const first = await service.update('admin', { policy: policy(), expectedRevision: 0 })
    for (let i = 0; i < 5; i++) await seed(`batch-${i}`)
    now += 10 * DAY
    const peer = new RuntimeRetentionService(db, () => now)
    const result = await Promise.all([service.sweep(), peer.sweep()])
    expect(result.filter(Boolean)).toHaveLength(1)
    expect((await client`SELECT count(*)::int AS count FROM script_llm_calls WHERE request_details_expired_at IS NOT NULL`)[0]!.count).toBe(2)
    expect((await service.preview()).callRequests).toBe(2)
    const permanent = policy(); permanent.rules.callRequests.days = 'forever'
    await service.update('admin', { policy: permanent, expectedRevision: first.revision })
    now += 10 * DAY; await peer.sweep()
    expect((await client`SELECT count(*)::int AS count FROM script_llm_calls WHERE request_details_expired_at IS NOT NULL`)[0]!.count).toBe(2)
    expect((await service.preview()).callRequests).toBe(0)
  })

  test('agent diagnostic expiry preserves replayed business results and protects active, unknown and unsettled calls', async () => {
    const configured = policy(); configured.batchSize = 100
    await service.update('admin', { policy: configured, expectedRevision: 0 })
    await client`INSERT INTO chat_threads(id,account_id) VALUES ('thread','account')`
    await client`INSERT INTO chat_messages(id,account_id,thread_id,role,order_index) VALUES
      ('question','account','thread','user',0),('answer','account','thread','assistant',1)`
    await client`INSERT INTO chat_assistant_runs(id,thread_id,account_id,user_id,user_message_id,assistant_message_id,status,finished_at)
      VALUES ('run','thread','account','admin','question','answer','succeeded',${new Date(START + DAY).toISOString()})`
    const repository = new DrizzleAgentLlmCallsRepository(db)
    const call = (id: string) => ({ id, accountId: 'account', runId: 'run', threadId: 'thread', messageId: 'answer',
      stepId: 'generate', purpose: 'generate' as const, attempt: 1, providerName: 'test', requestSystem: 'request body', requestMessages: [],
      responseText: 'saved business result', finishReason: 'stop', durationMs: 5, inputTokens: 10, outputTokens: 5,
      diagnostics: { requestHash: id.padEnd(64, '0'), usageKnown: true }, startedAt: new Date(START + DAY), finishedAt: new Date(START + DAY + 1000) })
    await repository.insert(call('agent-expired'))
    await repository.insert({ ...call('agent-unknown'), diagnostics: { requestHash: 'agent-unknown'.padEnd(64, '0'), requestOutcome: 'unknown' } })
    await client`UPDATE chat_assistant_runs SET status = 'running', attempt_count = 1`
    await repository.insert({ ...call('agent-pending'), finishReason: 'pending' })
    now = START + 10 * DAY
    expect((await service.preview()).callRequests).toBe(0)
    await client`UPDATE chat_assistant_runs SET status = 'succeeded'`
    await client`INSERT INTO billing_holds(id,account_id,operation_key,source_type,source_id,status,original_amount,currency,reason,description)
      VALUES ('hold','account','hold','ai_call','agent-expired','held',1,'CNY','usage','usage')`
    expect((await service.preview()).callRequests).toBe(0)
    await client`UPDATE billing_holds SET status = 'captured'`
    expect((await service.sweep())?.callRequests).toBe(1)
    expect(await client`SELECT * FROM agent_llm_call_payloads WHERE call_id = 'agent-expired'`).toHaveLength(0)
    expect(await repository.findCompleted({ accountId: 'account', runId: 'other-run', threadId: 'thread', requestHash: 'agent-expired'.padEnd(64, '0') })).toBe('saved business result')
    expect(await repository.findCompleted({ accountId: 'other-account', runId: 'run', threadId: 'thread', requestHash: 'agent-expired'.padEnd(64, '0') })).toBeUndefined()
    const expired = (await repository.listByMessage({ accountId: 'account', threadId: 'thread', messageId: 'answer' })).find(row => row.id === 'agent-expired')
    expect(expired).toMatchObject({ requestSystem: '', requestMessages: [], responseText: 'saved business result', requestDetailsExpiredAt: new Date(now).toISOString(), inputTokens: 10 })
    // A repeated terminal receipt cannot resurrect an expired request body.
    await repository.insert(call('agent-expired'))
    expect(await client`SELECT * FROM agent_llm_call_payloads WHERE call_id = 'agent-expired'`).toHaveLength(0)
    expect((await client`SELECT count(*)::int AS n FROM agent_llm_call_payloads`)[0]!.n).toBe(2)
    expect((await client`SELECT status FROM billing_holds WHERE id = 'hold'`)[0]!.status).toBe('captured')
  })

  test('audit collection consumes remaining batch and never writes empty sweep records', async () => {
    const configured = policy(); configured.rules.callRequests.enabled = false; configured.rules.cleanupAudit = { days: 1, enabled: true }
    await service.update('admin', { policy: configured, expectedRevision: 0 })
    for (let i = 0; i < 3; i++) await client`INSERT INTO runtime_retention_runs(id,revision,call_requests,cleanup_audit,started_at,finished_at) VALUES (${`old-audit-${i}`},1,1,0,${new Date(START).toISOString()},${new Date(START).toISOString()})`
    now += 3 * DAY
    expect((await service.sweep())?.cleanupAudit).toBe(2)
    expect((await service.listRuns()).items).toHaveLength(2)
    now += 11 * 60_000
    expect((await service.sweep())?.cleanupAudit).toBe(1)
    const count = (await service.listRuns()).items.length
    now += 11 * 60_000; await service.sweep()
    expect((await service.listRuns()).items.length).toBe(count)
  })

  test('success and failure diagnostic windows retain error, budget, result and request evidence independently', async () => {
    const configured = policy(); configured.rules.callRequests.enabled = false; configured.batchSize = 100
    configured.rules.successfulDiagnostics = { days: 7, enabled: true }
    configured.rules.failedDiagnostics = { days: 30, enabled: true }
    await service.update('admin', { policy: configured, expectedRevision: 0 })
    for (const id of ['success', 'failed', 'unknown', 'usage-unknown', 'billing', 'missing-result', 'active', 'pre-policy']) {
      await seed(id, id === 'active' ? { step: 'active-step' } : id === 'pre-policy' ? { started: START - DAY, finished: START - 1000 } : {})
    }
    const facts = { classificationVersion: 2, errorId: crypto.randomUUID(), classificationStatus: 'classified',
      failureGroup: 'failure_1234567890abcdef', providerCode: 'insufficient_quota', httpStatus: 402,
      requestHash: 'a'.repeat(64), resumeHash: 'b'.repeat(64), providerRequestStarted: true,
      estimatedInputTokens: 100, maxOutputTokens: 200, runCallLimit: 10, runTokenLimit: 1000,
      targetEpisode: 3, usageKnown: true, requestOutcome: 'rejected', failureSource: 'upstream',
      failurePhase: 'transport', providerRequestId: 'provider-safe-id', futureBusinessField: 'must survive',
      queueWaitMs: 100, firstTextMs: 200, textEvents: 5, formatFallbacks: [{ callId: 'fallback', mode: 'json' }] }
    await client`UPDATE script_llm_calls SET diagnostics = ${JSON.stringify(facts)}::jsonb`
    await client`UPDATE script_llm_calls SET error_code = 'AI_PROVIDER_QUOTA_EXHAUSTED' WHERE id = 'failed'`
    await client`UPDATE script_llm_calls SET diagnostics = diagnostics || '{"requestOutcome":"unknown"}'::jsonb WHERE id = 'unknown'`
    await client`UPDATE script_llm_calls SET diagnostics = diagnostics || '{"usageKnown":false}'::jsonb WHERE id = 'usage-unknown'`
    await client`UPDATE script_llm_calls SET error_code = 'AI_BILLING_FAILED' WHERE id = 'billing'`
    await client`DELETE FROM script_llm_call_results WHERE call_id = 'missing-result'`
    await client`UPDATE script_stage_runs SET updated_at = ${new Date(START).toISOString()}`
    const traces = new ScriptLlmTraceService(db), usageBefore = await traces.usage('account', 'script')
    now += 10 * DAY
    expect(await service.preview()).toMatchObject({ successfulDiagnostics: 1, failedDiagnostics: 0, callRequests: 0 })
    expect(await service.sweep()).toMatchObject({ successfulDiagnostics: 1, failedDiagnostics: 0, callRequests: 0 })
    now = START + 40 * DAY
    expect(await service.sweep()).toMatchObject({ successfulDiagnostics: 0, failedDiagnostics: 1 })
    const rows = await client`SELECT * FROM script_llm_calls ORDER BY id`
    for (const row of rows) {
      if (row.id === 'success' || row.id === 'failed') {
        expect(row.diagnostic_details_expired_at).not.toBeNull()
        const { queueWaitMs, firstTextMs, textEvents, formatFallbacks, ...core } = facts
        expect(row.diagnostics).toEqual(core)
      } else {
        expect(row.diagnostic_details_expired_at).toBeNull()
        expect(row.diagnostics.queueWaitMs).toBe(100)
      }
      expect(row.request_details_expired_at).toBeNull()
      expect(row.request_system).not.toBe('')
    }
    expect(await traces.usage('account', 'script')).toEqual(usageBefore)
    const trace = await traces.trace('account', 'script', 'step')
    expect(trace.items.find(call => call.id === 'failed')).toMatchObject({
      diagnosticDetailsExpiredAt: new Date(now).toISOString(), errorCode: 'AI_PROVIDER_QUOTA_EXHAUSTED',
      responseText: 'durable result', inputTokens: 101,
      diagnostics: { providerCode: 'insufficient_quota', httpStatus: 402, requestHash: facts.requestHash },
    })
    expect((await traces.trace('other-account', 'script', 'step')).items).toEqual([])
  })

  test('agent observation expiry preserves hash reuse and budget decisions, and late receipts cannot resurrect it', async () => {
    const configured = policy(); configured.rules.callRequests.enabled = false; configured.batchSize = 10
    configured.rules.successfulDiagnostics = { days: 1, enabled: true }
    await service.update('admin', { policy: configured, expectedRevision: 0 })
    await client`INSERT INTO chat_threads(id,account_id) VALUES ('thread','account')`
    await client`INSERT INTO chat_messages(id,account_id,thread_id,role,order_index) VALUES
      ('question','account','thread','user',0),('answer','account','thread','assistant',1)`
    await client`INSERT INTO chat_assistant_runs(id,thread_id,account_id,user_id,user_message_id,assistant_message_id,status,finished_at)
      VALUES ('run','thread','account','admin','question','answer','succeeded',${new Date(START + DAY).toISOString()})`
    const repository = new DrizzleAgentLlmCallsRepository(db)
    const record = { id: 'agent-details', accountId: 'account', runId: 'run', threadId: 'thread', messageId: 'answer',
      stepId: 'generate', purpose: 'generate' as const, attempt: 1, providerName: 'test', requestSystem: 'retained request', requestMessages: [],
      responseText: 'saved result', finishReason: 'stop', durationMs: 5, inputTokens: 10, outputTokens: 5,
      diagnostics: { requestHash: 'a'.repeat(64), resumeHash: 'b'.repeat(64), usageKnown: true, estimatedInputTokens: 500,
        maxOutputTokens: 100, providerRequestStarted: true, firstTextMs: 100 },
      startedAt: new Date(START + DAY), finishedAt: new Date(START + DAY + 1000) }
    await repository.insert(record)
    const list = () => repository.listByMessage({ accountId: 'account', threadId: 'thread', messageId: 'answer' })
    // A stored field the contract now rejects is dropped; the trace itself still opens.
    await client`UPDATE agent_llm_calls SET diagnostics = jsonb_set(diagnostics, '{maxOutputTokens}', '0') WHERE id = ${record.id}`
    expect((await list()).find(row => row.id === record.id)?.diagnostics?.maxOutputTokens).toBeUndefined()
    await client`UPDATE agent_llm_calls SET diagnostics = jsonb_set(diagnostics, '{maxOutputTokens}', '100') WHERE id = ${record.id}`
    now += 10 * DAY
    await client`UPDATE chat_assistant_runs SET status = 'running'`
    expect((await service.preview()).successfulDiagnostics).toBe(0)
    await client`UPDATE chat_assistant_runs SET status = 'succeeded'`
    await client`INSERT INTO billing_holds(id,account_id,operation_key,source_type,source_id,status,original_amount,currency,reason,description)
      VALUES ('hold','account','hold','ai_call','agent-details','held',1,'CNY','usage','usage')`
    expect((await service.preview()).successfulDiagnostics).toBe(0)
    await client`UPDATE billing_holds SET status = 'captured'`
    expect((await service.sweep())?.successfulDiagnostics).toBe(1)
    expect((await list())[0]?.diagnostics?.usageKnown).toBe(true)
    expect(await repository.findCompleted({ accountId: 'account', runId: 'run', requestHash: 'b'.repeat(64) })).toBe('saved result')
    expect(await repository.findCompleted({ accountId: 'other-account', runId: 'run', requestHash: 'b'.repeat(64) })).toBeUndefined()
    const before = (await list())[0]!
    await repository.insert({ ...record, diagnostics: { ...record.diagnostics, firstTextMs: 999 } })
    const after = (await list())[0]!
    expect(after.diagnostics).toEqual(before.diagnostics)
    expect(after.diagnostics?.firstTextMs).toBeUndefined()
    expect(after).toMatchObject({ requestSystem: 'retained request', responseText: 'saved result', diagnosticDetailsExpiredAt: new Date(now).toISOString() })
    expect(after.requestDetailsExpiredAt).toBeUndefined()
  })

  test('diagnostic expiry shares the global batch, replica lease and atomic audit rollback', async () => {
    const configured = policy(); configured.rules.successfulDiagnostics = { days: 1, enabled: true }
    await service.update('admin', { policy: configured, expectedRevision: 0 })
    for (const id of ['one', 'two', 'three']) await seed(id)
    await client`UPDATE script_llm_calls SET diagnostics = diagnostics || '{"firstTextMs":100}'::jsonb`
    await client`UPDATE script_stage_runs SET updated_at = ${new Date(START).toISOString()}`
    now += 10 * DAY
    expect(await service.preview()).toMatchObject({ successfulDiagnostics: 2, callRequests: 0 })
    await client`CREATE FUNCTION fail_diagnostic_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'diagnostic audit failed'; END $$`
    await client`CREATE TRIGGER fail_diagnostic_audit BEFORE INSERT ON runtime_retention_runs FOR EACH ROW EXECUTE FUNCTION fail_diagnostic_audit()`
    try {
      await expect(service.sweep()).rejects.toThrow()
      expect((await client`SELECT count(*)::int AS n FROM script_llm_calls WHERE diagnostic_details_expired_at IS NOT NULL`)[0]!.n).toBe(0)
      expect((await client`SELECT diagnostics FROM script_llm_calls`)[0]!.diagnostics.firstTextMs).toBe(100)
    } finally { await client`DROP TRIGGER fail_diagnostic_audit ON runtime_retention_runs`; await client`DROP FUNCTION fail_diagnostic_audit()` }
    now += 11 * 60_000
    await Promise.all([service.sweep(), new RuntimeRetentionService(db, () => now).sweep()])
    const audits = (await service.listRuns()).items
    expect(audits).toHaveLength(1)
    expect(audits[0]).toMatchObject({ successfulDiagnostics: 2, failedDiagnostics: 0, callRequests: 0 })
    now += 11 * 60_000
    expect(await service.sweep()).toMatchObject({ successfulDiagnostics: 1, callRequests: 1 })
  })

  test('event cleanup advances the replay floor and leaves active script events intact', async () => {
    const configured = policy(); configured.rules.callRequests.enabled = false
    configured.rules.processEvents = { days: 1, enabled: true }; configured.rules.keyEvents = { days: 1, enabled: true }; configured.batchSize = 10
    await service.update('admin', { policy: configured, expectedRevision: 0 })
    const event = async (id: string, sequence: number, phase: string, created = START, scriptId = 'script') => client`INSERT INTO script_run_events(id,account_id,script_id,sequence,type,payload,created_at,updated_at)
      VALUES (${id},'account',${scriptId},${sequence},'step.delta',${JSON.stringify({ phase })}::jsonb,${new Date(created).toISOString()},${new Date(created).toISOString()})`
    await client`INSERT INTO script_event_streams(script_id,account_id,last_sequence,replay_floor,epoch) VALUES ('script','account',4,0,'epoch-one')`
    await event('progress-old', 1, 'model_progress'); await event('key-old', 2, 'target_completed')
    await event('recent', 3, 'model_progress', START + 2.5 * DAY); await event('pre-policy', 4, 'model_progress', START - DAY)
    now = START + 3 * DAY
    expect(await service.sweep()).toBeUndefined()
    expect((await client`SELECT count(*)::int AS count FROM script_run_events`)[0]!.count).toBe(4)
    await client`UPDATE script_stage_runs SET status = 'stage_done', updated_at = ${new Date(START).toISOString()}`
    await client`UPDATE script_step_runs SET status = 'succeeded'`
    now += 11 * 60_000
    expect(await service.preview()).toMatchObject({ processEvents: 1, keyEvents: 1 })
    const result = await service.sweep()
    expect(result).toMatchObject({ processEvents: 1, keyEvents: 1 })
    expect((await client`SELECT id FROM script_run_events ORDER BY sequence`).map(row => row.id)).toEqual(['recent','pre-policy'])
    expect((await client`SELECT replay_floor FROM script_event_streams WHERE script_id = 'script'`)[0]!.replay_floor).toBe(2)
  })

  test('statement failure rolls back request expiry, cursor and audit together', async () => {
    const configured = policy(); configured.rules.processEvents = { days: 1, enabled: true }
    await service.update('admin', { policy: configured, expectedRevision: 0 }); await seed('rollback')
    await client`UPDATE script_stage_runs SET status = 'stage_done', updated_at = ${new Date(START).toISOString()}`
    await client`UPDATE script_step_runs SET status = 'succeeded'`
    await client`INSERT INTO script_event_streams(script_id,account_id,last_sequence,replay_floor,epoch) VALUES ('script','account',1,0,'rollback-epoch')`
    await client`INSERT INTO script_run_events(id,account_id,script_id,sequence,type,payload,created_at,updated_at)
      VALUES ('rollback-event','account','script',1,'step.delta','{"phase":"model_progress"}'::jsonb,
      ${new Date(START + DAY).toISOString()},${new Date(START + DAY).toISOString()})`
    await client`CREATE FUNCTION fail_retention_audit() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN RAISE EXCEPTION 'synthetic audit failure'; END $$`
    await client`CREATE TRIGGER fail_retention_audit BEFORE INSERT ON runtime_retention_runs FOR EACH ROW EXECUTE FUNCTION fail_retention_audit()`
    try {
      now += 10 * DAY
      await expect(service.sweep()).rejects.toThrow()
      expect((await client`SELECT request_details_expired_at FROM script_llm_calls`)[0]!.request_details_expired_at).toBeNull()
      expect((await client`SELECT count(*)::int AS count FROM script_run_events`)[0]!.count).toBe(1)
      expect((await client`SELECT replay_floor FROM script_event_streams`)[0]!.replay_floor).toBe(0)
      expect((await service.listRuns()).items).toHaveLength(0)
    } finally { await client`DROP TRIGGER fail_retention_audit ON runtime_retention_runs`; await client`DROP FUNCTION fail_retention_audit()` }
  })

  test('additive migration rehearsed twice neither creates settings nor changes request content', async () => {
    await seed('migration')
    await client`INSERT INTO script_run_events(id,account_id,script_id,sequence,type,payload)
      VALUES ('legacy-event','account','script',17,'stage.started','{}'::jsonb)`
    await client`DROP TABLE runtime_retention_runs, runtime_retention_settings`
    await client`ALTER TABLE script_llm_calls DROP COLUMN request_details_expired_at`
    await client`ALTER TABLE script_llm_calls DROP COLUMN diagnostic_details_expired_at`
    await client`ALTER TABLE agent_llm_calls DROP COLUMN diagnostic_details_expired_at`
    await upgradeRuntimeRetention(client); await upgradeRuntimeRetention(client)
    expect((await service.get()).revision).toBe(0)
    expect((await client`SELECT request_system FROM script_llm_calls`)[0]!.request_system).not.toBe('')
    expect((await client`SELECT diagnostic_details_expired_at FROM script_llm_calls`)[0]!.diagnostic_details_expired_at).toBeNull()
    expect((await client`SELECT last_sequence,replay_floor FROM script_event_streams WHERE script_id = 'script'`)[0]).toMatchObject({ last_sequence: 17, replay_floor: 0 })
    expect((await client`SELECT count(*)::int AS count FROM script_run_events`)[0]!.count).toBe(1)
    // The audit table is recreated in its original shape; later counters are additive columns.
    expect((await client`SELECT column_default, is_nullable FROM information_schema.columns
      WHERE table_name = 'runtime_retention_runs' AND column_name = 'validation_checks' AND table_schema = current_schema()`)[0])
      .toMatchObject({ column_default: '0', is_nullable: 'NO' })
  })

  test('cleanup eligibility uses a bounded index range rather than revisiting pre-policy history', async () => {
    await service.update('admin', { policy: policy(), expectedRevision: 0 })
    await seed('index')
    await client.begin(async tx => {
      // This small fixture verifies index compatibility, not planner costing on
      // production volumes. Both bounds must appear in the usable index scan.
      await tx`SET LOCAL enable_seqscan = off`
      const plan = await tx`EXPLAIN (FORMAT JSON) SELECT id FROM script_llm_calls
        WHERE request_details_expired_at IS NULL AND finish_reason IS NOT NULL AND finish_reason <> 'pending'
        AND started_at >= ${new Date(START).toISOString()}::timestamptz
        AND started_at < ${new Date(START + 9 * DAY).toISOString()}::timestamptz
        AND finished_at < ${new Date(START + 9 * DAY).toISOString()}::timestamptz
        ORDER BY started_at, id LIMIT 2`
      const text = JSON.stringify(plan)
      expect(text).toContain('script_llm_calls_retention_idx')
      expect(text).toContain('Index Cond')
      expect(text).toContain('started_at >=')
      expect(text).toContain('started_at <')
    })
  })
})
