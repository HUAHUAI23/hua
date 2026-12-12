import { DrizzleScriptCheckpointRecovery } from './checkpoint-recovery.drizzle-repository'
import { DrizzleScriptCheckpointLedger } from './checkpoint-ledger.drizzle-repository'
import { DrizzleGenerationTargetStore } from './generation-target-store.drizzle-repository'
import { upgradeGenerationTargets } from '../../db/upgrade-generation-targets'
import { shortDramaSkeleton as blankFreeCreationStages } from './method-pack/free-creation'
import { normalizeScriptStage, scriptStageDocumentSlots } from '@mina/contracts/modules/screenwriting'
import '../../config/load-env'
import { beforeAll,afterAll,describe,expect,test } from 'bun:test'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { sql } from 'drizzle-orm'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { DrizzleScreenwritingRuntimeRepository } from './runtime.drizzle-repository'
import { DrizzleScreenwritingRepository } from './screenwriting.drizzle-repository'
import { DrizzleScriptCheckpointCommitter } from './checkpoint-committer'
import { InMemoryScriptEventBus } from './screenwriting-event-bus'
import { DrizzleScriptStageOperations } from './stage-operations.drizzle-repository'
import { DrizzleScriptCandidateMaterializer } from './candidate-materializer.drizzle-repository'
import { ScriptStagesService } from './services/script-stages.service'
import { ScriptsService } from './services/scripts.service'
import { ScriptLlmTraceService } from './services/script-llm-trace.service'
import { ScriptStepRunner } from './engine/step-runner'
import type { ScriptModelGateway } from './capability/model-gateway'
import { ScriptDocumentsService } from './services/script-documents.service'
import { ModelCallError } from '../../lib/ai/model-errors'
import { scriptValidationSnapshot } from './validation/runtime'
import { defaultScriptValidationSettings } from './validation/defaults'
import { resolveScriptPlaybook } from './capability/playbook-resolution'
import { ScriptStageChecksResponseSchema,type ScriptValidationRunRecord } from '@mina/contracts/modules/screenwriting'
import { readScriptUserMessage } from './capability/context-assembler'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL ?? (process.env.MINA_SCRIPT_CHECK_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const schemaName = `script_runtime_test_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!databaseUrl)('free-creation runtime PostgreSQL ownership, budgets and commit guards', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  let runtime: DrizzleScreenwritingRuntimeRepository, repository: DrizzleScreenwritingRepository
  const timestamp = new Date().toISOString()
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!)); scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 4, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['accounts', 'script_playbooks', 'script_playbook_stages', 'script_playbook_modules', 'script_configuration_requests', 'scripts', 'script_sessions', 'script_stage_runs', 'script_playbook_snapshots', 'script_cast_sync_jobs', 'script_step_runs', 'script_documents', 'script_document_versions',
      'script_document_proposals', 'script_document_proposal_revisions', 'script_step_run_outputs', 'script_episodes', 'script_session_messages', 'script_run_events', 'script_event_streams', 'script_llm_calls', 'script_llm_call_payloads', 'script_llm_call_results',
      'script_generation_configs', 'script_generation_rounds', 'script_generation_targets', 'script_generation_target_chunks', 'script_delivery_checks', 'script_checkpoints', 'script_rollback_previews'])
    await client.unsafe("INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES ('account-a', 'user-a', 'Test', 'test-root')")
    db = drizzle({ client }) as MinaDbClient
    runtime = new DrizzleScreenwritingRuntimeRepository(db)
    repository = new DrizzleScreenwritingRepository(db)
    await repository.createScript({ accountId: 'account-a', id: 'script-one', title: 'Runtime', locale: 'zh-Hans', timestamp })
    await runtime.ensureSession({ accountId: 'account-a', id: 'session-one', scriptId: 'script-one', stage: 1, timestamp })
    await runtime.createStageRun({ accountId: 'account-a', id: 'stage-one', scriptId: 'script-one', sessionId: 'session-one', stage: 1, status: 'running', timestamp })
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end() }
  })
  const begin = (requestId: string) => ({ accountId: 'account-a', stageRunId: 'stage-one', requestId, requestHash: 'one-intent', inputHash: 'one-input',
    snapshot: scriptValidationSnapshot(resolveScriptPlaybook('zh-Hans')), settings: { ...defaultScriptValidationSettings, maxAttempts: 3 }, timestamp, expectedStateRevision: 1 })
  test('document metadata and scoped body reads preserve identities without selecting unrelated manuscripts', async () => {
    const accountId = 'account-a', scriptId = 'metadata-projection-script'
    await repository.createScript({ accountId, id: scriptId, title: 'Metadata projections', locale: 'en', timestamp })
    for (const [index, docType] of (['synopsis_package', 'outline_package', 'custom_material'] as const).entries()) {
      await repository.createDocument({ accountId, scriptId, id: `metadata-doc-${index}`, versionId: `metadata-version-${index}`,
        title: `Document ${index}`, content: `MANUSCRIPT-${index} 🐈`.repeat(10_000), contentFormat: 'freeform', bodySectionId: 'sec_body',
        docType, timestamp })
    }
    const queries: string[] = []
    const logged = new DrizzleScreenwritingRepository(drizzle({ client, logger: { logQuery(query) { queries.push(query) } } }) as MinaDbClient)
    const summaries = await logged.listDocumentSummaries({ accountId, scriptId })
    const summarySql = queries.at(-1)!
    expect(summarySql.slice(0, summarySql.indexOf(' from '))).not.toContain('"content"')
    const bodies = await logged.listDocuments({ accountId, scriptId })
    expect(summaries).toEqual(bodies.map(({ content: _content, ...summary }) => summary))
    expect(JSON.stringify(summaries).length).toBeLessThan(JSON.stringify(bodies).length / 100)
    expect(await logged.listDocuments({ accountId, scriptId, documentIds: ['metadata-doc-1'] })).toEqual(bodies.filter(item => item.id === 'metadata-doc-1'))
    expect(await logged.listDocuments({ accountId, scriptId, documentIds: [] })).toEqual([])
    expect(await logged.listDocumentSummaries({ accountId, scriptId, docType: 'outline_package' })).toEqual(summaries.filter(item => item.docType === 'outline_package'))
    expect(await logged.listDocumentSummaries({ accountId: 'account-b', scriptId })).toEqual([])
    await client`UPDATE script_documents SET deleted_at = now() WHERE id = 'metadata-doc-2'`
    expect((await logged.listDocumentSummaries({ accountId, scriptId })).map(item => item.id)).not.toContain('metadata-doc-2')
    expect(await logged.listDocuments({ accountId, scriptId, documentIds: ['metadata-doc-2'] })).toEqual([])
  })

  test('incremental bodies retain Unicode, reader snapshots, completion idempotency and legacy migration', async () => {
    const accountId = 'account-a', scriptId = 'chunks-script', stageRunId = 'chunks-stage', stepRunId = 'chunks-step'
    await repository.createScript({ accountId, id: scriptId, title: 'Incremental bodies', locale: 'en', timestamp })
    const session = await runtime.ensureSession({ accountId, id: 'chunks-session', scriptId, stage: 1, timestamp })
    await runtime.createStageRun({ accountId, id: stageRunId, scriptId, sessionId: session.id, stage: 1, status: 'running', timestamp })
    const initial = await runtime.validation.begin({ ...begin('chunks-request'), stageRunId })
    await runtime.createOrFindStepRun({ accountId, id: stepRunId, stageRunId, generationRoundId: initial.round!.id,
      stage: 1, step: 1, attempt: 0, cursorFrom: 0, cursorTo: 0, moduleFingerprints: {}, moduleKeys: [], modelTier: 'main', stageInstructionHash: 'instruction', timestamp })
    const owner = { accountId, stageRunId, stepRunId, roundId: initial.round!.id }
    const task = { id: 'chunks-target', documentId: 'chunks-document', docType: 'custom_material', sectionId: 'sec_body',
      inputHash: 'chunks-input', stepRunId, status: 'running' as const, content: '', createdAt: timestamp, updatedAt: timestamp }
    await runtime.validation.claimTarget({ ...owner, task, targetCount: 1, timestamp })
    // Place a surrogate pair exactly over the nominal chunk boundary.
    const first = '文'.repeat(32_767) + '🐈' + '\r\n literal ```json and spaces  '
    const second = first + ' 新段落'.repeat(3000)
    const save = (content: string, status: 'running' | 'complete' = 'running') => runtime.validation.saveTarget({ ...owner, taskId: task.id, content, status, timestamp })
    await save(first)
    const store = new DrizzleGenerationTargetStore(db), oldRows = await store.rows(accountId, owner.roundId)
    const [roundBefore] = await client`SELECT xmin::text AS revision FROM script_generation_rounds WHERE id = ${owner.roundId}`
    await save(second)
    expect((await store.hydrate(oldRows))[0]?.content).toBe(first)
    const [beforeRetry] = await client`SELECT count(*)::integer AS count FROM script_generation_target_chunks WHERE task_id = ${task.id}`
    await save(second)
    const [afterRetry] = await client`SELECT count(*)::integer AS count FROM script_generation_target_chunks WHERE task_id = ${task.id}`
    expect(afterRetry!.count).toBe(beforeRetry!.count)
    const [roundAfter] = await client`SELECT xmin::text AS revision,record FROM script_generation_rounds WHERE id = ${owner.roundId}`
    expect(roundAfter!.revision).toBe(roundBefore!.revision)
    expect(roundAfter!.record.targetTasks).toEqual([])
    expect((await runtime.validation.read(accountId, stageRunId)).round?.targetTasks[0]?.content).toBe(second)
    // Final canonical text may replace an intermediate preview; older readers still see their version.
    const canonical = 'Final exact text 🐈\r\n' + '终稿'.repeat(20_000)
    await save(canonical, 'complete'); await save(canonical, 'complete')
    expect((await store.hydrate(oldRows))[0]?.content).toBe(first)
    expect((await store.read(accountId, owner.roundId))[0]?.content).toBe(canonical)
    await expect(save('late partial')).rejects.toThrow('SCRIPT_GENERATION_TARGET_STALE')

    const legacyTask = { ...task, id: 'legacy-chunks-target', documentId: 'legacy-chunks-document', content: first, status: 'complete' }
    const existingTask = (await store.read(accountId, owner.roundId))[0]!
    await client`UPDATE script_generation_rounds SET record = jsonb_set(record,'{targetTasks}',${JSON.stringify([existingTask, legacyTask])}::text::jsonb) WHERE id = ${owner.roundId}`
    await upgradeGenerationTargets(client); await upgradeGenerationTargets(client)
    expect((await store.read(accountId, owner.roundId)).map(item => item.content)).toContain(first)
    expect((await client`SELECT record->'targetTasks' AS tasks FROM script_generation_rounds WHERE id = ${owner.roundId}`)[0]!.tasks).toEqual([])
    // A reusable source stays immutable even if a later caller creates a
    // mutable borrower. Both replacement and prefix-preserving edits detach.
    for (const [index, next] of ['Replacement 🐈', canonical + ' appended'].entries()) {
      const borrowed = { ...existingTask, id: `borrowed-${index}`, documentId: `borrowed-document-${index}`,
        status: 'running' as const, reusedFromId: task.id }
      await store.create(owner, borrowed, index + 2)
      const snapshot = (await store.rows(accountId, owner.roundId)).filter(row => row.id === borrowed.id)
      await store.save({ ...owner, taskId: borrowed.id, content: next, status: 'running', timestamp })
      expect((await store.read(accountId, owner.roundId)).find(item => item.id === borrowed.id)?.content).toBe(next)
      expect((await store.hydrate(snapshot))[0]?.content).toBe(canonical)
      expect((await store.read(accountId, owner.roundId)).find(item => item.id === task.id)?.content).toBe(canonical)
      expect((await store.rows(accountId, owner.roundId)).find(row => row.id === borrowed.id)?.bodySourceId).toBeNull()
    }
  })
  test('author cancellation fences remote workers, preserves completed drafts and partial text, and is idempotent', async () => {
    const accountId = 'account-a', scriptId = 'cancel-script', stageRunId = 'cancel-stage', stepRunId = 'cancel-step'
    await repository.createScript({ accountId, id: scriptId, title: 'Cancel a silent model', locale: 'en', timestamp })
    const session = await runtime.ensureSession({ accountId, id: 'cancel-session', scriptId, stage: 1, timestamp })
    await runtime.createStageRun({ accountId, id: stageRunId, scriptId, sessionId: session.id, stage: 1, status: 'running', timestamp })
    const initial = await runtime.validation.begin({ ...begin('cancel-request'), stageRunId })
    await runtime.createOrFindStepRun({ accountId, id: stepRunId, stageRunId, generationRoundId: initial.round!.id,
      stage: 1, step: 1, attempt: 0, cursorFrom: 0, cursorTo: 0, moduleFingerprints: {}, moduleKeys: [], modelTier: 'main', stageInstructionHash: 'instruction', timestamp })
    const owner = { accountId, stageRunId, stepRunId, roundId: initial.round!.id }
    for (const id of ['complete', 'partial']) {
      await runtime.validation.claimTarget({ ...owner, targetCount: 2, timestamp, task: { id: `cancel-${id}`, documentId: `cancel-doc-${id}`,
        docType: 'custom_material', sectionId: 'sec_body', inputHash: id, stepRunId, status: 'running', content: '', createdAt: timestamp, updatedAt: timestamp } })
      await runtime.validation.saveTarget({ ...owner, taskId: `cancel-${id}`, content: `${id} draft`, status: id === 'complete' ? 'complete' : 'running', timestamp })
    }
    const gateway: ScriptModelGateway = { async generateCreativeText() { throw new Error('Must not generate') }, async extractStructuredData() { throw new Error('Must not generate') } }
    const documents = new ScriptDocumentsService(repository)
    const service = new ScriptStagesService(repository, runtime, documents, new ScriptsService(repository), new ScriptStepRunner(runtime, documents, gateway))
    await expect(service.cancelStep('another-account', scriptId, stepRunId)).rejects.toMatchObject({ status: 404 })
    expect(await service.cancelStep(accountId, scriptId, stepRunId)).toMatchObject({ status: 'failed', errorCode: 'SCRIPT_STEP_CANCELLED' })
    expect(await service.cancelStep(accountId, scriptId, stepRunId)).toMatchObject({ status: 'failed', errorCode: 'SCRIPT_STEP_CANCELLED' })
    const round = (await runtime.validation.read(accountId, stageRunId)).round!
    expect(round).toMatchObject({ status: 'paused' })
    expect(round.targetTasks.find(task => task.id === 'cancel-complete')).toMatchObject({ status: 'complete', content: 'complete draft' })
    expect(round.targetTasks.find(task => task.id === 'cancel-partial')).toMatchObject({ status: 'failed', content: 'partial draft', errorDetails: { requestOutcome: 'unknown' } })
    expect(await runtime.heartbeatStepRun({ ...owner, timestamp })).toBe(false)
    await expect(runtime.validation.saveTarget({ ...owner, taskId: 'cancel-partial', content: 'late result', status: 'complete', timestamp })).rejects.toThrow('SCRIPT_GENERATION_ROUND_STALE')
    expect((await runtime.listEvents(accountId, scriptId, 0, 100)).filter(event => event.type === 'step.interrupted')).toHaveLength(1)
  })
  for (const scenario of ['same', 'changed-target', 'changed-round', 'superseded'] as const) {
    test(`real revise transaction reuses only authoritative completed drafts: ${scenario}`, async () => {
      const accountId = 'account-a', scriptId = `retry-${scenario}`, stageRunId = `retry-stage-${scenario}`
      await repository.createScript({ accountId, id: scriptId, title: 'Recovery', locale: 'zh-Hans', timestamp })
      const session = await runtime.ensureSession({ accountId, id: `retry-session-${scenario}`, scriptId, stage: 3, timestamp })
      await runtime.createStageRun({ accountId, id: stageRunId, scriptId, sessionId: session.id, stage: 3,
        cursorFrom: 1, cursorTo: 5, status: 'running', timestamp })
      const initial = await runtime.validation.begin({ ...begin(`first-${scenario}`), stageRunId })
      const claimStep = (roundId: string, id: string) => runtime.createOrFindStepRun({ accountId, id, stageRunId, generationRoundId: roundId,
        stage: 3, step: 1, cursorFrom: 1, cursorTo: 5, attempt: 0, moduleFingerprints: {}, moduleKeys: [],
        modelTier: 'main', stageInstructionHash: 'synthetic-instruction', timestamp })
      const stepRunId = `first-step-${scenario}`
      await claimStep(initial.round!.id, stepRunId)
      const owner = { accountId, stageRunId, stepRunId, roundId: initial.round!.id }
      const task = (id: string, stepId: string) => ({ id, stepRunId: stepId, documentId: `retry-doc-${scenario}`,
        docType: 'episode_beatsheet' as const, sectionId: 'sec_body', episodeNumber: 1, inputHash: 'same-target',
        status: 'running' as const, content: '', createdAt: timestamp, updatedAt: timestamp })
      const originalTaskId = `first-target-${scenario}`
      await runtime.validation.claimTarget({ ...owner, targetCount: 5, task: task(originalTaskId, stepRunId), timestamp })
      await runtime.validation.saveTarget({ ...owner, taskId: originalTaskId, status: 'complete', content: 'Previously generated draft', timestamp })
      await runtime.failStepRun({ ...owner, errorCode: 'AI_CONTEXT_TOO_LARGE', errorMessage: 'Synthetic failure', latencyMs: 1, timestamp })
      const paused = (await runtime.findStageRun(accountId, scriptId, 3))!
      await new DrizzleScriptStageOperations(db).execute({ accountId, scriptId, stage: 3, operation: 'revise', payload: {},
        requestId: `revise-${scenario}`, expectedStateRevision: paused.stateRevision!, expectedPendingStepRunId: null }, async scope => {
        await scope.runtime.updateStageRun({ accountId, scriptId, stage: 3, status: 'running', generationRoundId: null,
          pendingStepRunId: null, pauseReason: null, timestamp })
        return (await scope.runtime.findStageRun(accountId, scriptId, 3))!
      })
      const [closed] = await client`SELECT record->>'status' AS status FROM script_generation_rounds WHERE id=${initial.round!.id}`
      expect(closed!.status).toBe('completed')
      if (scenario === 'superseded') await runtime.updateStepRun({ accountId, stepRunId, status: 'superseded', finishedAt: timestamp })
      const current = (await runtime.findStageRun(accountId, scriptId, 3))!
      const next = await runtime.validation.begin({ ...begin(`next-${scenario}`), stageRunId,
        expectedStateRevision: current.stateRevision!, inputHash: scenario === 'changed-round' ? 'new-input' : 'one-input' })
      const nextStepId = `next-step-${scenario}`
      await claimStep(next.round!.id, nextStepId)
      const claim = { accountId, stageRunId, roundId: next.round!.id, stepRunId: nextStepId, targetCount: 5, timestamp,
        task: { ...task(`next-target-${scenario}`, nextStepId), inputHash: scenario === 'changed-target' ? 'new-target' : 'same-target' } }
      await expect(runtime.validation.claimTarget({ ...claim, accountId: 'another-account' })).rejects.toThrow()
      const recovered = await runtime.validation.claimTarget(claim)
      expect(recovered.status).toBe(scenario === 'same' ? 'complete' : 'running')
      expect(recovered.content).toBe(scenario === 'same' ? 'Previously generated draft' : '')
      expect(recovered.reusedFromId).toBe(scenario === 'same' ? originalTaskId : undefined)
    })
  }
  test('five-episode runner retries only the failed fifth episode after the real revise transaction', async () => {
    const accountId = 'account-a', scriptId = 'five-episode-retry', stageRunId = 'five-episode-stage'
    const script = await repository.createScript({ accountId, id: scriptId, title: 'Five episodes', locale: 'zh-Hans', timestamp })
    const episodes = Array.from({ length: 5 }, (_, index) => ({ id: `five-episode-${index + 1}`, scriptId, number: index + 1, title: `Episode ${index + 1}` }))
    await repository.createEpisodes({ accountId, episodes, timestamp })
    const targets = await Promise.all(episodes.map(async episode => {
      const document = await repository.createDocument({ accountId, scriptId, episodeId: episode.id,
        id: `five-document-${episode.number}`, docType: 'episode_beatsheet', title: episode.title, ownerStage: 3, ownerStepId: 'step_3_6',
        content: '## 细纲 [sec_body]\n原稿', versionId: `five-version-${episode.number}`, timestamp })
      return { content: document.content, documentId: document.id, docType: document.docType, sectionId: 'sec_body',
        ownerStage: 3, ownerStepId: 'step_3_6', episodeId: episode.id, episodeNumber: episode.number }
    }))
    const session = await runtime.ensureSession({ accountId, id: 'five-session', scriptId, stage: 3, timestamp })
    await runtime.createStageRun({ accountId, id: stageRunId, scriptId, sessionId: session.id, stage: 3,
      cursorFrom: 1, cursorTo: 5, status: 'running', timestamp })
    const stageRun = (await runtime.updateStageRun({ accountId, scriptId, stage: 3, step: 6, timestamp }))!
    const calls: number[] = []
    let failedOnce = false
    const gateway: ScriptModelGateway = {
      async extractStructuredData() { throw new Error('Unexpected structured call') },
      async generateCreativeText(input) {
        await input.beforeCall?.()
        if (input.trace.callId?.startsWith('reply_')) return { value: '五集已完成。', usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0 } }
        const episode = readScriptUserMessage(input.user).outputs[0].episodeNumber as number
        calls.push(episode)
        if (episode === 5 && !failedOnce) { failedOnce = true; throw new ModelCallError('AI_CONTEXT_TOO_LARGE') }
        return { value: `第 ${episode} 集完整细纲`, usage: { promptTokens: 85_000, completionTokens: 5_000, cachedTokens: 0 } }
      },
    }
    const documents = new ScriptDocumentsService(repository)
    const input = { accountId, script, stageRun, targets, upstream: 'Synthetic outline', playbook: resolveScriptPlaybook('zh-Hans') }
    await expect(new ScriptStepRunner(runtime, documents, gateway).run(input)).rejects.toThrow('AI_CONTEXT_TOO_LARGE')
    const failed = (await runtime.findStageRun(accountId, scriptId, 3))!
    const previous = (await runtime.validation.read(accountId, stageRunId)).round!
    expect(previous.tokensUsed).toBe(360_000)
    expect(previous.targetTasks.map(task => task.status)).toEqual(['complete', 'complete', 'complete', 'complete', 'failed'])
    expect(previous.targetTasks[4]?.errorCode).toBe('AI_CONTEXT_TOO_LARGE')
    await new DrizzleScriptStageOperations(db).execute({ accountId, scriptId, stage: 3, operation: 'revise', payload: {},
      requestId: 'five-retry', expectedStateRevision: failed.stateRevision!, expectedPendingStepRunId: null }, async scope => {
      await scope.runtime.updateStageRun({ accountId, scriptId, stage: 3, status: 'running', generationRoundId: null,
        pendingStepRunId: null, pauseReason: null, timestamp })
      return (await scope.runtime.findStageRun(accountId, scriptId, 3))!
    })
    const restarted = new DrizzleScreenwritingRuntimeRepository(db)
    const result = await new ScriptStepRunner(restarted, documents, gateway).run({ ...input,
      stageRun: (await restarted.findStageRun(accountId, scriptId, 3))! })
    expect(calls).toEqual([1, 2, 3, 4, 5, 5])
    expect(result.generation.patches.map(patch => patch.replacement)).toEqual(episodes.map(episode => `第 ${episode.number} 集完整细纲`))
    const resumed = (await restarted.validation.read(accountId, stageRunId)).round!
    expect(resumed.tokensUsed).toBe(90_000)
    expect(resumed.targetTasks.slice(0, 4).every(task => Boolean(task.reusedFromId))).toBe(true)
    expect(resumed.targetTasks.every(task => task.status === 'complete')).toBe(true)
    console.log('SCRIPT_FIFTH_EPISODE_RECOVERY', JSON.stringify({ calls, completedDraftsReused: 4, retrySyntheticTokens: resumed.tokensUsed,
      firstRoundSyntheticTokens: previous.tokensUsed, realAiCalls: 0, productionWrites: 0 }))
  })
  test('running checks poll selects only stage columns and interrupted checks retain complete durable bodies', async () => {
    const scriptId = 'poll-story', stageRunId = 'poll-stage', stepRunId = 'poll-step', accountId = 'account-a'
    const content = '稿件😀'.repeat(20000)
    const playbook = resolveScriptPlaybook('zh-Hans')
    await repository.createScript({ accountId, id: scriptId, title: 'Polling', locale: 'zh-Hans', timestamp })
    await runtime.ensureSession({ accountId, id: 'poll-session', scriptId, stage: 1, timestamp })
    await runtime.createStageRun({ accountId, id: stageRunId, scriptId, sessionId: 'poll-session', stage: 1, status: 'running', timestamp,
      playbookSnapshot: { ...playbook, stages: playbook.stages.map(stage => ({ ...stage, instruction: content })) } })
    const initial = await runtime.validation.begin({ ...begin('poll-request'), stageRunId })
    await runtime.createOrFindStepRun({ accountId, id: stepRunId, stageRunId, generationRoundId: initial.round!.id,
      stage: 1, step: 1, attempt: 0, cursorFrom: 0, cursorTo: 0, moduleFingerprints: {}, moduleKeys: [], modelTier: 'main', stageInstructionHash: 'instruction', timestamp })
    const owner = { accountId, stageRunId, stepRunId, roundId: initial.round!.id }
    await runtime.validation.claimTarget({ ...owner, targetCount: 1, timestamp, task: { id: 'poll-target', documentId: 'poll-document',
      docType: 'custom_material', sectionId: 'sec_body', inputHash: 'poll-input', stepRunId, status: 'running', content: '', createdAt: timestamp, updatedAt: timestamp } })
    await runtime.validation.saveTarget({ ...owner, taskId: 'poll-target', content, status: 'running', timestamp })
    await runtime.validation.record({ roundId: owner.roundId, generation: { patches: [], report: { title: 'Saved', sections: [] } }, tokens: 0,
      run: { id: 'poll-validation', accountId, stageRunId, stepRunId, configId: initial.config!.id, mode: 'active', inputHash: 'poll-snapshot', results: [],
        inputSnapshot: { documents: [{ id: 'poll-document', docType: 'custom_material', content, revision: 1 }], facts: {}, step: 1, when: 'after_write', targets: [] },
        decision: { action: 'ready', reason: 'clean', findingIds: [] }, createdAt: timestamp } })
    const queries: string[] = []
    const observedDb = drizzle({ client, logger: { logQuery(query) { queries.push(query) } } }) as MinaDbClient
    const observedRuntime = new DrizzleScreenwritingRuntimeRepository(observedDb), observedRepository = new DrizzleScreenwritingRepository(observedDb)
    const documents = new ScriptDocumentsService(observedRepository)
    const gateway: ScriptModelGateway = { async generateCreativeText() { throw new Error('AI must not be called') },
      async extractStructuredData() { throw new Error('AI must not be called') } }
    const service = new ScriptStagesService(observedRepository, observedRuntime, documents, new ScriptsService(observedRepository), new ScriptStepRunner(observedRuntime, documents, gateway))
    const progress = ScriptStageChecksResponseSchema.parse(await service.checks(accountId, scriptId, 1, 'poll'))
    expect(progress).toMatchObject({ detail: 'progress', round: null, current: null, config: null, stale: true, stageRun: { status: 'running', allowedActions: [] } })
    expect(queries).toHaveLength(1)
    expect(queries[0]).toContain('"script_stage_runs"')
    expect(queries[0]).not.toContain('playbook_snapshot')
    expect(JSON.stringify(progress)).not.toContain(content)
    await expect(service.checks('foreign-account', scriptId, 1, 'poll')).rejects.toThrow('Script stage run not found')
    await expect(service.checks(accountId, 'another-script', 1, 'poll')).rejects.toThrow('Script stage run not found')
    const full = ScriptStageChecksResponseSchema.parse(await service.checks(accountId, scriptId, 1))
    expect(full.round?.targetTasks[0]?.content).toBe(content)
    expect(full.current?.inputSnapshot.documents[0]?.content).toBe(content)
    await runtime.failStepRun({ ...owner, errorCode: 'INTERRUPTED', errorMessage: 'Synthetic failure', latencyMs: 1, timestamp })
    const interrupted = ScriptStageChecksResponseSchema.parse(await service.checks(accountId, scriptId, 1, 'poll'))
    expect(interrupted).toMatchObject({ detail: 'full', stageRun: { status: 'awaiting_checkpoint' }, round: { status: 'paused' } })
    expect(interrupted.round?.targetTasks[0]?.content).toBe(content)
    expect(interrupted.current?.inputSnapshot.documents[0]?.content).toBe(content)
    console.log('SCRIPT_CHECKS_POLL_OBSERVATION', JSON.stringify({ charactersPerBody: content.length, fullJsonBytes: Buffer.byteLength(JSON.stringify(full)),
      progressJsonBytes: Buffer.byteLength(JSON.stringify(progress)), runningSqlStatements: 1, largeBodyTablesRead: 0,
      limitation: 'Synthetic uncompressed responses and SQL projection; not a database throughput or 1000-user benchmark.' }))
  })
  test('durable event pages preserve concurrent commit order and account boundaries', async () => {
    const scriptId = 'paged-events'
    await repository.createScript({ accountId: 'account-a', id: scriptId, title: 'Event pages', locale: 'en', timestamp })
    await Promise.all(Array.from({ length: 123 }, (_, i) => runtime.appendEvent({
      accountId: 'account-a', scriptId, id: `paged-event-${i}`, timestamp, type: 'stage.started', payload: { stage: 1 },
    })))
    const first = await runtime.listEvents('account-a', scriptId, 0, 50)
    const second = await runtime.listEvents('account-a', scriptId, first.at(-1)!.sequence, 50)
    const third = await runtime.listEvents('account-a', scriptId, second.at(-1)!.sequence, 50)
    expect([first.length, second.length, third.length]).toEqual([50, 50, 23])
    expect([...first, ...second, ...third].map(event => event.sequence)).toEqual(Array.from({ length: 123 }, (_, i) => i + 1))
    expect(new Set([...first, ...second, ...third].map(event => event.id)).size).toBe(123)
    expect(await runtime.listEvents('another-account', scriptId, 0, 50)).toEqual([])
    expect(await runtime.listEvents('account-a', 'missing-script', 0, 50)).toEqual([])
  })
  test('pruned event holes reset to retained snapshots without reusing sequences or mutating the script row', async () => {
    const scriptId = 'pruned-event-stream'
    await repository.createScript({ accountId: 'account-a', id: scriptId, title: 'Pruned stream', locale: 'en', timestamp })
    const [before] = await client`SELECT xmin::text AS revision FROM scripts WHERE id = ${scriptId}`
    const append = (id: string) => runtime.appendEvent({ accountId: 'account-a', scriptId, id, timestamp,
      type: 'step.delta', payload: { phase: 'target_completed', stepRunId: 'one-step' } })
    for (let index = 1; index <= 4; index++) await append(`prune-${index}`)
    await client.begin(async tx => {
      await tx`DELETE FROM script_run_events WHERE script_id = ${scriptId} AND sequence IN (2,4)`
      await tx`UPDATE script_event_streams SET replay_floor = 4 WHERE script_id = ${scriptId}`
    })
    const [reset] = await runtime.listEvents('account-a', scriptId, 0)
    expect(reset).toMatchObject({ type: 'stream.reset', sequence: 4, payload: { replayFloor: 4 } })
    expect((reset!.payload.events as { sequence: number }[]).map(item => item.sequence)).toEqual([1,3])
    expect((await append('prune-5')).sequence).toBe(5)
    // A client already ahead of the deleted rows still replaces its cached view.
    expect((await runtime.listEvents('account-a', scriptId, 5, 100, String(reset!.payload.streamEpoch), 0))[0]?.type).toBe('stream.reset')
    expect(await runtime.listEvents('account-a', scriptId, 5, 100, String(reset!.payload.streamEpoch), 4)).toEqual([])
    await client`DELETE FROM script_run_events WHERE script_id = ${scriptId}`
    await client`UPDATE script_event_streams SET replay_floor = last_sequence WHERE script_id = ${scriptId}`
    const [empty] = await runtime.listEvents('account-a', scriptId, 0)
    expect(empty!.payload.events).toEqual([])
    expect((await append('prune-6')).sequence).toBe(6)
    const [after] = await client`SELECT xmin::text AS revision FROM scripts WHERE id = ${scriptId}`
    expect(after!.revision).toBe(before!.revision)
    await expect(append('prune-6')).rejects.toThrow()
    expect((await append('prune-7')).sequence).toBe(7)
    expect((await runtime.listEvents('account-a', scriptId, 999))[0]).toMatchObject({ type: 'stream.reset', sequence: 7 })
    expect((await runtime.listEvents('account-a', scriptId, 7, 100, 'old-epoch', 5))[0]?.type).toBe('stream.reset')
    expect(await runtime.listEvents('another-account', scriptId, 0)).toEqual([])
  })

  test('reset snapshots keep lifecycle context when 1000 observations belong to three noisy calls', async () => {
    const scriptId = 'noisy-event-reset'
    await repository.createScript({ accountId: 'account-a', id: scriptId, title: 'Noisy calls', locale: 'en', timestamp })
    await runtime.appendEvent({ accountId: 'account-a', scriptId, id: 'noisy-context', timestamp,
      type: 'step.started', payload: { stepRunId: 'noisy-step', contextSources: [{ title: 'Author reference' }] } })
    await client`INSERT INTO script_run_events(id,account_id,script_id,sequence,type,payload,created_at,updated_at)
      SELECT 'noisy-' || n, 'account-a', ${scriptId}, n + 1, 'step.delta',
        jsonb_build_object('phase','model_progress','stepRunId','noisy-step','modelCallId','call-' || (n % 3)),
        ${timestamp}::timestamptz, ${timestamp}::timestamptz FROM generate_series(1,1000) n`
    await client`UPDATE script_event_streams SET last_sequence = 1001 WHERE script_id = ${scriptId}`
    const [reset] = await runtime.listEvents('account-a', scriptId, 0, 50, '')
    const snapshot = reset!.payload.events as { id: string; sequence: number }[]
    expect(snapshot.map(item => item.sequence)).toEqual([1,999,1000,1001])
    expect(snapshot[0]!.id).toBe('noisy-context')
  })

  test('historical conversation resolves the original request ID and excludes other rounds and accounts', async () => {
    const scriptId = 'conversation-script', stageRunId = 'conversation-stage', sessionId = 'conversation-session', stepRunId = 'conversation-step'
    await repository.createScript({ accountId: 'account-a', id: scriptId, title: 'Conversation', locale: 'en', timestamp })
    await runtime.ensureSession({ accountId: 'account-a', id: sessionId, scriptId, stage: 1, timestamp })
    await runtime.createStageRun({ accountId: 'account-a', id: stageRunId, scriptId, sessionId, stage: 1, status: 'running', timestamp })
    const initial = await runtime.validation.begin({ ...begin('conversation-request'), stageRunId, userNotes: 'Keep the original opening.' })
    await runtime.createOrFindStepRun({ accountId: 'account-a', id: stepRunId, stageRunId, generationRoundId: initial.round!.id,
      stage: 1, step: 1, attempt: 0, cursorFrom: 0, cursorTo: 0, moduleFingerprints: {}, moduleKeys: [], modelTier: 'main', stageInstructionHash: 'instruction', timestamp })
    const message = { accountId: 'account-a', sessionId, timestamp }
    await runtime.appendMessage({ ...message, id: 'conversation-author', kind: 'user_note', role: 'user', body: { type: 'text', text: 'Keep the original opening.', inputScope: { stage: 1, step: 1, requestId: 'conversation-request' } } })
    await runtime.appendMessage({ ...message, id: 'conversation-reply', stepRunId, kind: 'step_report', role: 'agent', body: { type: 'step_report', title: '', moduleKeys: [], status: 'succeeded', sections: [{ id: 'assistant_reply', title: '', content: 'Kept the opening.' }] } })
    for (let index = 0; index < 51; index++) await runtime.appendMessage({ ...message, id: `conversation-later-${index}`, kind: 'user_note', role: 'user', body: { type: 'text', text: 'Unrelated later request', inputScope: { stage: 1, step: 1, requestId: `later-${index}` } } })
    const restarted = new DrizzleScreenwritingRuntimeRepository(db)
    expect((await restarted.listStepMessages('account-a', scriptId, stepRunId)).map(message => message.id)).toEqual(['conversation-author', 'conversation-reply'])
    expect(await restarted.listStepMessages('account-b', scriptId, stepRunId)).toEqual([])
    expect(await restarted.listStepMessages('account-a', 'script-one', stepRunId)).toEqual([])
  })

  test('target drafts survive restart; stale writers are fenced and per-target receipts are additive and idempotent', async () => {
    const scriptId = 'target-story', stageRunId = 'target-stage', stepRunId = 'target-step'
    await repository.createScript({ accountId: 'account-a', id: scriptId, title: 'Targets', locale: 'zh-Hans', timestamp })
    await runtime.ensureSession({ accountId: 'account-a', id: 'target-session', scriptId, stage: 1, timestamp })
    await runtime.createStageRun({ accountId: 'account-a', id: stageRunId, scriptId, sessionId: 'target-session', stage: 1, status: 'running', timestamp })
    const attachments = [{ mediaObjectId: 'source-file', name: 'notes.txt', kind: 'text' as const, text: 'Pinned reference', contentHash: 'a'.repeat(64), mimeType: 'text/plain', byteSize: 16 }]
    const initial = await runtime.validation.begin({ ...begin('target-request'), stageRunId, userNotes: '保留结尾，补充人物动作。', attachments })
    await runtime.createOrFindStepRun({ accountId: 'account-a', id: stepRunId, stageRunId, generationRoundId: initial.round!.id,
      stage: 1, step: 1, attempt: 0, cursorFrom: 0, cursorTo: 0, moduleFingerprints: {}, moduleKeys: [], modelTier: 'main', stageInstructionHash: 'instruction', timestamp })
    const owner = { accountId: 'account-a', stageRunId, stepRunId, roundId: initial.round!.id }
    const claim = { ...owner, targetCount: 2, timestamp, task: { id: 'target-one', documentId: 'target-doc', docType: 'custom_material', sectionId: 'sec_body',
      inputHash: 'same-input', stepRunId, status: 'running' as const, content: '', createdAt: timestamp, updatedAt: timestamp } }
    await runtime.validation.claimTarget(claim)
    await runtime.validation.saveTarget({ ...owner, taskId: 'target-one', content: '```json\n{"原文":"求不得 🐈"}\n```', status: 'complete', timestamp })
    const restarted = new DrizzleScreenwritingRuntimeRepository(db)
    expect((await restarted.validation.read('account-a', stageRunId)).round?.userNotes).toBe('保留结尾，补充人物动作。')
    expect((await restarted.validation.read('account-a', stageRunId)).round?.attachments).toEqual(attachments)
    expect((await restarted.validation.read('account-a', stageRunId)).round?.targetTasks[0]?.content).toContain('求不得 🐈')
    await expect(restarted.validation.saveTarget({ ...owner, taskId: 'target-one', content: '覆盖', status: 'running', timestamp })).rejects.toThrow('SCRIPT_GENERATION_TARGET_STALE')
    await expect(restarted.validation.claimTarget({ ...claim, accountId: 'account-b' })).rejects.toThrow()
    const traces = new ScriptLlmTraceService(db)
    const receipt = { trace: { accountId: 'account-a', scriptId, stepRunId, attempt: 0, purpose: 'step' as const, callId: 'target-one' },
      durationMs: 10, finishedAt: new Date(timestamp), startedAt: new Date(timestamp), modelTier: 'main' as const, providerName: 'test',
      requestSystem: '自由创作', requestUser: '目标', responseText: '稿件', usage: { promptTokens: 30, completionTokens: 20, cachedTokens: 10 } }
    await traces.record(receipt)
    await traces.record({ ...receipt, requestSystem: '迟到请求', requestUser: '迟到目标', responseText: '不完整迟到回复',
      errorCode: 'AI_OUTPUT_INTERRUPTED' })
    await traces.record({ ...receipt, trace: { ...receipt.trace, callId: 'target-two' } })
    const savedTraces = await traces.trace('account-a', scriptId, stepRunId)
    expect(savedTraces.items).toHaveLength(2)
    for (const call of savedTraces.items) {
      expect(call).toMatchObject({ requestSystem: '自由创作', requestMessages: [{ role: 'user', content: '目标' }], responseText: '稿件' })
      expect(call.errorCode).toBeUndefined()
    }
    expect(await traces.usage('account-a', scriptId)).toMatchObject({ callCount: 2, promptTokens: 60, completionTokens: 40 })
    expect((await restarted.validation.read('account-a', stageRunId)).round).toMatchObject({ tokensUsed: 100, targetCount: 2 })
    expect(await restarted.findStepRun('account-a', scriptId, stepRunId)).toMatchObject({ promptTokens: 60, completionTokens: 40 })
    const [roundBeforeReceipt] = await client`SELECT xmin::text AS revision,record FROM script_generation_rounds WHERE id = ${owner.roundId}`
    const [stepBeforeReceipt] = await client`SELECT xmin::text AS revision,updated_at FROM script_step_runs WHERE id = ${stepRunId}`
    // A replayed receipt cannot rewrite a large round or extend the worker lease.
    await restarted.validation.recordUsage({ accountId: 'account-a', stepRunId, purpose: 'step', callId: 'target-one',
      timestamp: new Date(Date.parse(timestamp) + 60_000).toISOString(), usage: receipt.usage })
    expect((await client`SELECT xmin::text AS revision,record FROM script_generation_rounds WHERE id = ${owner.roundId}`)[0]).toEqual(roundBeforeReceipt)
    expect((await client`SELECT xmin::text AS revision,updated_at FROM script_step_runs WHERE id = ${stepRunId}`)[0]).toEqual(stepBeforeReceipt)
    await restarted.failStepRun({ ...owner, errorCode: 'interrupted', errorMessage: 'interrupted', latencyMs: 0, timestamp })
    await expect(runtime.validation.saveTarget({ ...owner, taskId: 'target-one', content: '迟到的覆盖', status: 'failed', timestamp })).rejects.toThrow('SCRIPT_GENERATION_ROUND_STALE')
    await restarted.updateStageRun({ accountId: 'account-a', scriptId, stage: 1, status: 'running', generationRoundId: null, timestamp })
    const stage = (await restarted.findStageRun('account-a', scriptId, 1))!
    const next = await restarted.validation.begin({ ...begin('target-retry'), stageRunId, expectedStateRevision: stage.stateRevision! })
    await restarted.createOrFindStepRun({ accountId: 'account-a', id: 'target-step-retry', stageRunId, generationRoundId: next.round!.id,
      stage: 1, step: 1, attempt: 0, cursorFrom: 0, cursorTo: 0, moduleFingerprints: {}, moduleKeys: [], modelTier: 'main', stageInstructionHash: 'instruction', timestamp })
    const reused = await restarted.validation.claimTarget({ ...claim, roundId: next.round!.id, stepRunId: 'target-step-retry',
      task: { ...claim.task, id: 'target-reused', stepRunId: 'target-step-retry' } })
    expect(reused).toMatchObject({ status: 'complete', reusedFromId: 'target-one' })
    expect(reused.content).toContain('求不得 🐈')
    expect((await restarted.validation.read('account-a', stageRunId)).round?.tokensUsed).toBe(0)
  }, 30_000)
  test('simultaneous requests share one round and only one worker spends an attempt', async () => {
    const [one, two] = await Promise.all([runtime.validation.begin(begin('request-one')), runtime.validation.begin(begin('request-one'))])
    expect(one.round?.id).toBe(two.round?.id)
    const claim = (id: string) => runtime.createOrFindStepRun({ accountId: 'account-a', id, stageRunId: 'stage-one', generationRoundId: one.round!.id,
      stage: 1, step: 1, attempt: 0, cursorFrom: 0, cursorTo: 0, moduleFingerprints: {}, moduleKeys: [], modelTier: 'main', stageInstructionHash: 'instruction', timestamp })
    const claims = await Promise.all([claim('step-one'), claim('step-two')])
    expect(claims.filter((item) => item.created)).toHaveLength(1)
    expect(claims[0]!.stepRun.id).toBe(claims[1]!.stepRun.id)
    expect((await runtime.validation.read('account-a', 'stage-one')).round?.attemptsUsed).toBe(1)
    const ownerId = claims[0]!.stepRun.id
    const preparation = { accountId: 'account-a', stageRunId: 'stage-one', roundId: one.round!.id, stepRunId: ownerId, timestamp,
      moduleKeys: ['M01', 'M02'], moduleFingerprints: { M01: 'one', M02: 'two' }, modelTier: 'main' as const,
      routing: { moduleKeys: ['M02'], stepRunId: ownerId, promptTokens: 10, completionTokens: 3, cachedTokens: 0 } }
    await runtime.prepareStepRun(preparation)
    await runtime.prepareStepRun(preparation)
    const restarted = new DrizzleScreenwritingRuntimeRepository(db)
    expect((await restarted.validation.read('account-a', 'stage-one')).round?.routing).toEqual(preparation.routing)
    expect((await restarted.findStepRun('account-a', 'script-one', ownerId))?.moduleKeys).toEqual(['M01', 'M02'])
    await expect(runtime.prepareStepRun({ ...preparation, routing: { ...preparation.routing, moduleKeys: ['M03'] } })).rejects.toThrow('SCRIPT_ROUTING_ALREADY_FROZEN')
    await expect(runtime.prepareStepRun({ ...preparation, accountId: 'account-b' })).rejects.toThrow('SCRIPT_GENERATION_ROUND_STALE')
    await expect(runtime.validation.read('account-b', 'stage-one')).rejects.toThrow('SCRIPT_STAGE_RUN_LOST')
    await expect(runtime.validation.begin({ ...begin('request-one'), requestHash: 'changed-intent' })).rejects.toThrow('SCRIPT_REQUEST_CONFLICT')
    const currentRevision = (await runtime.findStageRun('account-a', 'script-one', 1))!.stateRevision!
    await expect(runtime.validation.begin({ ...begin('new-request-changed-input'), expectedStateRevision: currentRevision, inputHash: 'changed-draft' })).rejects.toThrow('SCRIPT_GENERATION_INPUT_CHANGED')
  })
  test('a process restart and a fresh request cannot reset a paused round budget', async () => {
    const before = await runtime.validation.read('account-a', 'stage-one')
    await runtime.updateStepRun({ accountId: 'account-a', stepRunId: before.round!.lastStepRunId!, finishedAt: timestamp, status: 'failed' })
    await runtime.validation.pause('account-a', 'stage-one', before.round!.id, timestamp)
    const restarted = new DrizzleScreenwritingRuntimeRepository(db)
    const currentStage = (await restarted.findStageRun('account-a', 'script-one', 1))!
    const replay = await restarted.validation.begin({ ...begin('new-http-request'), expectedStateRevision: currentStage.stateRevision! })
    expect(replay.round).toMatchObject({ id: before.round!.id, status: 'paused', attemptsUsed: 1 })
    await expect(restarted.createOrFindStepRun({ accountId: 'account-a', id: 'step-after-restart', stageRunId: 'stage-one', generationRoundId: replay.round!.id,
      stage: 1, step: 1, attempt: 0, cursorFrom: 0, cursorTo: 0, moduleFingerprints: {}, moduleKeys: [], modelTier: 'main', stageInstructionHash: 'instruction', timestamp })).rejects.toThrow('SCRIPT_GENERATION_ROUND_PAUSED')
    expect(await restarted.findStepRun('account-a', 'script-one', 'step-after-restart')).toBeUndefined()
    expect((await restarted.validation.read('account-a', 'stage-one')).round?.attemptsUsed).toBe(1)
  })
  test('provider usage receipts survive failure and restart without double counting or reviving an old worker', async () => {
    const scriptId = 'script-usage-ledger', stageRunId = 'stage-usage-ledger', stepRunId = 'step-usage-ledger'
    await repository.createScript({ accountId: 'account-a', id: scriptId, title: 'Usage', locale: 'zh-Hans', timestamp })
    const session = await runtime.ensureSession({ accountId: 'account-a', id: 'session-usage-ledger', scriptId, stage: 1, timestamp })
    await runtime.createStageRun({ accountId: 'account-a', id: stageRunId, scriptId, sessionId: session.id, stage: 1, status: 'running', timestamp })
    const initial = await runtime.validation.begin({ ...begin('usage-ledger-first'), stageRunId })
    const claim = (id: string, roundId: string) => runtime.createOrFindStepRun({ accountId: 'account-a', id, stageRunId, generationRoundId: roundId,
      stage: 1, step: 1, attempt: 0, cursorFrom: 0, cursorTo: 0, moduleFingerprints: {}, moduleKeys: [], modelTier: 'main', stageInstructionHash: 'instruction', timestamp })
    await claim(stepRunId, initial.round!.id)
    const traces = new ScriptLlmTraceService(db)
    const receipt = { trace: { accountId: 'account-a', scriptId, stepRunId, attempt: 0, purpose: 'step' as const },
      usage: { promptTokens: 30, completionTokens: 20, cachedTokens: 10 }, requestSystem: 'System', requestUser: 'User', responseText: '',
      errorCode: 'AI_NoObjectGeneratedError', errorMessage: 'Invalid output', modelTier: 'main' as const, providerName: 'test',
      durationMs: 10, startedAt: new Date(timestamp), finishedAt: new Date(timestamp) }
    await Promise.all([traces.record(receipt), traces.record(receipt)])
    const usage = { accountId: 'account-a', stepRunId, purpose: 'step' as const, usage: receipt.usage, timestamp }
    await runtime.validation.recordUsage(usage) // caller fallback after the trace receipt
    await runtime.validation.recordUsage({ ...usage, purpose: 'router', usage: { promptTokens: 8, completionTokens: 2, cachedTokens: 0 } })
    const restarted = new DrizzleScreenwritingRuntimeRepository(db)
    expect((await restarted.validation.read('account-a', stageRunId)).round).toMatchObject({ tokensUsed: 50, attemptsUsed: 1,
      callUsage: [{ stepRunId, purpose: 'step', tokens: 50 }, { stepRunId, purpose: 'router', tokens: 10 }] })
    expect(await traces.usage('account-a', scriptId)).toMatchObject({ callCount: 1, promptTokens: 30, completionTokens: 20, cachedTokens: 10 })
    // Step totals include the router call as well as generation; replaying the
    // generation receipt above must not count either call a second time.
    expect((await restarted.findStepRun('account-a', scriptId, stepRunId))).toMatchObject({ promptTokens: 38, completionTokens: 22, cachedTokens: 10 })
    await expect(restarted.validation.recordUsage({ ...usage, accountId: 'account-b' })).rejects.toThrow('SCRIPT_STEP_RUN_LOST')
    await expect(restarted.validation.recordUsage({ ...usage, usage: { ...usage.usage, completionTokens: -1 } })).rejects.toThrow('SCRIPT_MODEL_USAGE_INVALID')
    // Validation after trace/runner accounting sees the same call, not another
    // 50 tokens. This also represents a failure after persisting the candidate.
    await restarted.validation.record({ roundId: initial.round!.id, generation: { patches: [], report: { title: 'Saved', sections: [] } },
      tokens: 50, generationAttempt: true, run: { id: 'usage-ledger-validation', accountId: 'account-a', stageRunId, stepRunId,
        configId: initial.config!.id, mode: 'active', inputHash: 'saved-candidate', results: [],
        inputSnapshot: { documents: [], facts: {}, step: 1, when: 'after_write', targets: [] },
        decision: { action: 'ready', reason: 'clean', findingIds: [] }, createdAt: timestamp } })
    expect((await restarted.validation.read('account-a', stageRunId)).round?.tokensUsed).toBe(50)
    const failure = { accountId: 'account-a', stageRunId, stepRunId, roundId: initial.round!.id, timestamp,
      errorCode: 'TEST_PERSISTENCE_FAILURE', errorMessage: 'Test', latencyMs: 1 }
    expect(await restarted.failStepRun(failure)).toBe(true)
    expect(await restarted.failStepRun(failure)).toBe(false)
    expect((await restarted.validation.read('account-a', stageRunId)).round).toMatchObject({ status: 'paused', tokensUsed: 50 })
    // A new authorized round may be running when an old receipt arrives.
    const resumed = (await restarted.updateStageRun({ accountId: 'account-a', scriptId, stage: 1, status: 'running', generationRoundId: null, timestamp }))!
    const next = await restarted.validation.begin({ ...begin('usage-ledger-second'), stageRunId, expectedStateRevision: resumed.stateRevision! })
    await claim('step-usage-next', next.round!.id)
    const activeStage = await restarted.findStageRun('account-a', scriptId, 1)
    const late = new Date(new Date(timestamp).getTime() + 300_000).toISOString()
    await restarted.validation.recordUsage({ ...usage, timestamp: late, usage: { ...usage.usage, completionTokens: 40 } })
    await traces.record({ ...receipt, finishedAt: new Date(late), usage: { ...receipt.usage, completionTokens: 40 } })
    expect(await restarted.findStageRun('account-a', scriptId, 1)).toEqual(activeStage)
    expect((await restarted.validation.read('account-a', stageRunId)).round).toMatchObject({ id: next.round!.id, status: 'active', tokensUsed: 0, attemptsUsed: 1 })
    const [old] = await client`SELECT record FROM script_generation_rounds WHERE id = ${initial.round!.id}`
    expect(old!.record).toMatchObject({ status: 'paused', tokensUsed: 70, attemptsUsed: 1 })
    const [oldStep] = await client`SELECT status, updated_at FROM script_step_runs WHERE id = ${stepRunId}`
    expect(oldStep!.status).toBe('failed')
    expect(new Date(oldStep!.updated_at).toISOString()).toBe(timestamp)
    expect(await restarted.failStepRun({ ...failure, timestamp: late })).toBe(false)
    expect(await traces.usage('account-a', scriptId)).toMatchObject({ callCount: 1, promptTokens: 30, completionTokens: 40, cachedTokens: 10 })
  }, 30_000)
  test('last-episode confirmation commits only produced documents and replays without adopting legacy empty slots', async () => {
    const accountId = 'account-a', documents = new ScriptDocumentsService(repository), scripts = new ScriptsService(repository, runtime)
    const playbook = resolveScriptPlaybook('zh-Hans'), definition = playbook.stages.at(-1)!
    definition.steps = [{ ...definition.steps.at(-1)!, no: 1 }]
    definition.episodic!.batchSize = 1
    let calls = 0
    const gateway: ScriptModelGateway = {
      async extractStructuredData() { throw new Error('No model extraction expected') },
      async generateCreativeText(input) {
        if (input.trace.callId?.startsWith('reply_')) return { value: '本集正文已完成。', usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0 } }
        await input.beforeCall?.(); calls++
        return { value: `已完成第 ${readScriptUserMessage(input.user).outputs[0].episodeNumber} 集正文。`, usage: { promptTokens: 10, completionTokens: 5, cachedTokens: 0 } }
      },
    }
    const service = new ScriptStagesService(repository, runtime, documents, scripts, new ScriptStepRunner(runtime, documents, gateway),
      { async resolve() { return playbook } }, new DrizzleScriptCheckpointCommitter(db), new DrizzleScriptStageOperations(db))
    const script = await scripts.create(accountId, undefined, { title: '最后一集确认回归', initialInput: '姐妹重逢。', locale: 'zh-Hans' })
    await repository.updateScript({ accountId, scriptId: script.id, totalEpisodes: 2, timestamp })
    await scripts.materializeEpisodes(accountId, script.id)
    for (const episode of await repository.listEpisodes(accountId, script.id)) {
      const outline = await repository.createDocument({ accountId, scriptId: script.id, episodeId: episode.id,
        docType: 'episode_beatsheet', id: `last-outline-${episode.id}`, title: '分集细纲', content: '已采用的细纲。',
        versionId: `last-outline-version-${episode.id}`, timestamp })
      await repository.finalizeDocument({ accountId, documentId: outline.id, timestamp })
    }
    const legacy = await repository.createDocument({ accountId, scriptId: script.id, id: 'last-legacy-plan', docType: 'episode_writing_plan',
      title: '旧空白规划', content: '', versionId: 'last-legacy-plan-v1', timestamp })
    await service.start(accountId, script.id, 4)
    for (let episode = 1; episode <= 2; episode++) {
      const run = (await runtime.findStageRun(accountId, script.id, 4))!
      await service.runStep({ accountId, scriptId: script.id, stage: 4, requestId: `last-generate-${episode}`, expectedStateRevision: run.stateRevision! })
      const state = await service.checks(accountId, script.id, 4)
      const request = { accountId, scriptId: script.id, stage: 4, decision: { decision: 'confirm' as const,
        requestId: `last-confirm-${episode}`, expectedStateRevision: state.stageRun.stateRevision!, expectedPendingStepRunId: state.stageRun.pendingStepRunId! } }
      const confirmed = await service.advance(request)
      expect(confirmed.status).toBe(episode === 2 ? 'stage_done' : 'running')
      if (episode === 2) expect(await service.advance(request)).toEqual(confirmed)
    }
    expect(calls).toBe(2)
    expect((await scripts.get(accountId, script.id)).status).toBe('completed')
    const bodies = await repository.listDocuments({ accountId, scriptId: script.id, docType: 'episode_screenplay' })
    expect(bodies.every(document => document.finalizedVersion === document.version)).toBe(true)
    expect(await repository.findDocument(accountId, legacy.id)).toMatchObject({ content: '', version: legacy.version })
    expect((await repository.findDocument(accountId, legacy.id))?.finalizedVersion).toBeUndefined()
  }, 30000)

  for (const final of [false, true]) test(`arbitrary prose adoption survives database checkpoint transactions: final=${final}`, async () => {
    const documents = new ScriptDocumentsService(repository), scripts = new ScriptsService(repository, runtime)
    const playbook = resolveScriptPlaybook('zh-Hans'), definition = playbook.stages[0]!
    if (final) Object.assign(definition, normalizeScriptStage({ ...definition, steps: [definition.steps[0]!] }))
    let calls = 0
    const gateway: ScriptModelGateway = {
      async extractStructuredData() { throw new Error('No extraction expected') },
      async generateCreativeText(input) {
      if (input.trace.callId?.startsWith('reply_')) return { value: '已按这次要求调整人物选择与情节。', usage: { cachedTokens: 0, completionTokens: 0, promptTokens: 0 } }
        await input.beforeCall?.()
        calls++
        return { value: `#seq 1 [sq_0101]\n---\n首条\n#seq 2 [sq_0101]\n---\n修订${calls}`,
          usage: { promptTokens: 10, completionTokens: 5, cachedTokens: 0 } }
      },
    }
    const service = new ScriptStagesService(repository, runtime, documents, scripts, new ScriptStepRunner(runtime, documents, gateway),
      { async resolve() { return playbook } }, new DrizzleScriptCheckpointCommitter(db), new DrizzleScriptStageOperations(db))
    const script = await scripts.create('account-a', undefined, { initialInput: 'A courier discovers a city of rehearsals.', title: `Ignore ${final}`, locale: 'zh-Hans' })
    await service.start('account-a', script.id, 1)
    for (const document of await repository.listDocuments({ accountId: 'account-a', scriptId: script.id })) {
      await documents.save({ accountId: 'account-a', documentId: document.id, expectedVersion: document.version,
        content: document.content.replace(/(\[sec_[a-z_]+\])/g, '$1\n已有正文')
          .replace('[sec_characters]\n已有正文', '[sec_characters]\n#char 1 [ch_existing]\nname: 已有人物\n---\n已有描述。') })
    }
    await service.runStep({ accountId: 'account-a', scriptId: script.id, stage: 1, requestId: `ignore-generate-${final}` })
    let state = await service.checks('account-a', script.id, 1)
    expect(calls).toBe(1)
    expect(state.stageRun.allowedActions).toContain('confirm')
    expect(state.current!.results.every(result => result.status === 'pass')).toBe(true)
    if (!final) {
      const output = (await runtime.listStepOutputs('account-a', state.stageRun.pendingStepRunId!))[0]!
      const proposal = await documents.getProposal('account-a', output.documentId, output.proposalId!)
      await documents.saveProposalDraft({ accountId: 'account-a', documentId: output.documentId, proposalId: proposal.id,
        expectedUpdatedAt: proposal.updatedAt, content: proposal.proposedContent.replace('修订1', '修订1（人工调整）') })
      expect((await service.checks('account-a', script.id, 1)).stale).toBe(true)
      state = await service.revalidate('account-a', script.id, 1, { requestId: 'check-edited-identity', expectedStateRevision: state.stageRun.stateRevision! })
      expect(state.stageRun.allowedActions).toContain('confirm')
    }
    const confirmed = await service.advance({ accountId: 'account-a', userId: 'user-a', scriptId: script.id, stage: 1, decision: {
      decision: 'confirm', requestId: `ignore-confirm-${final}`, expectedStateRevision: state.stageRun.stateRevision!, expectedPendingStepRunId: state.stageRun.pendingStepRunId! } })
    expect(confirmed.status).toBe(final ? 'stage_done' : 'running')
    // The step's own text carries the draft; only the last step writes the stage result.
    const document = (await repository.listDocuments({ accountId: 'account-a', scriptId: script.id }))
      .find((document) => final ? document.docType === 'synopsis_package' : document.ownerStepId === 'step_1_1')!
    expect(document.content).toContain('修订1')
    if (final) expect(document.finalizedVersion).toBe(document.version)
    expect(calls).toBe(1)
  }, 45_000)
  test('direct apply preserves current edits and rejects a concurrently edited proposal snapshot', async () => {
    await repository.createScript({ accountId: 'account-a', id: 'script-merge-review', title: 'Merge', locale: 'zh-Hans', timestamp })
    const doc = await repository.createDocument({ accountId: 'account-a', id: 'doc-merge-review', scriptId: 'script-merge-review', docType: 'synopsis_package',
      title: 'Review', content: '## Audience [sec_body]\ninitial\n## Notes [sec_notes]\nkeep', timestamp, versionId: 'merge-review-v1' })
    const proposal = await repository.createDocumentProposal({ accountId: 'account-a', documentId: doc.id, id: 'proposal-merge-review',
      baseVersion: 1, proposedContent: doc.content.replace('initial', 'AI change'), timestamp })
    const documents = new ScriptDocumentsService(repository)
    await documents.save({ accountId: 'account-a', documentId: doc.id, expectedVersion: 1, content: doc.content.replace('keep', 'manual note') })
    const apply = repository.applyDocumentProposals.bind(repository)
    const interleaved = new Proxy(repository, { get(target, key, receiver) {
      if (key === 'applyDocumentProposals') return async (input: Parameters<typeof apply>[0]) => {
        await repository.updateDocumentProposalContent({ accountId: 'account-a', documentId: doc.id, proposalId: proposal.id,
          expectedUpdatedAt: proposal.updatedAt, content: proposal.proposedContent.replace('AI change', 'new writer draft'), timestamp: new Date().toISOString() })
        return apply(input)
      }
      const value = Reflect.get(target, key, receiver)
      return typeof value === 'function' ? value.bind(target) : value
    } })
    await expect(new ScriptDocumentsService(interleaved).applyProposal({ accountId: 'account-a', documentId: doc.id,
      proposalId: proposal.id, expectedCurrentVersion: 2, resolvedContent: proposal.proposedContent.replace('keep', 'manual note') })).rejects.toMatchObject({ code: 'SCRIPT_DOCUMENT_PROPOSAL_STATE_CONFLICT' })
    expect((await documents.get('account-a', doc.id)).version).toBe(2)
    const draft = await documents.getProposal('account-a', doc.id, proposal.id)
    expect(draft.proposedContent).toContain('new writer draft')
    const result = await documents.applyProposal({ accountId: 'account-a', documentId: doc.id, proposalId: proposal.id,
      expectedCurrentVersion: 2, resolvedContent: draft.proposedContent.replace('keep', 'manual note') })
    expect(result.outcome).toBe('applied')
    const current = await documents.get('account-a', doc.id)
    expect(current.version).toBe(3); expect(current.content).toContain('new writer draft'); expect(current.content).toContain('manual note')
  })
  test('proposal edits honor the same script lock as checkpoint and review-advice commits', async () => {
    await repository.createScript({ accountId: 'account-a', id: 'script-proposal-lock', title: 'Lock', locale: 'zh-Hans', timestamp })
    const doc = await repository.createDocument({ accountId: 'account-a', id: 'doc-proposal-lock', scriptId: 'script-proposal-lock', docType: 'synopsis_package',
      title: 'Lock', content: '## Audience [sec_body]\ninitial', timestamp, versionId: 'proposal-lock-v1' })
    const proposal = await repository.createDocumentProposal({ accountId: 'account-a', documentId: doc.id, id: 'proposal-lock', baseVersion: 1, proposedContent: doc.content, timestamp })
    await db.transaction(async (tx) => {
      await tx.execute(sql`select id from scripts where id = 'script-proposal-lock' for update`)
      await expect(db.transaction(async (other) => {
        await other.execute(sql`set local lock_timeout = '100ms'`)
        return new DrizzleScreenwritingRepository(other as unknown as MinaDbClient, true).updateDocumentProposalContent({ accountId: 'account-a', documentId: doc.id,
          proposalId: proposal.id, expectedUpdatedAt: proposal.updatedAt, content: 'concurrent edit', timestamp: new Date().toISOString() })
      })).rejects.toThrow()
    })
    expect((await repository.findDocumentProposal('account-a', doc.id, proposal.id))?.proposedContent).toBe(doc.content)
  })
  test('late failure cannot pause a later worker in the same round; current failure is atomic', async () => {
    await runtime.ensureSession({ accountId: 'account-a', id: 'session-fencing', scriptId: 'script-one', stage: 3, timestamp })
    await runtime.createStageRun({ accountId: 'account-a', id: 'stage-fencing', scriptId: 'script-one', sessionId: 'session-fencing', stage: 3, status: 'running', timestamp })
    const state = await runtime.validation.begin({ ...begin('fencing-round'), stageRunId: 'stage-fencing' })
    const claim = (stepRunId: string) => runtime.createOrFindStepRun({ accountId: 'account-a', id: stepRunId, stageRunId: 'stage-fencing', generationRoundId: state.round!.id,
      stage: 3, step: 1, attempt: 0, cursorFrom: 0, cursorTo: 0, moduleFingerprints: {}, moduleKeys: [], modelTier: 'main', stageInstructionHash: 'instruction', timestamp })
    await claim('fencing-old')
    await runtime.updateStepRun({ accountId: 'account-a', stepRunId: 'fencing-old', status: 'succeeded', finishedAt: timestamp })
    await claim('fencing-new')
    const failure = { accountId: 'account-a', stageRunId: 'stage-fencing', roundId: state.round!.id, stepRunId: 'fencing-old',
      timestamp, errorCode: 'TEST_FAILURE', errorMessage: 'test', latencyMs: 1 }
    expect(await runtime.failStepRun(failure)).toBe(false)
    expect((await runtime.validation.read('account-a', 'stage-fencing')).round).toMatchObject({ status: 'active', attemptsUsed: 2 })
    expect((await runtime.findStepRun('account-a', 'script-one', 'fencing-new'))?.status).toBe('running')
    expect(await runtime.failStepRun({ ...failure, stepRunId: 'fencing-new', accountId: 'account-b' })).toBe(false)
    expect(await runtime.failStepRun({ ...failure, stepRunId: 'fencing-new' })).toBe(true)
    const stopped = await runtime.findStageRun('account-a', 'script-one', 3)
    expect(stopped).toMatchObject({ status: 'awaiting_checkpoint', pauseReason: 'runtime_error' })
    expect((await runtime.validation.read('account-a', 'stage-fencing')).round).toMatchObject({ status: 'paused', attemptsUsed: 2 })
    expect((await runtime.findStepRun('account-a', 'script-one', 'fencing-new'))?.status).toBe('failed')
    expect(await runtime.failStepRun({ ...failure, stepRunId: 'fencing-new' })).toBe(false)
    expect((await runtime.findStageRun('account-a', 'script-one', 3))?.stateRevision).toBe(stopped?.stateRevision)
  })
  test('an outdated stage revision cannot advance a checkpoint', async () => {
    const stage = (await runtime.findStageRun('account-a', 'script-one', 1))!
    await runtime.updateStageRun({ accountId: 'account-a', scriptId: 'script-one', stage: 1, status: 'awaiting_checkpoint', pendingStepRunId: 'step-one', timestamp })
    await expect(new DrizzleScriptCheckpointCommitter(db).commit({ accountId: 'account-a', stepRunId: 'step-one', finalizeDocumentIds: [], proposalIds: [], ownedDocumentIds: [], timestamp,
      stageUpdate: { accountId: 'account-a', scriptId: 'script-one', stage: 1, step: 2, timestamp, expectedStateRevision: stage.stateRevision! } })).rejects.toThrow('SCRIPT_STAGE_STATE_CONFLICT')
    expect((await runtime.findStageRun('account-a', 'script-one', 1))?.step).toBe(1)
  })
  test('a live heartbeat prevents reclamation; an expired lease cannot be renewed', async () => {
    await runtime.ensureSession({ accountId: 'account-a', id: 'session-lease', scriptId: 'script-one', stage: 4, timestamp })
    await runtime.createStageRun({ accountId: 'account-a', id: 'stage-lease', scriptId: 'script-one', sessionId: 'session-lease', stage: 4, status: 'running', timestamp })
    const state = await runtime.validation.begin({ ...begin('lease-round'), stageRunId: 'stage-lease' })
    await runtime.createOrFindStepRun({ accountId: 'account-a', id: 'lease-step', stageRunId: 'stage-lease', generationRoundId: state.round!.id,
      stage: 4, step: 1, attempt: 0, cursorFrom: 0, cursorTo: 0, moduleFingerprints: {}, moduleKeys: [], modelTier: 'main', stageInstructionHash: 'instruction', timestamp })
    const at = (seconds: number) => new Date(new Date(timestamp).getTime() + seconds * 1_000).toISOString()
    const heartbeat = { accountId: 'account-a', stageRunId: 'stage-lease', roundId: state.round!.id, stepRunId: 'lease-step', timestamp: at(30) }
    expect(await runtime.heartbeatStepRun(heartbeat)).toBe(true)
    expect(await runtime.heartbeatStepRun({ ...heartbeat, accountId: 'account-b' })).toBe(false)
    expect((await runtime.reconcileInterruptedStepRuns({ staleBefore: at(10), timestamp: at(100) })).some((item) => item.stepRunId === 'lease-step')).toBe(false)
    expect(await runtime.heartbeatStepRun({ ...heartbeat, timestamp: at(121) })).toBe(false)
    expect((await runtime.reconcileInterruptedStepRuns({ staleBefore: at(121), timestamp: at(211) })).some((item) => item.stepRunId === 'lease-step')).toBe(true)
    expect((await runtime.validation.read('account-a', 'stage-lease')).round).toMatchObject({ status: 'paused', attemptsUsed: 1 })
    expect((await runtime.findStageRun('account-a', 'script-one', 4))).toMatchObject({ status: 'awaiting_checkpoint', pauseReason: 'runtime_error' })
    expect(await runtime.heartbeatStepRun({ ...heartbeat, timestamp: at(212) })).toBe(false)
  })
  test('preflight completion is atomic and cannot reset a round that has claimed generation', async () => {
    await runtime.ensureSession({ accountId: 'account-a', id: 'session-preflight', scriptId: 'script-one', stage: 2, timestamp })
    await runtime.createStageRun({ accountId: 'account-a', id: 'stage-preflight', scriptId: 'script-one', sessionId: 'session-preflight', stage: 2, status: 'running', timestamp })
    const first = await runtime.validation.begin({ ...begin('preflight-first'), stageRunId: 'stage-preflight' })
    const stage = (await runtime.findStageRun('account-a', 'script-one', 2))!
    const run = (id: string): ScriptValidationRunRecord => ({ id, accountId: 'account-a', stageRunId: stage.id, stepRunId: null,
      configId: first.config!.id, mode: 'active', inputSnapshot: { documents: [], facts: {}, step: 1, when: 'before_consume', targets: [] },
      inputHash: 'checked-input', results: [], decision: { action: 'ready', reason: 'clean', findingIds: [] }, createdAt: timestamp })
    const writes = await Promise.allSettled(['preflight-check-a', 'preflight-check-b'].map((id) => runtime.validation.record({
      roundId: first.round!.id, generation: null, tokens: 0, preflight: { expectedStateRevision: stage.stateRevision!, resumeIfReady: true }, run: run(id),
    })))
    expect(writes.filter((result) => result.status === 'fulfilled')).toHaveLength(1)
    expect((await runtime.validation.read('account-a', stage.id)).round).toMatchObject({ status: 'completed', attemptsUsed: 0, tokensUsed: 0 })
    const current = (await runtime.findStageRun('account-a', 'script-one', 2))!
    const second = await runtime.validation.begin({ ...begin('preflight-second'), stageRunId: stage.id, expectedStateRevision: current.stateRevision! })
    expect(second.round!.id).not.toBe(first.round!.id)
    const claim = await runtime.createOrFindStepRun({ accountId: 'account-a', id: 'step-after-preflight', stageRunId: stage.id, generationRoundId: second.round!.id,
      stage: 2, step: 1, attempt: 0, cursorFrom: 0, cursorTo: 0, moduleFingerprints: {}, moduleKeys: [], modelTier: 'main', stageInstructionHash: 'instruction', timestamp })
    const claimed = (await runtime.findStageRun('account-a', 'script-one', 2))!
    await expect(runtime.validation.record({ roundId: second.round!.id, generation: null, tokens: 0,
      preflight: { expectedStateRevision: claimed.stateRevision!, resumeIfReady: true }, run: { ...run('illegal-preflight-reset'), stepRunId: claim.stepRun.id },
    })).rejects.toThrow('SCRIPT_STAGE_STATE_CONFLICT')
    expect((await runtime.validation.read('account-a', stage.id)).round).toMatchObject({ status: 'active', attemptsUsed: 1 })
  })
  test('budget exhaustion between attempts becomes an actionable pause without resetting usage', async () => {
    const state = await runtime.validation.read('account-a', 'stage-preflight')
    const expired = new Date(new Date(state.round!.deadline).getTime() + 1).toISOString()
    // A scheduler or competing request cannot pause an active owner.
    expect(await runtime.validation.pauseExhausted('account-a', 'stage-preflight', state.round!.id, expired)).toBe(false)
    await runtime.updateStepRun({ accountId: 'account-a', stepRunId: state.round!.lastStepRunId!, status: 'succeeded', finishedAt: timestamp })
    expect(await runtime.validation.pauseExhausted('account-a', 'stage-preflight', state.round!.id, expired)).toBe(true)
    const paused = await runtime.validation.read('account-a', 'stage-preflight')
    expect(paused.round).toMatchObject({ status: 'paused', attemptsUsed: 1, deadline: state.round!.deadline })
    expect((await runtime.findStageRun('account-a', 'script-one', 2))).toMatchObject({ status: 'awaiting_checkpoint', pauseReason: 'generation_budget_exhausted' })
    expect(await runtime.validation.pauseExhausted('account-a', 'stage-preflight', state.round!.id, expired)).toBe(false)
  })
  test('candidate recovery atomically restores proposals and state from saved bytes with no model call', async () => {
    const scriptId = 'script-candidate-recovery', stageRunId = 'stage-candidate-recovery', stepRunId = 'step-candidate-recovery'
    await repository.createScript({ accountId: 'account-a', id: scriptId, title: 'Candidate', locale: 'zh-Hans', timestamp })
    await repository.createEpisodes({ accountId: 'account-a', episodes: [{ id: 'episode-candidate', scriptId, number: 1, title: 'One' }], timestamp })
    const session = await runtime.ensureSession({ accountId: 'account-a', id: 'session-candidate-recovery', scriptId, stage: 4, timestamp })
    await runtime.createStageRun({ accountId: 'account-a', id: stageRunId, scriptId, stage: 4, sessionId: session.id,
      cursorFrom: 1, cursorTo: 1, status: 'running', timestamp })
    const originals = await Promise.all(['episode_screenplay', 'episode_continuity'].map((docType, index) => repository.createDocument({
      accountId: 'account-a', scriptId, episodeId: 'episode-candidate', docType: docType as 'episode_screenplay' | 'episode_continuity',
      id: `candidate-document-${index}`, title: docType, content: `## Content [sec_content]\nOriginal ${index}`,
      versionId: `candidate-version-${index}`, timestamp })))
    const begun = await runtime.validation.begin({ ...begin('candidate-recovery-round'), stageRunId })
    await runtime.createOrFindStepRun({ accountId: 'account-a', id: stepRunId, stageRunId, generationRoundId: begun.round!.id,
      stage: 4, step: 1, attempt: 0, cursorFrom: 1, cursorTo: 1, moduleFingerprints: {}, moduleKeys: ['M32'], modelTier: 'main', stageInstructionHash: 'instruction', timestamp })
    const savedDocuments = originals.map((document, index) => ({ id: document.id, docType: document.docType,
      revision: 1, episodeNumber: 1, content: `## Content [sec_content]\nGenerated ${index}` }))
    const targets = originals.map((document) => ({ documentId: document.id, docType: document.docType, sectionId: 'sec_content',
      mode: 'transform' as const, episodeId: 'episode-candidate', episodeNumber: 1 }))
    await runtime.validation.record({ roundId: begun.round!.id, tokens: 110, generationAttempt: true,
      generation: { patches: originals.map((document, index) => ({ docType: document.docType, episodeNumber: 1,
        sectionId: 'sec_content', replacement: `Generated ${index}` })), report: { title: 'Saved report', sections: [] } },
      candidate: { validationRunId: 'candidate-validation', checkpoint: 'auto_if_ready', status: 'pending', targets, inputRefs: [], latencyMs: 10 },
      run: { id: 'candidate-validation', accountId: 'account-a', stageRunId, stepRunId, configId: begun.config!.id, mode: 'active',
        inputSnapshot: { documents: savedDocuments, facts: {}, step: 1, when: 'after_write',
          targets: targets.map(({ documentId, docType, sectionId }) => ({ documentId, docType, sectionId })) }, inputHash: 'candidate-input',
        results: [], decision: { action: 'ready', reason: 'clean', findingIds: [] }, createdAt: timestamp } })
    const input = { accountId: 'account-a', scriptId, stage: 4, roundId: begun.round!.id, recover: false, timestamp }
    const materializer = new DrizzleScriptCandidateMaterializer(db)
    await client.unsafe("CREATE FUNCTION reject_candidate_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.type = 'step.proposed' THEN RAISE EXCEPTION 'candidate injection'; END IF; RETURN NEW; END $$")
    await client.unsafe('CREATE TRIGGER reject_candidate_event BEFORE INSERT ON script_run_events FOR EACH ROW EXECUTE FUNCTION reject_candidate_event()')
    try { await expect(materializer.materialize(input)).rejects.toThrow() }
    finally { await client.unsafe('DROP TRIGGER reject_candidate_event ON script_run_events') }
    expect(await runtime.listStepOutputs('account-a', stepRunId)).toHaveLength(0)
    const [partial] = await client`SELECT (SELECT count(*) FROM script_document_proposals WHERE source_step_run_id = ${stepRunId})::int AS proposals,
      (SELECT count(*) FROM script_session_messages WHERE step_run_id = ${stepRunId})::int AS messages,
      (SELECT count(*) FROM script_run_events WHERE script_id = ${scriptId})::int AS events`
    expect(partial).toMatchObject({ proposals: 0, messages: 0, events: 0 })
    expect((await runtime.findStageRun('account-a', scriptId, 4))?.status).toBe('running')
    expect((await runtime.validation.read('account-a', stageRunId)).round?.candidate?.status).toBe('pending')
    await expect(materializer.materialize({ ...input, recover: true })).rejects.toThrow('SCRIPT_STEP_ALREADY_RUNNING')
    await runtime.failStepRun({ accountId: 'account-a', stageRunId, roundId: begun.round!.id, stepRunId, errorCode: 'TEST_INTERRUPTION', errorMessage: 'Test', latencyMs: 10, timestamp })
    await repository.replaceDocument({ accountId: 'account-a', documentId: originals[0]!.id, expectedVersion: 1, content: '## Content [sec_content]\nManual edit',
      actorType: 'human', changeKind: 'manual', versionId: 'candidate-manual-version', timestamp })
    const recovered = await Promise.all([materializer.materialize({ ...input, recover: true }),
      new DrizzleScriptCandidateMaterializer(db).materialize({ ...input, recover: true })])
    expect(recovered[0]).toEqual(recovered[1])
    expect(recovered[0]).toMatchObject({ status: 'awaiting_checkpoint', step: 1, pendingStepRunId: stepRunId })
    const outputs = await runtime.listStepOutputs('account-a', stepRunId)
    expect(outputs).toHaveLength(2)
    for (const [index, document] of originals.entries()) {
      const output = outputs.find((item) => item.documentId === document.id)!
      const proposal = await repository.findDocumentProposal('account-a', document.id, output.proposalId!)
      expect(proposal).toMatchObject({ baseVersion: 1, proposedContent: savedDocuments[index]!.content })
    }
    expect((await repository.findDocument('account-a', originals[0]!.id))).toMatchObject({ version: 2, content: '## Content [sec_content]\nManual edit' })
    expect((await runtime.validation.read('account-a', stageRunId)).round).toMatchObject({ tokensUsed: 110, attemptsUsed: 1, candidate: { status: 'proposed' } })
    // Proposals now hold the generated bodies; the round keeps no second copy.
    expect((await runtime.validation.read('account-a', stageRunId)).round?.lastGeneration?.patches).toEqual([])
    expect((await runtime.findStepRun('account-a', scriptId, stepRunId))?.status).toBe('succeeded')
    const events = await runtime.listEvents('account-a', scriptId, 0)
    expect(events.filter((item) => item.type === 'step.proposed')).toHaveLength(1)
    expect(events.find((item) => item.type === 'step.proposed')?.payload.recovered).toBe(true)
    await expect(materializer.materialize({ ...input, accountId: 'account-b', recover: true })).rejects.toThrow('SCRIPT_GENERATION_ROUND_STALE')
    await runtime.updateStageRun({ accountId: 'account-a', scriptId, stage: 4, generationRoundId: null, status: 'running', timestamp })
    await expect(materializer.materialize({ ...input, recover: true })).rejects.toThrow('SCRIPT_GENERATION_ROUND_STALE')
  }, 30_000)
  test('checkpoint history atomically captures all outputs, no-write steps and cursor baselines', async () => {
    const scriptId = 'script-ledger', stageRunId = 'stage-ledger'
    await repository.createScript({ accountId: 'account-a', id: scriptId, title: 'Checkpoints', locale: 'zh-Hans', timestamp })
    await runtime.ensureSession({ accountId: 'account-a', id: 'session-ledger', scriptId, stage: 4, timestamp })
    await runtime.createStageRun({ accountId: 'account-a', id: stageRunId, scriptId, sessionId: 'session-ledger', stage: 4, cursorFrom: 1, cursorTo: 1, status: 'running', timestamp })
    const synopsis = await repository.createDocument({ accountId: 'account-a', id: 'ledger-synopsis', scriptId, title: 'Synopsis', docType: 'synopsis_package',
      content: '## Audience [sec_body]\nOriginal audience', versionId: 'ledger-synopsis-v1', timestamp })
    const outline = await repository.createDocument({ accountId: 'account-a', id: 'ledger-outline', scriptId, title: 'Outline', docType: 'outline_package',
      content: '## Anchor [sec_anchor]\nOriginal anchor', versionId: 'ledger-outline-v1', timestamp })
    const notifications: string[] = [], events = new InMemoryScriptEventBus()
    events.subscribe(scriptId, (event) => { notifications.push(event.type); if (event.type === 'checkpoint.committed') throw new Error('Disconnected test subscriber') })
    const ownedDocumentIds = [synopsis.id, outline.id], committer = new DrizzleScriptCheckpointCommitter(db, events)
    const baselineInput = { accountId: 'account-a', scriptId, stage: 4, ownedDocumentIds, expectedStateRevision: 1, timestamp }
    const [baseline, duplicate] = await Promise.all([committer.ensureBaseline(baselineInput), committer.ensureBaseline(baselineInput)])
    expect(baseline.id).toBe(duplicate.id)
    expect(baseline.ownedDocumentIds).toEqual([...ownedDocumentIds].sort())
    expect(baseline.resumeState).toEqual({ step: 1, cursorFrom: 1, cursorTo: 1, status: 'running' })
    expect((await runtime.listEvents('account-a', scriptId, 0)).filter((event) => event.type === 'checkpoint.baseline')).toHaveLength(1)
    await expect(committer.list('account-b', scriptId, 4)).rejects.toThrow('SCRIPT_STAGE_RUN_LOST')
    const claim = (id: string, step: number) => runtime.createOrFindStepRun({ accountId: 'account-a', id, stageRunId, stage: 4,
      step, attempt: 0, cursorFrom: 1, cursorTo: 1, moduleFingerprints: {}, moduleKeys: [], modelTier: 'main', stageInstructionHash: 'instruction', timestamp })
    await claim('ledger-step-one', 1)
    const proposals = await Promise.all([synopsis, outline].map((document) => repository.createDocumentProposal({ accountId: 'account-a',
      id: `proposal-${document.id}`, documentId: document.id, baseVersion: document.version, proposedContent: document.content.replace('Original', 'Revised'),
      sourceStepRunId: 'ledger-step-one', timestamp })))
    await runtime.recordStepOutputs({ accountId: 'account-a', stepRunId: 'ledger-step-one', timestamp, outputs: proposals.map((proposal, index) => ({
      id: `output-${index}`, documentId: proposal.documentId, proposalId: proposal.id, mode: 'replace', sectionId: index === 0 ? 'sec_body' : 'sec_anchor' })) })
    await runtime.updateStepRun({ accountId: 'account-a', stepRunId: 'ledger-step-one', status: 'succeeded', finishedAt: timestamp })
    const waiting = (await runtime.updateStageRun({ accountId: 'account-a', scriptId, stage: 4, pendingStepRunId: 'ledger-step-one', status: 'awaiting_checkpoint', timestamp }))!
    const commitInput = { accountId: 'account-a', ownedDocumentIds, stepRunId: 'ledger-step-one', timestamp,
      proposalIds: proposals.map((proposal) => proposal.id), finalizeDocumentIds: [] as string[],
      stageUpdate: { accountId: 'account-a', scriptId, stage: 4, step: 2, status: 'running' as const, pendingStepRunId: null,
        expectedStateRevision: waiting.stateRevision!, timestamp } }
    // This fails after artifacts and multiple documents have been written. Every
    // write, including output statuses and the stage pointer, must roll back.
    await client.unsafe("CREATE FUNCTION reject_ledger_finalize() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.finalized_version IS NOT NULL THEN RAISE EXCEPTION 'ledger finalize injection'; END IF; RETURN NEW; END $$")
    await client.unsafe('CREATE TRIGGER reject_ledger_finalize BEFORE UPDATE ON script_documents FOR EACH ROW EXECUTE FUNCTION reject_ledger_finalize()')
    try {
      await expect(committer.commit({ ...commitInput, finalizeDocumentIds: [outline.id] })).rejects.toMatchObject({ cause: { message: 'ledger finalize injection' } })
    } finally { await client.unsafe('DROP TRIGGER reject_ledger_finalize ON script_documents') }
    expect((await repository.findDocument('account-a', synopsis.id))?.version).toBe(1)
    expect((await repository.findDocument('account-a', outline.id))?.version).toBe(1)
    expect((await committer.list('account-a', scriptId, 4)).items).toHaveLength(1)
    expect((await runtime.listStepOutputs('account-a', 'ledger-step-one')).every((output) => output.status === 'pending')).toBe(true)
    expect((await runtime.findStageRun('account-a', scriptId, 4))?.stateRevision).toBe(waiting.stateRevision)
    expect(notifications).toEqual(['checkpoint.baseline'])
    const competing = await Promise.allSettled([committer.commit(commitInput), committer.commit(commitInput)])
    expect(competing.filter((item) => item.status === 'fulfilled')).toHaveLength(1)
    const history = await new DrizzleScriptCheckpointCommitter(db).list('account-a', scriptId, 4)
    expect(history.items).toHaveLength(2)
    const committed = history.items[0]!
    expect(committed).toMatchObject({ parentId: baseline.id, kind: 'commit', stepRunId: 'ledger-step-one', resumeState: { step: 2, status: 'running' } })
    expect(committed.beforeDocuments.map((document) => document.version)).toEqual([1, 1])
    expect(committed.afterDocuments.map((document) => document.version)).toEqual([2, 2])
    expect((await repository.findDocumentVersion('account-a', synopsis.id, 1))?.content).toBe(synopsis.content)
    expect((await runtime.listEvents('account-a', scriptId, 0)).filter((event) => event.type === 'checkpoint.committed')).toHaveLength(1)
    expect((await runtime.findStageRun('account-a', scriptId, 4))?.checkpointHeadId).toBe(committed.id)
    expect(notifications).toEqual(['checkpoint.baseline', 'checkpoint.committed'])
    // A report-only checkpoint is still a restorable step boundary. Moving the
    // cursor is recorded explicitly; episode numbers never derive from versions.
    await claim('ledger-report-step', 2)
    await runtime.updateStepRun({ accountId: 'account-a', stepRunId: 'ledger-report-step', status: 'succeeded', finishedAt: timestamp })
    const report = (await runtime.updateStageRun({ accountId: 'account-a', scriptId, stage: 4, pendingStepRunId: 'ledger-report-step', status: 'awaiting_checkpoint', timestamp }))!
    await committer.commit({ ...commitInput, stepRunId: 'ledger-report-step', proposalIds: [],
      stageUpdate: { ...commitInput.stageUpdate, step: 1, cursorFrom: 2, cursorTo: 2, expectedStateRevision: report.stateRevision! } })
    const moved = (await runtime.findStageRun('account-a', scriptId, 4))!
    const cursorBaseline = await committer.ensureBaseline({ ...baselineInput, expectedStateRevision: moved.stateRevision! })
    expect(cursorBaseline).toMatchObject({ kind: 'baseline', parentId: moved.checkpointHeadId, cursorFrom: 2, cursorTo: 2,
      resumeState: { step: 1, cursorFrom: 2, cursorTo: 2 } })
    const all = (await committer.list('account-a', scriptId, 4)).items
    expect(all).toHaveLength(4)
    expect(all[1]).toMatchObject({ kind: 'commit', parentId: committed.id, cursorFrom: 1, resumeState: { cursorFrom: 2 } })
    expect(all[1]!.beforeDocuments).toEqual(all[1]!.afterDocuments)
  }, 30_000)
  test('failed revision restoration is fenced by owner and never resets the round budget', async () => {
    const scriptId = 'script-revision-fence', stageRunId = 'stage-revision-fence'
    await repository.createScript({ accountId: 'account-a', id: scriptId, title: 'Revision recovery', locale: 'zh-Hans', timestamp })
    await runtime.ensureSession({ accountId: 'account-a', id: 'session-revision-fence', scriptId, stage: 1, timestamp })
    await runtime.createStageRun({ accountId: 'account-a', id: stageRunId, scriptId, sessionId: 'session-revision-fence', stage: 1, status: 'running', timestamp })
    const claim = (id: string, generationRoundId?: string) => runtime.createOrFindStepRun({ accountId: 'account-a', id, stageRunId, stage: 1, step: 1,
      attempt: 0, cursorFrom: 0, cursorTo: 0, moduleFingerprints: {}, moduleKeys: [], modelTier: 'main', stageInstructionHash: 'instruction', timestamp,
      ...(generationRoundId ? { generationRoundId } : {}) })
    await claim('revision-base')
    await runtime.updateStepRun({ accountId: 'account-a', stepRunId: 'revision-base', status: 'succeeded', finishedAt: timestamp })
    const start = (await runtime.updateStageRun({ accountId: 'account-a', scriptId, stage: 1, pendingStepRunId: 'revision-base', status: 'running', timestamp }))!
    const state = await runtime.validation.begin({ ...begin('revision-round'), stageRunId, expectedStateRevision: start.stateRevision! })
    const owner = { stepRunId: 'revision-owner', roundId: state.round!.id }
    await claim(owner.stepRunId, owner.roundId)
    const restore = { accountId: 'account-a', scriptId, stage: 1, baseStepRunId: 'revision-base', expectedStartRevision: start.stateRevision!, timestamp }
    expect(await runtime.restoreFailedRevision(restore)).toBe(false)
    expect(await runtime.failStepRun({ accountId: 'account-a', stageRunId, ...owner, timestamp, errorCode: 'TEST', errorMessage: 'test', latencyMs: 1 })).toBe(true)
    expect(await runtime.restoreFailedRevision({ ...restore, owner: { ...owner, stepRunId: 'different-owner' } })).toBe(false)
    expect(await runtime.restoreFailedRevision({ ...restore, owner, accountId: 'account-b' })).toBe(false)
    expect(await runtime.restoreFailedRevision({ ...restore, owner })).toBe(true)
    const recovered = (await runtime.findStageRun('account-a', scriptId, 1))!
    expect(recovered).toMatchObject({ status: 'awaiting_checkpoint', pendingStepRunId: 'revision-base' })
    expect((await runtime.validation.read('account-a', stageRunId)).round).toMatchObject({ status: 'paused', attemptsUsed: 1 })
    expect(await runtime.restoreFailedRevision({ ...restore, owner })).toBe(false)
    expect((await runtime.findStageRun('account-a', scriptId, 1))?.stateRevision).toBe(recovered.stateRevision)
    // A credential failure before claim preserves the base without spending an
    // attempt; a request that has already claimed cannot use this branch.
    const retry = (await runtime.updateStageRun({ accountId: 'account-a', scriptId, stage: 1, status: 'running', generationRoundId: null, timestamp }))!
    const preclaim = await runtime.validation.begin({ ...begin('revision-preclaim'), stageRunId, expectedStateRevision: retry.stateRevision! })
    expect(await runtime.restoreFailedRevision({ ...restore, expectedStartRevision: retry.stateRevision! })).toBe(true)
    expect((await runtime.validation.read('account-a', stageRunId)).round).toMatchObject({ id: preclaim.round!.id, status: 'paused', attemptsUsed: 0 })
    await runtime.updateStageRun({ accountId: 'account-a', scriptId, stage: 1, step: 2, status: 'running', generationRoundId: null, pendingStepRunId: null, timestamp })
    expect(await runtime.restoreFailedRevision({ ...restore, owner })).toBe(false)
    expect((await runtime.findStageRun('account-a', scriptId, 1))?.step).toBe(2)
  }, 30_000)

  test('stage controls atomically confirm, revise, restore and reopen with CAS and durable replay', async () => {
    const scriptId = 'script-operations', stageRunId = 'stage-operations', sessionId = 'session-operations'
    const playbook = resolveScriptPlaybook('zh-Hans'), definition = playbook.stages[0]!
    await repository.createScript({ accountId: 'account-a', id: scriptId, title: 'Operations', locale: 'zh-Hans', timestamp })
    await runtime.ensureSession({ accountId: 'account-a', id: sessionId, scriptId, stage: 1, timestamp })
    await runtime.createStageRun({ accountId: 'account-a', id: stageRunId, scriptId, sessionId, stage: 1, status: 'running', playbookSnapshot: playbook, timestamp })
    // Every step owns its own text, as starting the stage creates them.
    for (const slot of scriptStageDocumentSlots(definition)) await repository.createDocument({
      accountId: 'account-a', scriptId, id: `operation-${slot.ownerStepId}`, docType: slot.docType, ownerStage: 1, ownerStepId: slot.ownerStepId!,
      title: slot.title, timestamp, versionId: `operation-${slot.ownerStepId}-v1`, content: `## ${slot.title} [${slot.id}]`,
    })
    let modelCalls = 0
    const runner = { run: async () => { modelCalls++; throw new Error('Control operations must not generate') } } as unknown as ScriptStepRunner
    const service = () => new ScriptStagesService(repository, runtime, new ScriptDocumentsService(repository), new ScriptsService(repository), runner,
      undefined, new DrizzleScriptCheckpointCommitter(db), new DrizzleScriptStageOperations(db))
    const scope = { accountId: 'account-a', userId: 'user-a', scriptId, stage: 1 }
    const waitForReview = async (id: string, step: number) => {
      await runtime.createOrFindStepRun({ accountId: 'account-a', id, stageRunId, stage: 1, step, attempt: 0, cursorFrom: 0, cursorTo: 0,
        moduleFingerprints: {}, moduleKeys: [], modelTier: 'main', stageInstructionHash: 'instruction', timestamp })
      await runtime.updateStepRun({ accountId: 'account-a', stepRunId: id, status: 'succeeded', finishedAt: timestamp })
      return (await runtime.updateStageRun({ accountId: 'account-a', scriptId, stage: 1, step, status: 'awaiting_checkpoint', pendingStepRunId: id, timestamp }))!
    }
    const initial = await waitForReview('operation-step-one', 1)
    const guard = { requestId: 'operation-confirm', expectedStateRevision: initial.stateRevision!, expectedPendingStepRunId: initial.pendingStepRunId! }
    const confirm = { ...scope, decision: { decision: 'confirm' as const, ...guard } }
    const confirmed = await Promise.all([service().advance(confirm), service().advance(confirm)])
    expect(confirmed[0]).toEqual(confirmed[1])
    expect(confirmed[0]).toMatchObject({ status: 'running', step: 2 })
    expect((await new DrizzleScriptCheckpointCommitter(db).list('account-a', scriptId, 1)).items.filter((item) => item.kind === 'commit')).toHaveLength(1)
    await expect(service().advance({ ...confirm, decision: { ...confirm.decision, requestId: 'different-stale-confirm' } })).rejects.toMatchObject({ code: 'SCRIPT_STAGE_STATE_CONFLICT' })
    await expect(service().advance({ ...scope, decision: { ...guard, decision: 'revise', notes: 'Changed intent' } })).rejects.toMatchObject({ code: 'SCRIPT_REQUEST_CONFLICT' })
    const second = await waitForReview('operation-step-two', 2)
    const revise = { ...scope, decision: { decision: 'revise' as const, notes: '保留内容并检查动机', requestId: 'operation-revise', expectedStateRevision: second.stateRevision!, expectedPendingStepRunId: second.pendingStepRunId! } }
    await client.unsafe(`CREATE FUNCTION reject_control_event() RETURNS trigger LANGUAGE plpgsql AS $$ BEGIN IF NEW.type = 'stage.operation_completed' THEN RAISE EXCEPTION 'control injection'; END IF; RETURN NEW; END $$`)
    await client.unsafe('CREATE TRIGGER reject_control_event BEFORE INSERT ON script_run_events FOR EACH ROW EXECUTE FUNCTION reject_control_event()')
    try {
      await expect(service().advance(revise)).rejects.toMatchObject({ cause: { message: 'control injection' } })
      expect((await runtime.findStageRun('account-a', scriptId, 1))?.stateRevision).toBe(second.stateRevision)
      expect((await runtime.listMessages({ accountId: 'account-a', sessionId, limit: 100 })).items).toHaveLength(0)
    } finally { await client.unsafe('DROP TRIGGER reject_control_event ON script_run_events') }
    const revised = await service().advance(revise)
    expect(await service().advance(revise)).toEqual(revised)
    expect((await runtime.listMessages({ accountId: 'account-a', sessionId, limit: 100 })).items).toHaveLength(1)
    // A manual version has no generated-step association; the caller explicitly
    // chooses a rerun step, and the API checks the current document version.
    const documentId = 'operation-step_1_1', original = (await repository.findDocument('account-a', documentId))!
    await repository.replaceDocument({ accountId: 'account-a', documentId, expectedVersion: 1, content: original.content + '\n手工补写',
      actorType: 'human', changeKind: 'manual', timestamp, versionId: 'operation-manual-v2' })
    const waiting = (await runtime.updateStageRun({ accountId: 'account-a', scriptId, stage: 1, status: 'awaiting_checkpoint', pendingStepRunId: 'operation-step-two', timestamp }))!
    const rollback = { ...scope, decision: { decision: 'rollback' as const, documentId, toVersion: 1, toStep: 1, expectedDocumentVersion: 2,
      requestId: 'operation-single-rollback', expectedStateRevision: waiting.stateRevision!, expectedPendingStepRunId: waiting.pendingStepRunId! } }
    await expect(service().advance({ ...rollback, decision: { ...rollback.decision, expectedDocumentVersion: 1 } })).rejects.toMatchObject({ code: 'SCRIPT_DOCUMENT_VERSION_CONFLICT' })
    await expect(service().advance({ ...rollback, decision: { ...rollback.decision, expectedPendingStepRunId: 'another-pending' } })).rejects.toMatchObject({ code: 'SCRIPT_STAGE_STATE_CONFLICT' })
    await client.unsafe('CREATE TRIGGER reject_control_event BEFORE INSERT ON script_run_events FOR EACH ROW EXECUTE FUNCTION reject_control_event()')
    try {
      await expect(service().advance(rollback)).rejects.toMatchObject({ cause: { message: 'control injection' } })
      expect((await repository.findDocument('account-a', documentId))?.version).toBe(2)
      expect((await runtime.findStageRun('account-a', scriptId, 1))?.stateRevision).toBe(waiting.stateRevision)
      expect((await runtime.findStepRun('account-a', scriptId, 'operation-step-one'))?.status).toBe('succeeded')
    } finally { await client.unsafe('DROP TRIGGER reject_control_event ON script_run_events') }
    const restored = await service().advance(rollback)
    expect(await service().advance(rollback)).toEqual(restored)
    expect((await repository.findDocument('account-a', documentId))?.version).toBe(3)
    expect((await repository.findDocument('account-a', documentId))?.content).toBe(original.content)
    expect((await repository.findDocumentVersion('account-a', documentId, 3))?.authoredByUserId).toBe('user-a')
    expect(restored).toMatchObject({ status: 'running', step: 1, attempt: 0 })
    const done = (await runtime.updateStageRun({ accountId: 'account-a', scriptId, stage: 1, status: 'stage_done', timestamp }))!
    const reopen = { ...scope, toStep: 1, requestId: 'operation-reopen', expectedStateRevision: done.stateRevision!, expectedPendingStepRunId: null }
    await expect(service().reopen({ ...reopen, toStep: 12 })).rejects.toMatchObject({ code: 'SCRIPT_STAGE_REOPEN_TARGET_INVALID' })
    const preview = await service().previewReopen(reopen)
    expect((await runtime.findStageRun('account-a', scriptId, 1))?.stateRevision).toBe(done.stateRevision)
    expect(preview.documents.every((item) => item.toVersion === undefined)).toBe(true)
    await client`UPDATE script_documents SET title = 'Manually renamed' WHERE id = ${documentId}`
    await expect(service().reopen({ ...reopen, previewFingerprint: preview.fingerprint })).rejects.toMatchObject({ code: 'SCRIPT_REOPEN_PREVIEW_STALE' })
    expect((await runtime.findStageRun('account-a', scriptId, 1))?.status).toBe('stage_done')
    const refreshed = await service().previewReopen(reopen)
    expect(refreshed.fingerprint).not.toBe(preview.fingerprint)
    const request = { ...reopen, previewFingerprint: refreshed.fingerprint }
    const reopened = await service().reopen(request)
    expect(await service().reopen(request)).toEqual(reopened)
    expect(reopened).toMatchObject({ step: 1, status: 'running' })
    expect(await service().advance(confirm)).toEqual(confirmed[0]!)
    expect((await runtime.listEvents('account-a', scriptId, 0)).filter((item) => item.type === 'stage.operation_completed')).toHaveLength(4)
    await expect(service().reopen({ ...reopen, accountId: 'account-b' })).rejects.toMatchObject({ status: 404 })
    await expect(service().previewReopen({ ...reopen, accountId: 'account-b' })).rejects.toMatchObject({ status: 404 })
    expect(modelCalls).toBe(0)
  }, 90_000)

  test('reopen preview covers the last short batch and only retires its later executions', async () => {
    const scriptId = 'preview-batch-script', stageRunId = 'preview-batch-stage', playbook = resolveScriptPlaybook('zh-Hans')
    await repository.createScript({ accountId: 'account-a', id: scriptId, title: 'Batch preview', locale: 'zh-Hans', timestamp })
    await repository.updateScript({ accountId: 'account-a', scriptId, totalEpisodes: 6, timestamp })
    await repository.createEpisodes({ accountId: 'account-a', timestamp, episodes: Array.from({ length: 6 }, (_, index) => ({ id: `preview-ep-${index + 1}`, number: index + 1, scriptId, title: `Episode ${index + 1}` })) })
    await runtime.ensureSession({ accountId: 'account-a', id: 'preview-batch-session', scriptId, stage: 3, timestamp })
    await runtime.createStageRun({ accountId: 'account-a', id: stageRunId, scriptId, sessionId: 'preview-batch-session', stage: 3, status: 'running', playbookSnapshot: playbook, timestamp })
    for (const cursorFrom of [1, 6]) {
      await runtime.createOrFindStepRun({ accountId: 'account-a', id: `preview-step-${cursorFrom}`, stageRunId, stage: 3, step: 1, attempt: 0, cursorFrom, cursorTo: cursorFrom === 1 ? 5 : 6,
        moduleFingerprints: {}, moduleKeys: [], modelTier: 'main', stageInstructionHash: 'instruction', timestamp })
      await runtime.updateStepRun({ accountId: 'account-a', stepRunId: `preview-step-${cursorFrom}`, status: 'succeeded', finishedAt: timestamp })
    }
    const done = (await runtime.updateStageRun({ accountId: 'account-a', scriptId, stage: 3, status: 'stage_done', cursorFrom: 6, cursorTo: 6, step: 6, timestamp }))!
    const service = new ScriptStagesService(repository, runtime, new ScriptDocumentsService(repository), new ScriptsService(repository),
      { run: async () => { throw new Error('Preview must not generate') } } as unknown as ScriptStepRunner, undefined, undefined, new DrizzleScriptStageOperations(db))
    const request = { accountId: 'account-a', userId: 'user-a', scriptId, stage: 3, episodeNumber: 6, toStep: 1, requestId: 'batch-reopen', expectedStateRevision: done.stateRevision!, expectedPendingStepRunId: null }
    const preview = await service.previewReopen(request)
    expect(preview).toMatchObject({ cursorFrom: 6, cursorTo: 6, steps: [{ id: 'preview-step-6' }] })
    expect((await runtime.findStepRun('account-a', scriptId, 'preview-step-6'))?.status).toBe('succeeded')
    await service.reopen({ ...request, previewFingerprint: preview.fingerprint })
    expect((await runtime.findStepRun('account-a', scriptId, 'preview-step-1'))?.status).toBe('succeeded')
    expect((await runtime.findStepRun('account-a', scriptId, 'preview-step-6'))?.status).toBe('superseded')
    const rebase = (await runtime.updateStageRun({ accountId: 'account-a', scriptId, stage: 3, status: 'needs_rebase', timestamp }))!
    expect(await service.previewReopen({ ...request, requestId: 'batch-rebase-preview', expectedStateRevision: rebase.stateRevision! })).toMatchObject({ cursorFrom: 1, cursorTo: 1 })
  }, 30_000)
  test('free-document checkpoint rollback preserves episode identity, is atomic and respects custom stage order', async () => {
    const scriptId = 'free-rollback-story'
    const stages = blankFreeCreationStages('zh-Hans').slice(-2).map((stage, index) => ({ ...stage, stage: index ? 42 : 57,
      steps: index ? stage.steps : [1, 2, 3].map(no => ({ ...stage.steps[0]!, id: `step_57_${no}`, no })), episodic: { ...stage.episodic!, batchSize: 1 } }))
    const playbook = resolveScriptPlaybook('zh-Hans', { stageOrder: [57, 42], stages })
    const documents = new ScriptDocumentsService(repository), scripts = new ScriptsService(repository, runtime)
    let calls = 0
    const gateway: ScriptModelGateway = {
      async extractStructuredData() { throw new Error('No extraction expected') },
      async generateCreativeText(input) {
      if (input.trace.callId?.startsWith('reply_')) return { value: '已按这次要求调整人物选择与情节。', usage: { cachedTokens: 0, completionTokens: 0, promptTokens: 0 } }
        await input.beforeCall?.()
        return { value: `自由草稿 ${++calls}，没有分集标记。`, usage: { promptTokens: 10, completionTokens: 10, cachedTokens: 0 } }
      },
    }

    const service = new ScriptStagesService(repository, runtime, documents, scripts,
      new ScriptStepRunner(runtime, documents, gateway, undefined, undefined, new DrizzleScriptCandidateMaterializer(db)),
      { async resolve() { return playbook } }, new DrizzleScriptCheckpointCommitter(db), new DrizzleScriptStageOperations(db))
    await repository.createScript({ accountId: 'account-a', id: scriptId, title: 'Rollback自由稿', initialInput: '一集的故事。', locale: 'zh-Hans', timestamp })
    await service.start('account-a', scriptId, 57)
    await service.submitGate({ accountId: 'account-a', scriptId, stage: 57, totalEpisodes: 1 })
    const episode = (await repository.listEpisodes('account-a', scriptId))[0]!
    const outline = (await repository.listDocuments({ accountId: 'account-a', scriptId, docType: 'episode_beatsheet' }))[0]!
    await documents.save({ accountId: 'account-a', documentId: outline.id, expectedVersion: outline.version, content: '最初采用的细纲' })
    await documents.finalize('account-a', outline.id)
    await service.start('account-a', scriptId, 42)
    const ledger = new DrizzleScriptCheckpointLedger(db)
    let checkpointId = ''
    for (const step of [1, 2]) {
      const generated = await service.runStep({ accountId: 'account-a', scriptId, stage: 57, requestId: `rollback-generate-${step}` })
      await service.advance({ accountId: 'account-a', scriptId, stage: 57, decision: { decision: 'confirm', requestId: `rollback-confirm-${step}`,
        expectedStateRevision: generated.stageRun.stateRevision!, expectedPendingStepRunId: generated.stageRun.pendingStepRunId! } })
      if (step === 1) checkpointId = (await ledger.list('account-a', scriptId, 57)).headId!
    }
    // Snapshots keep full entries only for owned documents; the rest of the
    // stage is a version map, and other stages' documents are not copied at all.
    const committed = (await ledger.list('account-a', scriptId, 57)).items[0]!
    const otherStage = (await repository.listDocuments({ accountId: 'account-a', scriptId })).filter(document => document.ownerStage === 42)
    expect(committed.afterDocuments.every(document => committed.ownedDocumentIds.includes(document.id))).toBe(true)
    expect(Object.keys(committed.scopeVersions ?? {}).some(id => committed.ownedDocumentIds.includes(id))).toBe(false)
    expect(otherStage.some(document => committed.afterDocuments.some(item => item.id === document.id) || committed.scopeVersions?.[document.id])).toBe(false)
    // Delivery checks keep only the hash of each body they checked.
    const checks = await client<{ record: { inputSnapshot: { documents: Array<{ content?: string; contentHash?: string }> } } }[]>`SELECT record FROM script_delivery_checks
      WHERE stage_run_id = ${(await runtime.findStageRun('account-a', scriptId, 57))!.id}`
    expect(checks.length).toBeGreaterThan(0)
    expect(checks.every(row => row.record.inputSnapshot.documents.every(document => document.content === undefined && document.contentHash))).toBe(true)
    // Step one's own text is what the first checkpoint recorded; the author then edits it by hand.
    const own = (await repository.listDocuments({ accountId: 'account-a', scriptId, docType: 'step_result' }))
      .find(document => document.ownerStage === 57 && document.ownerStepId === 'step_57_1' && document.episodeId === episode.id)!
    const current = await documents.get('account-a', own.id)
    const manual = await documents.save({ accountId: 'account-a', documentId: own.id, expectedVersion: current.version, content: '人工任意符号 ✨ #ep 99，仍属于第一集' })
    const run = (await runtime.findStageRun('account-a', scriptId, 57))!
    const recovery = new DrizzleScriptCheckpointRecovery(db)
    const scope = { accountId: 'account-a', userId: 'user-a', scriptId, stage: 57, timestamp: new Date().toISOString() }
    const preview = await recovery.preview({ ...scope, request: { requestId: 'rollback-preview-free', checkpointId, expectedStateRevision: run.stateRevision! } })
    // Stage 42 has written nothing from these manuscripts: nothing there will show as stale.
    expect(preview).toMatchObject({ canRestore: true, downstreamStages: [] })
    expect(preview.documents).toContainEqual(expect.objectContaining({ id: own.id, manualChanges: true }))
    const request = { requestId: 'rollback-apply-free', previewToken: preview.previewToken, expectedStateRevision: run.stateRevision!, acknowledgeManualChanges: false }
    await expect(recovery.restore({ ...scope, request })).rejects.toMatchObject({ code: 'SCRIPT_ROLLBACK_MANUAL_ACK_REQUIRED' })
    request.acknowledgeManualChanges = true
    const append = DrizzleScriptCheckpointLedger.prototype.append
    DrizzleScriptCheckpointLedger.prototype.append = async function(input) {
      if (input.kind === 'restore') throw new Error('rollback ledger unavailable')
      return append.call(this, input)
    }
    try { await expect(recovery.restore({ ...scope, request })).rejects.toThrow('rollback ledger unavailable') }
    finally { DrizzleScriptCheckpointLedger.prototype.append = append }
    expect((await documents.get('account-a', own.id)).version).toBe(manual.version)
    expect((await runtime.findStageRun('account-a', scriptId, 42))?.status).toBe('running')
    const restored = await recovery.restore({ ...scope, request })
    expect(restored.documents).toContainEqual(expect.objectContaining({ id: own.id, episodeId: episode.id, content: '自由草稿 1，没有分集标记。', version: manual.version + 1 }))
    expect(restored.stageRun).toMatchObject({ step: 2, cursorFrom: 1, cursorTo: 1, status: 'running' })
    // Later stages keep their own state.
    expect((await runtime.findStageRun('account-a', scriptId, 42))?.status).toBe('running')
    expect(await repository.listEpisodes('account-a', scriptId)).toEqual([episode])
    expect(await recovery.restore({ ...scope, request })).toEqual(restored)
    expect(calls).toBe(2)
  }, 45_000)

  test('completed-stage history restores full manuscripts, keeps later stages and their adoption, and shows what rests on them as stale', async () => {
    const scriptId = 'cross-stage-history'
    const stages = blankFreeCreationStages('zh-Hans').slice(0, 2).map((stage, index) => ({ ...stage, stage: index + 2,
      steps: (index ? [1] : [1, 2]).map(no => ({ ...stage.steps[0]!, id: `step_${index + 2}_${no}`, no, title: `定稿步骤 ${no}` })) }))
    const playbook = resolveScriptPlaybook('zh-Hans', { stageOrder: [2, 3], stages })
    const documents = new ScriptDocumentsService(repository), scripts = new ScriptsService(repository, runtime)
    let calls = 0
    const gateway: ScriptModelGateway = {
      async extractStructuredData() { throw new Error('No extraction expected') },
      async generateCreativeText(input) {
        if (input.trace.callId?.startsWith('reply_')) return { value: '稿件已更新', usage: { cachedTokens: 0, completionTokens: 0, promptTokens: 0 } }
        await input.beforeCall?.()
        return { value: `第 ${++calls} 份完整稿件`, usage: { promptTokens: 10, completionTokens: 10, cachedTokens: 0 } }
      },
    }
    const service = new ScriptStagesService(repository, runtime, documents, scripts,
      new ScriptStepRunner(runtime, documents, gateway, undefined, undefined, new DrizzleScriptCandidateMaterializer(db)),
      { async resolve() { return playbook } }, new DrizzleScriptCheckpointCommitter(db), new DrizzleScriptStageOperations(db))
    await repository.createScript({ accountId: 'account-a', id: scriptId, title: '跨阶段恢复', initialInput: '人物在一次重逢中作出选择。', locale: 'zh-Hans', timestamp })
    const confirm = async (stage: number) => {
      const generated = await service.runStep({ accountId: 'account-a', scriptId, stage, requestId: crypto.randomUUID() })
      return service.advance({ accountId: 'account-a', scriptId, stage, decision: { decision: 'confirm', requestId: crypto.randomUUID(),
        expectedStateRevision: generated.stageRun.stateRevision!, expectedPendingStepRunId: generated.stageRun.pendingStepRunId! } })
    }
    await service.start('account-a', scriptId, 2)
    await confirm(2)
    const latest = (await service.checkpointPage('account-a', scriptId, { limit: 100 }, 2)).items[0]!
    const checkpoint = (await service.checkpointDetail('account-a', scriptId, latest.id)).item
    expect(checkpoint.label).toMatchObject({ step: 1, stepTitle: '定稿步骤 1', finalized: false })
    await confirm(2)
    await service.start('account-a', scriptId, 3)
    await confirm(3)
    const ownDocument = (await repository.listDocuments({ accountId: 'account-a', scriptId, docType: 'synopsis_package' }))[0]!
    // Step one owns its own manuscript; the stage result is written by step two.
    const stepOne = (await repository.listDocuments({ accountId: 'account-a', scriptId, docType: 'step_result' })).find(document => document.ownerStepId === 'step_2_1')!
    const downstreamDocument = (await repository.listDocuments({ accountId: 'account-a', scriptId, docType: 'outline_package' }))[0]!
    expect(downstreamDocument.finalizedVersion).toBe(downstreamDocument.version)
    expect((await service.checkpointPage('account-a', scriptId, { limit: 100 })).items.filter(item => item.kind === 'commit')).toHaveLength(3)
    expect((await documents.proposalHistory('account-a', ownDocument.id, { limit: 30 })).items[0]?.stepScope).toMatchObject({ stage: 2, step: 2, stepTitle: '定稿步骤 2' })
    const run = (await runtime.findStageRun('account-a', scriptId, 2))!
    const recovery = new DrizzleScriptCheckpointRecovery(db)
    const scope = { accountId: 'account-a', userId: 'user-a', scriptId, stage: 2, timestamp: new Date().toISOString() }
    const preview = await recovery.preview({ ...scope, request: { requestId: crypto.randomUUID(), checkpointId: checkpoint.id,
      expectedStateRevision: run.stateRevision!, scope: 'history', mode: 'continue' } })
    expect(preview).toMatchObject({ canRestore: true, downstreamStages: [3], resumeState: { step: 2, status: 'running' } })
    const request = { requestId: crypto.randomUUID(), previewToken: preview.previewToken, expectedStateRevision: run.stateRevision!, acknowledgeManualChanges: true }
    const restored = await recovery.restore({ ...scope, request })
    expect(await recovery.restore({ ...scope, request })).toEqual(restored)
    expect((await documents.get('account-a', stepOne.id)).content).toBe('第 1 份完整稿件')
    expect((await documents.get('account-a', ownDocument.id)).content).toBe('')
    // The later stage keeps its manuscript adopted; its basis still names the version it was written from, so it reads as stale.
    const kept = await documents.get('account-a', downstreamDocument.id)
    expect(kept).toMatchObject({ content: downstreamDocument.content, version: downstreamDocument.version, finalizedVersion: downstreamDocument.version })
    expect(kept.basisRefs?.[ownDocument.id]).toBeLessThan((await documents.get('account-a', ownDocument.id)).version)
    const later = (await runtime.findStageRun('account-a', scriptId, 3))!
    expect(later.status).toBe('stage_done')
    // Stages advance side by side: the author may rework the later stage before or after finishing the earlier one.
    expect((await confirm(2)).status).toBe('stage_done')
    await service.reopen({ accountId: 'account-a', userId: 'user-a', scriptId, stage: 3, toStep: 1, requestId: crypto.randomUUID(),
      expectedStateRevision: later.stateRevision!, expectedPendingStepRunId: null })
    expect((await confirm(3)).status).toBe('stage_done')
    const after = (await runtime.findStageRun('account-a', scriptId, 2))!
    const redo = await recovery.preview({ ...scope, request: { requestId: crypto.randomUUID(), checkpointId: checkpoint.id,
      expectedStateRevision: after.stateRevision!, scope: 'history', mode: 'redo_step' } })
    // Redoing step one empties its own text and the stage result written after it.
    expect(redo).toMatchObject({ canRestore: true, resumeState: { step: 1 } })
    expect(redo.documents.map(document => [document.docType, document.after])).toEqual(expect.arrayContaining([['synopsis_package', ''], ['step_result', '']]))
    const reopenCurrent = { accountId: 'account-a', userId: 'user-a', scriptId, stage: 2, toStep: 1, requestId: crypto.randomUUID(),
      expectedStateRevision: after.stateRevision!, expectedPendingStepRunId: null }
    const impact = await service.previewReopen(reopenCurrent)
    expect(impact.downstreamStages).toEqual([3])
    await service.reopen({ ...reopenCurrent, previewFingerprint: impact.fingerprint })
    expect((await runtime.findStageRun('account-a', scriptId, 3))?.status).toBe('stage_done')
    const rewritten = await documents.get('account-a', downstreamDocument.id)
    expect(rewritten.finalizedVersion).toBe(rewritten.version)
    expect((await documents.get('account-a', ownDocument.id)).content).toBe('第 4 份完整稿件')
    await db.execute(sql`UPDATE script_documents SET deleted_at = now() WHERE id = ${stepOne.id}`)
    expect((await documents.version('account-a', stepOne.id, checkpoint.afterDocuments.find(item => item.id === stepOne.id)!.version)).content).toBe('第 1 份完整稿件')
    await expect(documents.version('account-b', stepOne.id, 1)).rejects.toMatchObject({ status: 404 })
  }, 60_000)
  test('a selected context reaches the model with the chosen step versions and excludes unselected and automatic inputs', async () => {
    const scriptId = 'isolated-context-story'
    const stages = blankFreeCreationStages('zh-Hans')
    stages[0]!.steps = [1, 2, 3, 4].map(no => ({ ...stages[0]!.steps[0]!, id: `step_1_${no}`, no }))
    stages[0]!.steps[3]!.context = { includeInitialInput: false, sources: [1, 2].map(step => ({ kind: 'step_final', stage: 1, step })) }
    const playbook = resolveScriptPlaybook('zh-Hans', { stages })
    const documents = new ScriptDocumentsService(repository), scripts = new ScriptsService(repository, runtime)
    const prompts: string[] = [], outputs = ['FIRST CONFIRMED', 'SECOND CONFIRMED', 'EXCLUDED THIRD CONTENT', 'FOURTH OUTPUT']
    const gateway: ScriptModelGateway = {
      async extractStructuredData() { throw new Error('No extraction expected') },
      async generateCreativeText(input) {
        if (input.trace.callId?.startsWith('reply_')) return { value: '已完成', usage: { cachedTokens: 0, completionTokens: 0, promptTokens: 0 } }
        await input.beforeCall?.(); prompts.push(input.user)
        return { value: outputs[prompts.length - 1]!, usage: { promptTokens: 10, completionTokens: 10, cachedTokens: 0 } }
      },
    }
    const service = new ScriptStagesService(repository, runtime, documents, scripts,
      new ScriptStepRunner(runtime, documents, gateway, undefined, undefined, new DrizzleScriptCandidateMaterializer(db)),
      { async resolve() { return playbook } }, new DrizzleScriptCheckpointCommitter(db), new DrizzleScriptStageOperations(db))
    await repository.createScript({ accountId: 'account-a', id: scriptId, title: '显式上下文', initialInput: 'EXCLUDED INITIAL INPUT', locale: 'zh-Hans', timestamp })
    await service.start('account-a', scriptId, 1)
    for (const step of [1, 2, 3, 4]) {
      const generated = await service.runStep({ accountId: 'account-a', scriptId, stage: 1, requestId: `context-step-${step}` })
      if (step === 4) expect((await runtime.validation.read('account-a', generated.stageRun.id)).round?.candidate?.inputRefs.map(ref => ref.revision)).toEqual([2, 2, 1])
      await service.advance({ accountId: 'account-a', scriptId, stage: 1, decision: { decision: 'confirm', requestId: `context-confirm-${step}`,
        expectedStateRevision: generated.stageRun.stateRevision!, expectedPendingStepRunId: generated.stageRun.pendingStepRunId! } })
    }
    const prompt = readScriptUserMessage(prompts[3]!)
    expect(prompt.readSections.map((item: { content: string }) => item.content)).toEqual(['FIRST CONFIRMED', 'SECOND CONFIRMED'])
    expect(prompt.currentSections[0].content).toBe('')
    expect(prompts[3]).not.toContain('EXCLUDED')
    const event = (await runtime.listEvents('account-a', scriptId, 0)).find(event => event.type === 'step.started' && event.payload.step === 4)!
    expect(event.payload.contextSources).toEqual(expect.arrayContaining([expect.objectContaining({ stage: 1, step: 2, version: 2, purpose: 'reference' })]))
  }, 60_000)
})
