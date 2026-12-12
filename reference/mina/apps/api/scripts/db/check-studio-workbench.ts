import { StudioWorkbenchService } from '../../src/modules/series/studio-workbench.service'
import { StyleProfileService } from '../../src/modules/agent/services/style-profile.service'
import { upgradeScriptDraftHistory } from '../../src/db/upgrade-script-draft-history'
import { DrizzleScreenwritingRepository } from '../../src/modules/screenwriting/screenwriting.drizzle-repository'
import { ScriptDocumentsService } from '../../src/modules/screenwriting/services/script-documents.service'
/** Creates and drops its own database; never changes tables in MINA_DATABASE_URL. */
import assert from 'node:assert/strict'
import postgres from 'postgres'
import { drizzle } from 'drizzle-orm/postgres-js'
import { eq } from 'drizzle-orm'
import { apiEnv } from '../../src/config/env'
import { normalizePostgresUrl } from '../../src/db/database-url'
import { upgradeStudioWorkbench } from '../../src/db/upgrade-studio-workbench'
import { accounts, users, projects, chatThreads, chatMessages, chatAssistantRuns } from '../../src/db/schema'
import { DrizzleSeriesRepository } from '../../src/modules/series/series.drizzle-repository'
import { DrizzleStyleProfilesRepository } from '../../src/modules/agent/repositories/drizzle-style-profiles.repository'
import { DrizzleChatRepository } from '../../src/modules/chat/chat.drizzle-repository'
import { DrizzleProjectRepository } from '../../src/modules/projects/projects.drizzle-repository'
import { DrizzleProductionLifecycleRepository } from '../../src/modules/projects/production-lifecycle.drizzle-repository'
import { DrizzleWorkflowDefinitionRepository } from '../../src/modules/workflows/repositories/drizzle-workflow-definition.repository'
import { ScriptBatchesService } from '../../src/modules/series/script-batches.service'
import { StoryDocumentsService } from '../../src/modules/series/story-documents.service'
import { EpisodesService } from '../../src/modules/series/episodes.service'
import { splitByEpisodeMarkers } from '../../src/modules/agent/chains/writing/episode-breakdown/episode-markers'
import { SupersededAssistantRunError } from '../../src/modules/chat/superseded-assistant-run'

