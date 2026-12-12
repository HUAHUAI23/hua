import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import type { MinaDbClient } from '../../db/client'
import { normalizePostgresUrl } from '../../db/database-url'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { shortDramaSkeleton as blankFreeCreationStages } from './method-pack/free-creation'
import { resolveScriptPlaybook } from './capability/playbook-resolution'
import type { ScriptModelGateway } from './capability/model-gateway'
import { DrizzleScriptCandidateMaterializer } from './candidate-materializer.drizzle-repository'
import { DrizzleScriptCheckpointCommitter } from './checkpoint-committer'
import { ScriptStepRunner } from './engine/step-runner'
import { DrizzleScreenwritingRuntimeRepository } from './runtime.drizzle-repository'
import { DrizzleScreenwritingRepository } from './screenwriting.drizzle-repository'
import { ScriptDocumentsService } from './services/script-documents.service'
import { SCRIPT_SYNC_UNCHANGED, ScriptRevisionsService } from './services/script-revisions.service'
import { ScriptEpisodeStructureService } from './services/script-episode-structure.service'
import { ScriptStagesService } from './services/script-stages.service'
import { ScriptsService } from './services/scripts.service'
import { DrizzleScriptStageOperations } from './stage-operations.drizzle-repository'
import { slimScriptStorage, upgradeScriptRevisionSync } from '../../db/upgrade-script-revision-sync'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL
const schemaName = `script_revision_test_${crypto.randomUUID().replaceAll('-', '')}`
describe.skipIf(!databaseUrl)('amend and sync of adopted manuscripts, isolated PostgreSQL', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient, scopedUrl = ''
  let runtime: DrizzleScreenwritingRuntimeRepository, repository: DrizzleScreenwritingRepository
  const timestamp = new Date().toISOString()
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!)); scoped.searchParams.set('search_path', schemaName)
    scopedUrl = scoped.toString()
    client = postgres(scopedUrl, { max: 4, prepare: false, onnotice: () => {} })
    await createSchemaTables(client, ['accounts', 'script_playbooks', 'script_playbook_stages', 'script_playbook_modules', 'script_configuration_requests', 'scripts',
      'script_sessions', 'script_stage_runs', 'script_playbook_snapshots', 'script_cast_sync_jobs', 'script_step_runs', 'script_documents', 'script_document_versions',
      'script_document_proposals', 'script_document_proposal_revisions', 'script_step_run_outputs', 'script_episodes', 'script_session_messages', 'script_run_events',
      'script_event_streams', 'script_llm_calls', 'script_llm_call_payloads', 'script_llm_call_results', 'script_generation_configs', 'script_generation_rounds',
      'script_generation_targets', 'script_generation_target_chunks', 'script_delivery_checks', 'script_checkpoints', 'script_rollback_previews', 'script_cast_entries', 'script_episode_changes'])
    await client.unsafe("INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES ('account-a', 'user-a', 'Test', 'test-root')")
    db = drizzle({ client }) as MinaDbClient
    runtime = new DrizzleScreenwritingRuntimeRepository(db)
    repository = new DrizzleScreenwritingRepository(db)
  })
  afterAll(async () => {
    if (client) await client.end()
    if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end() }
  })

  test('adopting an upstream edit keeps downstream progress, marks it stale, and sync lands the change in place', async () => {
    const accountId = 'account-a', scriptId = 'revision-story'
    const stages = blankFreeCreationStages('zh-Hans').slice(0, 2).map((stage, index) => ({ ...stage, stage: index + 2,
      steps: [{ ...stage.steps[0]!, no: 1, title: `定稿 ${index + 2}` }] }))
    const playbook = resolveScriptPlaybook('zh-Hans', { stageOrder: [2, 3], stages })
    const documents = new ScriptDocumentsService(repository), scripts = new ScriptsService(repository, runtime)
    const revisionRequests: string[] = []
    let calls = 0, untouched = false
    const gateway: ScriptModelGateway = {
      async extractStructuredData() { throw new Error('No extraction expected') },
      async generateCreativeText(input) {
        if (input.trace.callId?.startsWith('reply_')) return { value: '稿件已更新', usage: { cachedTokens: 0, completionTokens: 0, promptTokens: 0 } }
        if (input.trace.purpose === 'revision') {
          revisionRequests.push(input.user)
          if (untouched) return { value: SCRIPT_SYNC_UNCHANGED, usage: { cachedTokens: 0, completionTokens: 1, promptTokens: 5 } }
          return { value: '同步后的大纲：男二是卧底。', usage: { cachedTokens: 0, completionTokens: 5, promptTokens: 5 } }
        }
        await input.beforeCall?.()
        return { value: `第 ${++calls} 份稿件`, usage: { promptTokens: 10, completionTokens: 10, cachedTokens: 0 } }
      },
    }
    const committer = new DrizzleScriptCheckpointCommitter(db)
    const service = new ScriptStagesService(repository, runtime, documents, scripts,
      new ScriptStepRunner(runtime, documents, gateway, undefined, undefined, new DrizzleScriptCandidateMaterializer(db)),
      { async resolve() { return playbook } }, committer, new DrizzleScriptStageOperations(db))
    const revisions = new ScriptRevisionsService(db, repository, runtime, documents, service, committer, gateway)
    await repository.createScript({ accountId, id: scriptId, title: '修订', initialInput: '一次重逢。', locale: 'zh-Hans', timestamp })
    const confirm = async (stage: number) => {
      const generated = await service.runStep({ accountId, scriptId, stage, requestId: crypto.randomUUID() })
      return service.advance({ accountId, scriptId, stage, decision: { decision: 'confirm', requestId: crypto.randomUUID(),
        expectedStateRevision: generated.stageRun.stateRevision!, expectedPendingStepRunId: generated.stageRun.pendingStepRunId! } })
    }
    await service.start(accountId, scriptId, 2); await confirm(2)
    await service.start(accountId, scriptId, 3); await confirm(3)
    const synopsis = (await repository.listDocuments({ accountId, scriptId, docType: 'synopsis_package' }))[0]!
    const outline = (await repository.listDocuments({ accountId, scriptId, docType: 'outline_package' }))[0]!
    const stateOf = async (id: string) => (await revisions.state(accountId, scriptId)).find(item => item.id === id)!

    // The outline was written from the adopted synopsis.
    expect((await stateOf(outline.id)).basis).toEqual({ [synopsis.id]: synopsis.finalizedVersion! })
    expect((await stateOf(outline.id)).stale).toEqual([])

    // A working edit is not adoption: downstream still follows the adopted text.
    const edited = await documents.save({ accountId, documentId: synopsis.id, expectedVersion: synopsis.version, content: '修订后的梗概：男二是卧底。' })
    expect(await stateOf(synopsis.id)).toMatchObject({ workingChanges: true, adoptedVersion: synopsis.finalizedVersion })
    expect((await stateOf(outline.id)).stale).toEqual([])

    // Adopting records an amend on stage 2's timeline and moves no stage.
    const headBefore = (await runtime.findStageRun(accountId, scriptId, 2))!.checkpointHeadId
    const adopted = await revisions.adopt(accountId, synopsis.id, edited.version)
    expect(adopted.finalizedVersion).toBe(edited.version)
    const stage2 = (await runtime.findStageRun(accountId, scriptId, 2))!
    expect(stage2.status).toBe('stage_done')
    expect(stage2.checkpointHeadId).not.toBe(headBefore)
    expect((await committer.detail(accountId, scriptId, stage2.checkpointHeadId!))).toMatchObject({ kind: 'amend', ownedDocumentIds: [synopsis.id],
      resumeState: { status: 'stage_done' }, label: { step: 1, stepTitle: synopsis.title } })
    expect((await runtime.findStageRun(accountId, scriptId, 3))?.status).toBe('stage_done')
    expect((await stateOf(outline.id)).stale).toEqual([{ documentId: synopsis.id, title: synopsis.title, fromVersion: synopsis.finalizedVersion!, toVersion: edited.version }])

    // Discarding a working edit leaves equal text adopted: no staleness for anyone.
    const outlineEdit = await documents.save({ accountId, documentId: outline.id, expectedVersion: outline.version, content: '临时改动' })
    const discarded = await revisions.discard(accountId, outline.id, outlineEdit.version, 'user-a')
    expect(discarded.content).toBe(outline.content)
    expect((await stateOf(outline.id)).workingChanges).toBe(false)

    // Sync drafts the change, then accepting adopts it and moves the basis.
    const { proposal: drafted, changes } = await revisions.revise({ accountId, userId: 'user-a', documentId: outline.id, purpose: 'sync', instruction: '' })
    const proposal = drafted!
    expect(proposal).toMatchObject({ purpose: 'sync', status: 'pending', proposedContent: '同步后的大纲：男二是卧底。' })
    expect(changes).toBeGreaterThan(0)
    expect(JSON.parse(revisionRequests[0]!)).toMatchObject({ task: 'sync_upstream_changes',
      upstreamChanges: [{ title: synopsis.title, before: synopsis.content, after: '修订后的梗概：男二是卧底。' }] })
    expect((await stateOf(outline.id)).pendingRevision).toEqual({ proposalId: proposal.id, purpose: 'sync' })
    const current = await documents.get(accountId, outline.id)
    const applied = await documents.applyProposal({ accountId, documentId: outline.id, proposalId: proposal.id, expectedCurrentVersion: current.version })
    expect(applied.outcome).toBe('applied')
    await revisions.afterApply(accountId, outline.id, 'sync')
    const synced = await documents.get(accountId, outline.id)
    expect(synced).toMatchObject({ content: '同步后的大纲：男二是卧底。', finalizedVersion: synced.version })
    expect(await stateOf(outline.id)).toMatchObject({ stale: [], basis: { [synopsis.id]: edited.version } })
    expect((await committer.detail(accountId, scriptId, (await runtime.findStageRun(accountId, scriptId, 3))!.checkpointHeadId!))?.kind).toBe('amend')

    // Keeping a manuscript as written follows the upstream without changing it.
    const another = await documents.save({ accountId, documentId: synopsis.id, expectedVersion: adopted.version, content: '再改一次梗概。' })
    await revisions.adopt(accountId, synopsis.id, another.version)
    expect((await stateOf(outline.id)).stale).toHaveLength(1)
    await revisions.acknowledge(accountId, outline.id)
    expect(await stateOf(outline.id)).toMatchObject({ stale: [], basis: { [synopsis.id]: another.version } })
    expect((await documents.get(accountId, outline.id)).content).toBe('同步后的大纲：男二是卧底。')

    // A change the manuscript is not touched by: sync answers "unchanged", follows the new upstream, drafts nothing.
    const third = await documents.save({ accountId, documentId: synopsis.id, expectedVersion: another.version, content: '梗概里改了一个错字。' })
    await revisions.adopt(accountId, synopsis.id, third.version)
    const before = await documents.get(accountId, outline.id)
    untouched = true
    const quiet = await revisions.revise({ accountId, userId: 'user-a', documentId: outline.id, purpose: 'sync', instruction: '' })
    expect(quiet).toEqual({ changes: 0 })
    expect(await stateOf(outline.id)).toMatchObject({ stale: [], basis: { [synopsis.id]: third.version } })
    expect((await stateOf(outline.id)).pendingRevision).toBeUndefined()
    expect((await documents.get(accountId, outline.id)).version).toBe(before.version)
  }, 60_000)

  test('appending episodes resumes the episode stage at the first new episode and leaves written ones untouched', async () => {
    const accountId = 'account-a', scriptId = 'append-story'
    const stages = blankFreeCreationStages('zh-Hans').slice(-2).map((stage, index) => ({ ...stage, stage: index ? 42 : 57,
      steps: [{ ...stage.steps[0]!, no: 1 }], episodic: { ...stage.episodic!, batchSize: 1 } }))
    const playbook = resolveScriptPlaybook('zh-Hans', { stageOrder: [57, 42], stages })
    const documents = new ScriptDocumentsService(repository), scripts = new ScriptsService(repository, runtime)
    let calls = 0
    const gateway: ScriptModelGateway = {
      async extractStructuredData() { throw new Error('No extraction expected') },
      async generateCreativeText(input) {
        if (input.trace.callId?.startsWith('reply_')) return { value: '好', usage: { cachedTokens: 0, completionTokens: 0, promptTokens: 0 } }
        await input.beforeCall?.()
        return { value: `细纲 ${++calls}`, usage: { promptTokens: 1, completionTokens: 1, cachedTokens: 0 } }
      },
    }
    const service = new ScriptStagesService(repository, runtime, documents, scripts,
      new ScriptStepRunner(runtime, documents, gateway, undefined, undefined, new DrizzleScriptCandidateMaterializer(db)),
      { async resolve() { return playbook } }, new DrizzleScriptCheckpointCommitter(db), new DrizzleScriptStageOperations(db))
    await repository.createScript({ accountId, id: scriptId, title: '追加', initialInput: '两集的故事。', locale: 'zh-Hans', timestamp })
    await service.start(accountId, scriptId, 57)
    await service.submitGate({ accountId, scriptId, stage: 57, totalEpisodes: 2 })
    const confirm = async () => {
      const generated = await service.runStep({ accountId, scriptId, stage: 57, requestId: crypto.randomUUID() })
      return service.advance({ accountId, scriptId, stage: 57, decision: { decision: 'confirm', requestId: crypto.randomUUID(),
        expectedStateRevision: generated.stageRun.stateRevision!, expectedPendingStepRunId: generated.stageRun.pendingStepRunId! } })
    }
    await confirm()
    expect((await confirm()).status).toBe('stage_done')
    const written = await repository.listDocuments({ accountId, scriptId, docType: 'episode_beatsheet' })
    expect(written.every(document => document.finalizedVersion === document.version)).toBe(true)

    const appended = await service.appendEpisodes({ accountId, scriptId, count: 1 })
    expect(appended.script.totalEpisodes).toBe(3)
    expect(appended.extended).toMatchObject({ stage: 57, status: 'running', step: 1, cursorFrom: 3, cursorTo: 3 })
    expect(await service.pendingEpisodes(accountId, appended.script, playbook.stages.find(stage => stage.stage === 57)!)).toEqual([3])
    expect((await confirm()).status).toBe('stage_done')
    const after = await repository.listDocuments({ accountId, scriptId, docType: 'episode_beatsheet' })
    expect(after).toHaveLength(3)
    for (const document of written) expect(after.find(item => item.id === document.id)).toMatchObject({ content: document.content, version: document.version })
    expect(calls).toBe(3)
    await expect(service.extendStage({ accountId, scriptId, stage: 57 })).rejects.toMatchObject({ code: 'SCRIPT_STAGE_STATE_CONFLICT' })
  }, 60_000)

  test('the storage upgrade rewrites legacy copies into reference form, repeatably, and readers keep working', async () => {
    const accountId = 'account-a', scriptId = 'revision-story'
    // Put old shapes back: a body in a delivery check, a full snapshot, round copies, a duplicated draft body.
    const [check] = await client<{ id: string }[]>`SELECT id FROM script_delivery_checks ORDER BY id LIMIT 1`
    await client`UPDATE script_delivery_checks SET record = jsonb_set(record #- '{inputSnapshot,documents,0,contentHash}', '{inputSnapshot,documents,0,content}', '"legacy body"') WHERE id = ${check!.id}`
    const [checkpoint] = await client<{ id: string; record: { scopeVersions: Record<string, [number, number | null]>; afterDocuments: unknown[] } }[]>`
      SELECT id, record FROM script_checkpoints WHERE record->'scopeVersions' <> '{}'::jsonb ORDER BY created_at DESC LIMIT 1`
    const mapped = Object.entries(checkpoint!.record.scopeVersions)
    const rows = await client<{ id: string; doc_type: string; title: string; episode_id: string | null }[]>`SELECT id, doc_type, title, episode_id FROM script_documents WHERE id IN ${client(mapped.map(([id]) => id))}`
    const legacy = mapped.map(([id, [version, finalizedVersion]]) => { const row = rows.find(item => item.id === id)!
      return { id, docType: row.doc_type, title: row.title, episodeId: row.episode_id, version, finalizedVersion, contentHash: 'a'.repeat(64) } })
    const { scopeVersions: _scope, ...withoutMap } = checkpoint!.record
    await client`UPDATE script_checkpoints SET record = ${JSON.stringify({ ...withoutMap, afterDocuments: [...checkpoint!.record.afterDocuments, ...legacy] })}::jsonb WHERE id = ${checkpoint!.id}`
    const [round] = await client<{ id: string }[]>`SELECT id FROM script_generation_rounds WHERE record->'candidate'->>'status' = 'proposed' ORDER BY id LIMIT 1`
    await client`UPDATE script_generation_rounds SET record = jsonb_set(jsonb_set(record, '{lastGeneration,patches}', '[{"docType":"outline_package","sectionId":"x","replacement":"copy"}]'),
      '{candidate,comparisonBases}', '{"doc":"copy"}') WHERE id = ${round!.id}`

    await upgradeScriptRevisionSync(client); await upgradeScriptRevisionSync(client)
    // A client drizzle never wrapped, like the upgrade command's: its own jsonb serializer is live.
    const raw = postgres(scopedUrl, { max: 1, prepare: false, onnotice: () => {} })
    try {
      expect(await slimScriptStorage(raw)).toMatchObject({ checkpoints: 1, deliveryChecks: 1, rounds: 1 })
      expect(await slimScriptStorage(raw)).toMatchObject({ checkpoints: 0, deliveryChecks: 0, rounds: 0, proposalRevisions: 0 })
    } finally { await raw.end() }
    const [shapes] = await client<{ checkpoints: number; deliveries: number }[]>`SELECT
      (SELECT count(*) FROM script_checkpoints WHERE jsonb_typeof(record) <> 'object')::int checkpoints,
      (SELECT count(*) FROM script_delivery_checks WHERE jsonb_typeof(record->'inputSnapshot'->'documents') <> 'array')::int deliveries`
    expect(shapes).toEqual({ checkpoints: 0, deliveries: 0 })
    const [slimmed] = await client<{ record: { afterDocuments: Array<{ id: string }>; ownedDocumentIds: string[]; scopeVersions: Record<string, unknown> } }[]>`SELECT record FROM script_checkpoints WHERE id = ${checkpoint!.id}`
    expect(slimmed!.record.afterDocuments.every(item => slimmed!.record.ownedDocumentIds.includes(item.id))).toBe(true)
    expect(Object.keys(slimmed!.record.scopeVersions).sort()).toEqual(mapped.map(([id]) => id).sort())
    const [delivery] = await client<{ record: { inputSnapshot: { documents: Array<{ content?: string; contentHash?: string }> } } }[]>`SELECT record FROM script_delivery_checks WHERE id = ${check!.id}`
    expect(delivery!.record.inputSnapshot.documents[0]).toMatchObject({ contentHash: expect.any(String) })
    expect(delivery!.record.inputSnapshot.documents[0]?.content).toBeUndefined()
    const [cleaned] = await client<{ record: { lastGeneration: { patches: unknown[] }; candidate: Record<string, unknown> } }[]>`SELECT record FROM script_generation_rounds WHERE id = ${round!.id}`
    expect(cleaned!.record.lastGeneration.patches).toEqual([])
    expect(cleaned!.record.candidate.comparisonBases).toBeUndefined()
    // Readers still parse the rewritten rows.
    const [owner] = await client<{ script_id: string }[]>`SELECT script_id FROM script_checkpoints WHERE id = ${checkpoint!.id}`
    expect(await new DrizzleScriptCheckpointCommitter(db).detail(accountId, owner!.script_id, checkpoint!.id)).toMatchObject({ id: checkpoint!.id })
    const documents = new ScriptDocumentsService(repository)
    const revisions = new ScriptRevisionsService(db, repository, runtime, documents, {} as ScriptStagesService, new DrizzleScriptCheckpointCommitter(db))
    expect((await revisions.state(accountId, scriptId)).length).toBeGreaterThan(0)
  }, 60_000)

  test('one editing session keeps one version until something reads it or another author edits', async () => {
    const accountId = 'account-a', scriptId = 'session-story'
    await repository.createScript({ accountId, id: scriptId, title: '会话', locale: 'zh-Hans', timestamp })
    await repository.createDocument({ accountId, scriptId, id: 'session-doc', versionId: 'session-v1', docType: 'outline_package', title: '大纲', content: '定稿', timestamp })
    const documents = new ScriptDocumentsService(repository)
    await documents.finalize(accountId, 'session-doc')
    const first = await documents.save({ accountId, documentId: 'session-doc', expectedVersion: 1, content: '改一', userId: 'user-a' })
    const second = await documents.save({ accountId, documentId: 'session-doc', expectedVersion: first.version, content: '改二', userId: 'user-a' })
    expect([first.version, second.version]).toEqual([2, 2])
    expect((await repository.findDocumentVersion(accountId, 'session-doc', 2))?.content).toBe('改二')
    const other = await documents.save({ accountId, documentId: 'session-doc', expectedVersion: 2, content: '另一位作者', userId: 'user-b' })
    expect(other.version).toBe(3)
    await repository.createDocumentProposal({ id: 'session-draft', accountId, documentId: 'session-doc', baseVersion: 3, proposedContent: '草稿', timestamp, purpose: 'amend' })
    expect((await documents.save({ accountId, documentId: 'session-doc', expectedVersion: 3, content: '读过之后', userId: 'user-b' })).version).toBe(4)
    expect((await repository.findDocumentVersion(accountId, 'session-doc', 3))?.content).toBe('另一位作者')
  }, 30_000)

  test('the episode list reorders by id: documents follow their episode, numbers and titles follow the order', async () => {
    const accountId = 'account-a', scriptId = 'structure-story'
    await repository.createScript({ accountId, id: scriptId, title: '结构', locale: 'zh-Hans', timestamp })
    await repository.updateScript({ accountId, scriptId, totalEpisodes: 3, timestamp })
    await repository.createEpisodes({ accountId, timestamp, episodes: [1, 2, 3].map(number => ({ id: `structure-ep-${number}`, scriptId, number, title: `第 ${number} 集` })) })
    for (const number of [1, 2, 3]) await repository.createDocument({ accountId, scriptId, id: `structure-doc-${number}`, versionId: `structure-v-${number}`,
      episodeId: `structure-ep-${number}`, docType: 'episode_beatsheet', title: `分集细纲 · 第 ${number} 集`, content: `第${number}集的细纲`, timestamp })
    const structure = new ScriptEpisodeStructureService(db)
    const order = async () => (await repository.listEpisodes(accountId, scriptId)).map(episode => episode.id)
    const titleOf = async (id: string) => (await repository.findDocument(accountId, id))?.title

    const inserted = await structure.insert({ accountId, scriptId, position: 2 })
    expect(inserted.episodes.map(episode => episode.number)).toEqual([1, 2, 3, 4])
    expect(await order()).toEqual(['structure-ep-1', inserted.inserted, 'structure-ep-2', 'structure-ep-3'])
    expect(await titleOf('structure-doc-2')).toBe('分集细纲 · 第 3 集')
    expect((await repository.listEpisodes(accountId, scriptId))[2]?.title).toBe('第 3 集')
    expect((await repository.findScript(accountId, scriptId))?.totalEpisodes).toBe(4)

    await structure.move({ accountId, scriptId, episodeId: 'structure-ep-3', position: 1 })
    expect(await order()).toEqual(['structure-ep-3', 'structure-ep-1', inserted.inserted, 'structure-ep-2'])
    expect(await titleOf('structure-doc-3')).toBe('分集细纲 · 第 1 集')

    await structure.remove({ accountId, scriptId, episodeId: 'structure-ep-1' })
    expect(await order()).toEqual(['structure-ep-3', inserted.inserted, 'structure-ep-2'])
    expect(await repository.findDocument(accountId, 'structure-doc-1')).toBeUndefined()
    expect((await structure.removed(accountId, scriptId)).map(item => item.id)).toEqual(['structure-ep-1'])

    // Restore returns the episode and exactly the documents that left with it, at its former place.
    await structure.restore({ accountId, scriptId, episodeId: 'structure-ep-1' })
    expect(await order()).toEqual(['structure-ep-3', 'structure-ep-1', inserted.inserted, 'structure-ep-2'])
    expect(await repository.findDocument(accountId, 'structure-doc-1')).toMatchObject({ content: '第1集的细纲', title: '分集细纲 · 第 2 集' })
    expect(await structure.removed(accountId, scriptId)).toEqual([])

    // Every change is on the timeline with its inverse; undo applies it once.
    const changes = await structure.changes(accountId, scriptId)
    expect(changes.map(change => change.kind)).toEqual(['restore', 'remove', 'move', 'insert'])
    const moved = changes.find(change => change.kind === 'move')!
    await structure.undo({ accountId, scriptId, changeId: moved.id })
    // Episode 3 was fourth when it moved to the front; undo returns it there.
    expect(await order()).toEqual(['structure-ep-1', inserted.inserted, 'structure-ep-2', 'structure-ep-3'])
    const insertChange = changes.find(change => change.kind === 'insert')!
    await structure.undo({ accountId, scriptId, changeId: insertChange.id })
    expect(await order()).not.toContain(inserted.inserted)
    expect((await structure.changes(accountId, scriptId)).filter(change => change.undoneAt).map(change => change.kind).sort()).toEqual(['insert', 'move'])
    await expect(structure.undo({ accountId, scriptId, changeId: insertChange.id })).rejects.toMatchObject({ code: 'SCRIPT_EPISODE_CHANGE_NOT_FOUND' })

    await client`UPDATE script_stage_runs SET status = 'running', cursor_from = 1, cursor_to = 1 WHERE script_id = ${scriptId}`
    await client`INSERT INTO script_stage_runs(id, account_id, script_id, stage, status, cursor_from, cursor_to) VALUES ('structure-stage', ${accountId}, ${scriptId}, 3, 'running', 1, 1)`
    await expect(structure.insert({ accountId, scriptId, position: 1 })).rejects.toMatchObject({ code: 'SCRIPT_STRUCTURE_BUSY' })
  }, 60_000)
})
