// Incident reproducer: synthetic data only; never connects to production or AI.
import assert from 'node:assert/strict'
import { createHash } from 'node:crypto'
import { readFile } from 'node:fs/promises'
import postgres from '../../apps/api/node_modules/postgres'
import { drizzle } from '../../apps/api/node_modules/drizzle-orm/postgres-js'
import type { MinaDbClient } from '../../apps/api/src/db/client'
import { createSchemaTables } from '../../apps/api/src/test/db/create-schema-tables'
import { AiSdkScriptModelGateway, OpenAiCompatibleScriptModelFactory, type ScriptModelBindingResolver, type ScriptLlmTraceSink } from '../../apps/api/src/modules/screenwriting/capability/ai-sdk-model-gateway'
import { DrizzleScreenwritingRuntimeRepository } from '../../apps/api/src/modules/screenwriting/runtime.drizzle-repository'
import { DrizzleScreenwritingRepository } from '../../apps/api/src/modules/screenwriting/screenwriting.drizzle-repository'
import { DrizzleScriptStageOperations } from '../../apps/api/src/modules/screenwriting/stage-operations.drizzle-repository'
import { scriptValidationSnapshot } from '../../apps/api/src/modules/screenwriting/validation/runtime'
import { resolveGuidedScriptPlaybook } from '../../apps/api/src/test/builders/screenwriting/guided-playbook'

if (process.env.MINA_OFFLINE_TEST !== 'true') throw new Error('Run with scripts/test-offline.py only')
const url = new URL(process.env.MINA_POSTGRES_TEST_DATABASE_URL ?? '')
if (url.hostname !== '127.0.0.1' || url.port !== '55439') throw new Error('Disposable local PostgreSQL required')
const expectFixed = process.argv.includes('--expect-fixed')
const out: Record<string, unknown> = { observedAt: new Date().toISOString(), mode: expectFixed ? 'regression' : 'original-reproduction', realAiCalls: 0, productionWrites: 0 }
let modelHttpCalls = 0
const traces: Array<Parameters<ScriptLlmTraceSink['record']>[0]> = []
const factory = new OpenAiCompatibleScriptModelFactory({ apiKey: 'synthetic-key', baseUrl: 'https://example.test/v1',
  mainModel: 'synthetic-model', providerName: 'test', timeoutMs: 1000,
  fetch: (async () => { modelHttpCalls++; throw new Error('No model HTTP is permitted') }) as typeof fetch })
const resolver = { async resolve() { return { credentialSource: 'user' as const, credentialVersionId: 'synthetic-version', factory } } } as unknown as ScriptModelBindingResolver
const gateway = new AiSdkScriptModelGateway(factory, 1000, { async record(row) { traces.push(row) } }, resolver)
const usage = [95346, 87711, 89022, 87190]
const tokensUsed = usage.reduce((sum, tokens) => sum + tokens, 0)
assert.equal(tokensUsed, 359269)
let actualError: Error | undefined
try {
  await gateway.generateCreativeText({ stableSystem: 'Synthetic script context', user: 'Synthetic fifth episode', tier: 'main', outputLocale: 'zh-Hans',
    credentialBinding: { source: 'user', versionId: 'synthetic-version' },
    trace: { accountId: 'synthetic-account', scriptId: 'synthetic-script', stepRunId: 'synthetic-step', purpose: 'step', attempt: 0 },
    beforeCall: async () => { if (tokensUsed >= 300000) throw new Error('SCRIPT_GENERATION_BUDGET_EXHAUSTED') } })
} catch (error) { actualError = error as Error }
assert.equal(modelHttpCalls, 0)
assert.equal(actualError?.message, expectFixed ? 'SCRIPT_GENERATION_BUDGET_EXHAUSTED' : 'The user-configured AI provider request failed.')
assert.equal(traces.length, 1)
assert.equal(traces[0]!.diagnostics?.failurePhase, expectFixed ? 'preflight' : 'transport')
out.budgetBoundary = { configuredTokens: 300000, tokensUsed, modelHttpCalls,
  originalReason: 'SCRIPT_GENERATION_BUDGET_EXHAUSTED', observedError: actualError!.message,
  recordedErrorCode: traces[0]!.errorCode, recordedPhase: traces[0]!.diagnostics?.failurePhase,
  injectedLegacyPreflightError: true, passed: true }