const base = normalizePostgresUrl(apiEnv.databaseUrl)
const admin = postgres(base, { max: 1, prepare: false, onnotice: () => {} })
const name = `mina_studio_check_${crypto.randomUUID().replaceAll('-', '')}`
const target = new URL(base); target.pathname = `/${name}`
let client: ReturnType<typeof postgres> | undefined
let created = false
try {
  await admin.unsafe(`CREATE DATABASE "${name}"`); created = true
  const child = Bun.spawn(['bunx', 'drizzle-kit', 'push', '--config', 'drizzle.config.ts', '--force'], {
    cwd: new URL('../../', import.meta.url).pathname,
    env: { ...process.env, MINA_DATABASE_URL: target.toString(), NODE_ENV: 'test' }, stdout: 'pipe', stderr: 'pipe',
  })
  const [out, err, code] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  if (code !== 0) throw new Error(`Disposable schema setup failed: ${out.replaceAll(target.toString(), '[database]').slice(-1000)} ${err.replaceAll(target.toString(), '[database]').slice(-1000)}`)
  client = postgres(target.toString(), { max: 6, prepare: false, onnotice: () => {} })
  await client`SET statement_timeout = '15s'`
  const db = drizzle({ client }), series = new DrizzleSeriesRepository(db)
  // Emulate the old additive schema, then run the upgrade twice.
  await client`DROP TABLE style_profile_revisions`
  await client`ALTER TABLE style_profiles DROP COLUMN version`
  await client`DROP TABLE studio_operations`
  await client`ALTER TABLE script_batches DROP COLUMN analysis_version`
  await client`ALTER TABLE chat_assistant_runs DROP COLUMN deadline_at`
  await upgradeStudioWorkbench(client); await upgradeStudioWorkbench(client)
  await client`ALTER TABLE script_document_proposals DROP COLUMN revisions`
  await upgradeScriptDraftHistory(client); await upgradeScriptDraftHistory(client)
  await db.insert(users).values({ id: 'u' })
  await db.insert(accounts).values({ id: 'a', ownerUserId: 'u', name: 'Check', storageRootPrefix: 'check' })
  await db.insert(projects).values({ id: 'p', accountId: 'a', name: 'Check' })
  await db.insert(chatThreads).values({ id: 't', accountId: 'a', projectId: 'p' })
  await db.insert(chatMessages).values([{ id: 'um', accountId: 'a', threadId: 't', role: 'user', orderIndex: 0 }, { id: 'am', accountId: 'a', threadId: 't', role: 'assistant', orderIndex: 1 }])
  await db.insert(chatAssistantRuns).values({ id: 'run', accountId: 'a', userId: 'u', threadId: 't', userMessageId: 'um', assistantMessageId: 'am', status: 'running', attemptCount: 2, deadlineAt: new Date(Date.now() + 60_000) })
  const scope = { accountId: 'a', projectId: 'p' }
  await assert.rejects(series.withStudioWrite({ ...scope, ownership: { runId: 'run', attempt: 1 } }, async () => {}), SupersededAssistantRunError)
  await series.withStudioWrite({ ...scope, ownership: { runId: 'run', attempt: 2 } }, async () => {})
  let held!: () => void, release!: () => void
  const entered = new Promise<void>(resolve => { held = resolve })
  const unblock = new Promise<void>(resolve => { release = resolve })
  const writer = series.withStudioWrite({ ...scope, ownership: { runId: 'run', attempt: 2 } }, async () => { held(); await unblock })
  await entered
  let cancelled = false, secondEntered = false
  const cancelling = db.update(chatAssistantRuns).set({ status: 'cancelled' }).where(eq(chatAssistantRuns.id, 'run')).then(() => { cancelled = true })
  const second = series.withStudioWrite(scope, async () => { secondEntered = true })
  await new Promise(resolve => setTimeout(resolve, 60))
  assert.equal(cancelled, false); assert.equal(secondEntered, false)
  release(); await Promise.all([writer, cancelling, second])
  await assert.rejects(series.withStudioWrite({ ...scope, ownership: { runId: 'run', attempt: 2 } }, async () => {}), SupersededAssistantRunError)
  await db.update(chatAssistantRuns).set({ status: 'running', deadlineAt: new Date(Date.now() + 100) }).where(eq(chatAssistantRuns.id, 'run'))
  await assert.rejects(series.withStudioWrite({ ...scope, ownership: { runId: 'run', attempt: 2 } }, async locked => {
    await locked.createDocument({ accountId: 'a', id: 'late_document', docType: 'master_script', format: 'screenplay', scope: { type: 'project', id: 'p' }, content: 'Expired write', title: 'Check', timestamp: new Date().toISOString() })
    await new Promise(resolve => setTimeout(resolve, 150))
  }), SupersededAssistantRunError)
  assert.equal(await series.findDocument('a', { type: 'project', id: 'p' }, 'master_script'), undefined)
  await db.update(chatAssistantRuns).set({ status: 'cancelled' }).where(eq(chatAssistantRuns.id, 'run'))
  const timestamp = new Date().toISOString()
  const record = { id: 'op', accountId: 'a', userId: 'u', projectId: 'p', threadId: 't', locale: 'zh-Hans' as const,
    kind: 'import' as const, state: 'queued' as const, revision: 1, items: [{ index: 0, label: 'Batch', state: 'queued' as const, attempt: 0 }],
    input: { kind: 'import' as const, clientOperationId: 'check', threadId: 't', segments: ['第1集\n甲：你好'], labels: ['Batch'], plan: { episodeSeconds: 120 } }, createdAt: timestamp, updatedAt: timestamp }
  await series.saveStudioOperation(record)
  const claims = await Promise.all([series.saveStudioOperation({ ...record, revision: 2 }, 1), series.saveStudioOperation({ ...record, revision: 2 }, 1)])
  assert.equal(claims.filter(Boolean).length, 1)
  await assert.rejects(series.withStudioWrite(scope, async locked => { await locked.saveStudioOperation({ ...record, id: 'rollback' }); throw new Error('Rollback') }))
  assert.equal(await series.findStudioOperation('a', 'rollback'), undefined)
  await series.saveStudioOperation({ ...record, state: 'cancelled', revision: 3, cancellationPending: true }, 2)
  assert.equal((await series.listRunnableStudioOperations(timestamp)).some(op => op.id === 'op'), true)
  const profiles = new DrizzleStyleProfilesRepository(db)
  await assert.rejects(profiles.upsertByScope({ accountId: 'a', id: 's', scope: { type: 'project', id: 'p' }, image: { prompt: 'Light' }, video: { prompt: 'Camera' }, summary: 'Check', referenceNotes: [], timestamp,
    ownership: { runId: 'run', attempt: 2 } }), SupersededAssistantRunError)
  assert.equal(await profiles.findByScope({ accountId: 'a', scope: { type: 'project', id: 'p' } }), undefined)
  const projectRepo = new DrizzleProjectRepository(db), workflowRepo = new DrizzleWorkflowDefinitionRepository(db)
  const batches = new ScriptBatchesService(series, projectRepo)
  const documents = new StoryDocumentsService(series, projectRepo, workflowRepo, batches)
  const episodes = new EpisodesService(series, projectRepo, documents, {
    createEpisodeCanvas: async (accountId, projectId, name, key) => {
      const id = `workflow_episode_${new Bun.CryptoHasher('sha256').update(key ?? crypto.randomUUID()).digest('hex')}`
      if (!await workflowRepo.findById(id)) await workflowRepo.create({ id, accountId, name, timestamp, version: 1 })
      if (!key && !await projectRepo.findWorkflowMembership(accountId, id)) await projectRepo.addWorkflow({ accountId, projectId, workflowId: id, timestamp })
      return { workflowId: id }
    }, renameEpisodeCanvas: async () => {},
  }, new DrizzleProductionLifecycleRepository(db))
  const normalized = []
  for (const count of [2, 3, 2]) {
    const batch = await batches.create('a', 'u', 'p', { content: '第1集\n原稿' })
    const content = Array.from({ length: count }, (_, i) => `第${batch.startEpisodeNumber + i}集\n甲：你好。`).join('\n')
    const summary = { storySummary: '开门相逢', continuityNotes: [], episodes: Array.from({ length: count }, (_, i) => ({ episodeNumber: batch.startEpisodeNumber + i, title: '相逢', synopsis: '开门' })) }
    await documents.saveFromRun({ accountId: 'a', scope: { id: 'p', type: 'project' }, target: { docType: 'script_batch', batchId: batch.id }, source: { chainKey: 'writing.screenplay' }, content, batchMetadata: { summary, outline: [] } })
    normalized.push(await batches.get('a', batch.id))
  }
  assert.deepEqual(normalized.map(batch => [batch.startEpisodeNumber, batch.endEpisodeNumber]), [[1, 2], [3, 5], [6, 7]])
  const apply = (index: number) => episodes.applyBreakdown({ accountId: 'a', projectId: 'p', scriptBatchId: normalized[index]!.id, expectedDocumentVersion: normalized[index]!.document.version, episodes: splitByEpisodeMarkers(normalized[index]!.document.content) })
  await apply(1); await Promise.all([apply(0), apply(2)]); await apply(1)
  const actual = await series.listEpisodesWithFacts('a', 'p')
  assert.equal(actual.length, 7); assert.equal(actual.every(episode => episode.hasScript), true)
  assert.equal(new Set(actual.map(episode => episode.workflowId)).size, 7)
  const gate = { ...record, revision: 4, state: 'queued' as const, leaseUntil: new Date(Date.now() + 30_000).toISOString() }
  await series.saveStudioOperation(gate, 3)
  const chat = new DrizzleChatRepository(db)
  const queued = await chat.createMessageWithAssistantRun({ accountId: 'a', userId: 'u', threadId: 't', userMessageId: 'queued_user', assistantMessageId: 'queued_assistant', assistantRunId: 'queued_run', maxAttempts: 3, timestamp,
    parts: [{ type: 'text', text: 'Check' }], studioOperation: { id: 'op', revision: 4, itemIndex: 0, batchId: normalized[0]!.id } })
  assert.equal((await series.findStudioOperation('a', 'op'))?.items[0]?.runId, queued.assistantRun.id)
  await series.saveStudioOperation({ ...gate, revision: 5, state: 'cancelled', cancellationPending: true }, 4)
  await assert.rejects(chat.createMessageWithAssistantRun({ accountId: 'a', userId: 'u', threadId: 't', userMessageId: 'late_user', assistantMessageId: 'late_assistant', assistantRunId: 'late_run', maxAttempts: 3, timestamp,
    parts: [{ type: 'text', text: 'Check' }], studioOperation: { id: 'op', revision: 4, itemIndex: 0, batchId: normalized[0]!.id } }))
  assert.equal(await chat.findAssistantRun({ accountId: 'a', runId: 'late_run' }), undefined)
  const paused = { ...record, id: 'paused_pipeline', revision: 1, state: 'paused' as const,
    items: [{ ...gate.items[0]!, batchId: normalized[0]!.id, phase: 'breakdown' as const }] }
  await series.saveStudioOperation(paused)
  assert.equal((await series.listRunnableStudioOperations(new Date().toISOString())).some(op => op.id === paused.id), true)
  await series.saveStudioOperation({ ...paused, revision: 2, leaseUntil: new Date(Date.now() + 30_000).toISOString() }, 1)
  const finishing = await chat.createMessageWithAssistantRun({ accountId: 'a', userId: 'u', threadId: 't', userMessageId: 'phase_user', assistantMessageId: 'phase_assistant', assistantRunId: 'phase_run', maxAttempts: 3, timestamp,
    parts: [{ type: 'text', text: 'Finish current batch' }], studioOperation: { id: paused.id, revision: 2, itemIndex: 0, batchId: normalized[0]!.id, phase: 'breakdown' } })
  assert.equal((await series.findStudioOperation('a', paused.id))?.state, 'paused')
  assert.equal((await series.findStudioOperation('a', paused.id))?.items[0]?.runId, finishing.assistantRun.id)
  const writing = new DrizzleScreenwritingRepository(db), drafts = new ScriptDocumentsService(writing)
  await writing.createScript({ accountId: 'a', id: 'draft_script', locale: 'zh-Hans', title: 'Check', timestamp })
  const draft = await writing.createDocument({ accountId: 'a', id: 'draft_doc', scriptId: 'draft_script', docType: 'synopsis_package', content: 'Before', title: 'Check', timestamp, versionId: 'draft_v1' })
  const proposal = await writing.createDocumentProposal({ accountId: 'a', documentId: draft.id, id: 'draft_proposal', baseVersion: 1, proposedContent: 'First AI result', timestamp,
    revisions: [{ id: 'draft_r1', before: 'Before', after: 'First AI result', authoredAt: timestamp, changeKind: 'ai' }] })
  const edited = await drafts.saveProposalDraft({ accountId: 'a', documentId: draft.id, proposalId: proposal.id, content: 'Selected passage changed', expectedUpdatedAt: proposal.updatedAt, changeKind: 'selection' })
  assert.deepEqual(edited.revisions?.map(revision => [revision.before, revision.after]), [['Before', 'First AI result'], ['First AI result', 'Selected passage changed']])
  await assert.rejects(drafts.saveProposalDraft({ accountId: 'a', documentId: draft.id, proposalId: proposal.id, content: 'Stale writer', expectedUpdatedAt: proposal.updatedAt }))
  assert.equal((await drafts.proposalHistory('a', draft.id, { limit: 20 })).items[0]?.revisions.length, 2)
  assert.equal((await drafts.history('a', draft.id, { limit: 20 })).items.length, 1)
  assert.equal((await drafts.getProposal('a', draft.id, proposal.id)).revisions?.[0]?.after, 'First AI result')
  const styleInput = { accountId: 'a', id: 's', scope: { type: 'project' as const, id: 'p' }, image: { prompt: 'Light' }, video: { prompt: 'Camera' }, summary: 'Check', referenceNotes: [], timestamp }
  const style1 = await profiles.upsertByScope({ ...styleInput, expectedVersion: 0 })
  const racing = await Promise.allSettled([
    profiles.upsertByScope({ ...styleInput, expectedVersion: style1.version, summary: 'Warm' }),
    profiles.upsertByScope({ ...styleInput, expectedVersion: style1.version, summary: 'Cool' }),
  ])
  assert.equal(racing.filter(result => result.status === 'fulfilled').length, 1)
  const styleHistory = await profiles.history(styleInput)
  assert.equal(styleHistory.length, 2)
  assert.equal(styleHistory[0]!.before?.summary, 'Check')
  assert.deepEqual(styleHistory[0]!.changed, ['summary'])
  const pendingBatch = await batches.create('a', 'u', 'p', { content: '第1集\n甲：待确认的原稿。' })
  const draftSummary = { reviewRequired: true, splittingRules: '', changeSummary: '沿用现有边界。', storySummary: '原稿', continuityNotes: [], episodes: [{ episodeNumber: 8, title: '待确认', synopsis: '原稿' }] }
  const saveSplit = (messageId: string) => documents.saveFromRun({ accountId: 'a', scope: { id: 'p', type: 'project' }, target: { docType: 'script_batch', batchId: pendingBatch.id }, source: { chainKey: 'writing.episode_plan', messageId }, content: '第8集\n甲：待确认的原稿。', batchMetadata: { summary: draftSummary, outline: [{ level: 'episode', title: '待确认', anchor: '第8集' }] } })
  const split1 = await saveSplit('split1'), split2 = await saveSplit('split2')
  assert.equal(split2.document.version, split1.document.version + 1)
  assert.equal((await series.listEpisodesWithFacts('a', 'p')).length, 7)
  const workbench = new StudioWorkbenchService(series, batches, chat, new StyleProfileService(profiles, projectRepo, workflowRepo), episodes)
  const preview = await workbench.previewConfirmation('a', 'p', pendingBatch.id)
  assert.equal(preview.canApply, true)
  await Promise.all([1, 2].map(() => workbench.confirmSplit('a', 'u', 'p', pendingBatch.id, { expectedVersion: preview.version, fingerprint: preview.fingerprint })))
  assert.equal((await series.listEpisodesWithFacts('a', 'p')).length, 8)
  assert.equal((await batches.get('a', pendingBatch.id)).status, 'locked')
  console.log('PASS: additive upgrade twice, project serialization, run fencing/cancellation order and expiry before commit, operation CAS/rollback/cancellation recovery, late style write rejection, real out-of-order episode transactions/duplicate retry, atomic queue-to-run association, paused combined pipeline, immutable draft revisions and stale-write rejection, style history/CAS, draft-only saves and idempotent transactional confirmation.')
} finally {
  await client?.end({ timeout: 1 })
  if (created) await admin.unsafe(`DROP DATABASE "${name}" WITH (FORCE)`)
  await admin.end({ timeout: 1 })
}