const schema = `episode_five_repro_${crypto.randomUUID().replaceAll('-', '')}`
const admin = postgres(url.toString(), { max: 1, prepare: false, onnotice() {} })
let client: ReturnType<typeof postgres> | undefined
try {
  await admin.unsafe(`CREATE SCHEMA "${schema}"`)
  url.searchParams.set('search_path', schema)
  client = postgres(url.toString(), { max: 2, prepare: false, onnotice() {} })
  await createSchemaTables(client, ['accounts', 'script_configuration_requests', 'scripts', 'script_sessions', 'script_stage_runs', 'script_playbook_snapshots', 'script_cast_sync_jobs',
    'script_step_runs', 'script_documents', 'script_document_versions', 'script_document_proposals', 'script_step_run_outputs',
    'script_episodes', 'script_session_messages', 'script_run_events', 'script_generation_configs', 'script_generation_rounds',
    'script_delivery_checks', 'script_checkpoints'])
  const db = drizzle({ client }) as MinaDbClient
  const repository = new DrizzleScreenwritingRepository(db), runtime = new DrizzleScreenwritingRuntimeRepository(db)
  const timestamp = new Date().toISOString(), accountId = 'synthetic-account', scriptId = 'synthetic-script', stageRunId = 'synthetic-stage'
  await client`INSERT INTO accounts (id,owner_user_id,name,storage_root_prefix) VALUES (${accountId},'synthetic-user','Synthetic','synthetic')`
  await repository.createScript({ accountId, id: scriptId, title: 'Synthetic recovery reproduction', locale: 'zh-Hans', timestamp })
  await runtime.ensureSession({ accountId, id: 'synthetic-session', scriptId, stage: 3, timestamp })
  await runtime.createStageRun({ accountId, id: stageRunId, scriptId, sessionId: 'synthetic-session', stage: 3,
    cursorFrom: 1, cursorTo: 5, status: 'running', timestamp })
  await runtime.updateStageRun({ accountId, scriptId, stage: 3, step: 6, timestamp })
  const begin = (requestId: string) => ({ accountId, stageRunId, requestId, requestHash: 'same-request-intent', inputHash: 'same-input',
    snapshot: scriptValidationSnapshot(resolveGuidedScriptPlaybook('zh-Hans')),
    settings: { maxAttempts: 1, maxGenerationTokens: 300000, roundDeadlineMs: 600000 }, timestamp: new Date().toISOString() })
  const first = await runtime.validation.begin(begin('synthetic-first'))
  const claimStep = (roundId: string, id: string) => runtime.createOrFindStepRun({ accountId, id, stageRunId, generationRoundId: roundId,
    stage: 3, step: 6, cursorFrom: 1, cursorTo: 5, attempt: 0, moduleFingerprints: {}, moduleKeys: [], timestamp: new Date().toISOString() })
  await claimStep(first.round!.id, 'synthetic-step-one')
  const owner = { accountId, stageRunId, roundId: first.round!.id, stepRunId: 'synthetic-step-one' }
  const task = (id: string, stepRunId: string) => ({ id, stepRunId, documentId: 'synthetic-document-one', docType: 'episode_beatsheet' as const,
    sectionId: 'sec_body', episodeNumber: 1, inputHash: 'unchanged-target-input', status: 'running' as const, content: '', createdAt: timestamp, updatedAt: timestamp })
  await runtime.validation.claimTarget({ ...owner, targetCount: 5, task: task('synthetic-target-one', owner.stepRunId), timestamp })
  await runtime.validation.saveTarget({ ...owner, taskId: 'synthetic-target-one', status: 'complete', content: 'Synthetic completed episode one', timestamp })
  await runtime.failStepRun({ ...owner, errorCode: 'Error', errorMessage: 'Synthetic budget failure', latencyMs: 1, timestamp })
  const paused = await runtime.validation.read(accountId, stageRunId)
  assert.equal(paused.round!.status, 'paused')
  const stage = (await runtime.findStageRun(accountId, scriptId, 3))!
  // Same deterministic detachment used by a revise/retry operation. Invoke the
  // real transaction wrapper, which the service-only fake repository tests omit.
  await new DrizzleScriptStageOperations(db).execute({ accountId, scriptId, stage: 3, operation: 'revise', payload: { synthetic: true },
    requestId: 'synthetic-retry', expectedStateRevision: stage.stateRevision!, expectedPendingStepRunId: null },
  async scope => {
    await scope.runtime.updateStageRun({ accountId, scriptId, stage: 3, status: 'running', generationRoundId: null,
      pendingStepRunId: null, pauseReason: null, timestamp: new Date().toISOString() })
    return (await scope.runtime.findStageRun(accountId, scriptId, 3))!
  })
  const [old] = await client`SELECT record->>'status' AS status FROM script_generation_rounds WHERE id=${first.round!.id}`
  assert.equal(old!.status, 'completed')
  const second = await runtime.validation.begin(begin('synthetic-second'))
  await claimStep(second.round!.id, 'synthetic-step-two')
  const reclaimed = await runtime.validation.claimTarget({ accountId, stageRunId, roundId: second.round!.id, stepRunId: 'synthetic-step-two',
    targetCount: 5, task: task('synthetic-target-two', 'synthetic-step-two'), timestamp: new Date().toISOString() })
  assert.equal(reclaimed.status, expectFixed ? 'complete' : 'running')
  assert.equal(reclaimed.content, expectFixed ? 'Synthetic completed episode one' : '')
  assert.equal(reclaimed.reusedFromId, expectFixed ? 'synthetic-target-one' : undefined)
  out.retryReuse = { beforeRetryRoundStatus: paused.round!.status, afterRetryRoundStatus: old!.status,
    sameTargetInputHash: true, newTargetStatus: reclaimed.status, reused: Boolean(reclaimed.reusedFromId), passed: true }
} finally {
  await client?.end({ timeout: 2 })
  await admin.unsafe(`DROP SCHEMA IF EXISTS "${schema}" CASCADE`)
  await admin.end({ timeout: 2 })
}
const paths = ['scripts/performance/episode-five-repro.ts', 'apps/api/src/modules/screenwriting/engine/step-runner.ts',
  'apps/api/src/modules/screenwriting/capability/ai-sdk-model-gateway.ts', 'apps/api/src/modules/screenwriting/stage-operations.drizzle-repository.ts',
  'apps/api/src/modules/screenwriting/validation-runtime.drizzle-repository.ts']
out.sourceSha256 = Object.fromEntries(await Promise.all(paths.map(async path => [path, createHash('sha256').update(await readFile(path)).digest('hex')])))
out.completed = true
await Bun.write(`docs/performance/evidence/production-episode-five-${expectFixed ? 'fixed' : 'repro'}.json`, JSON.stringify(out, null, 2) + '\n')
console.log(JSON.stringify(out, null, 2))
