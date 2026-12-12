import '../../config/load-env'
import { afterAll, beforeAll, describe, expect, test } from 'bun:test'
import { drizzle } from 'drizzle-orm/postgres-js'
import postgres from 'postgres'
import { computeDocumentDiff } from '@mina/contracts/modules/diff/document'
import { normalizeScriptStage, scriptCheckpointResultIds, type PlaybookStage } from '@mina/contracts/modules/screenwriting'
import { createSchemaTables } from '../../test/db/create-schema-tables'
import { normalizePostgresUrl } from '../../db/database-url'
import type { MinaDbClient } from '../../db/client'
import { upgradeScriptStepOwnership } from '../../db/upgrade-script-step-ownership'
import { DrizzleScreenwritingRuntimeRepository } from './runtime.drizzle-repository'
import { DrizzleScreenwritingRepository } from './screenwriting.drizzle-repository'
import { DrizzleScriptCheckpointCommitter } from './checkpoint-committer'
import { DrizzleScriptCandidateMaterializer } from './candidate-materializer.drizzle-repository'
import { ScriptStagesService, drainScriptAutoContinuations } from './services/script-stages.service'
import { ScriptsService } from './services/scripts.service'
import { ScriptDocumentsService } from './services/script-documents.service'
import { ScriptStepRunner } from './engine/step-runner'
import type { ScriptModelGateway } from './capability/model-gateway'
import { resolveScriptPlaybook } from './capability/playbook-resolution'
import { shortDramaSkeleton as blankFreeCreationStages } from './method-pack/free-creation'
import { readScriptUserMessage } from './capability/context-assembler'

const databaseUrl = process.env.MINA_POSTGRES_TEST_DATABASE_URL ?? (process.env.MINA_SCRIPT_CHECK_DB_TEST === '1' ? process.env.MINA_DATABASE_URL : undefined)
const schemaName = `script_isolation_test_${crypto.randomUUID().replaceAll('-', '')}`
const accountId = 'isolation-account', timestamp = new Date().toISOString()

describe.skipIf(!databaseUrl)('isolated step documents through PostgreSQL and the real runner', () => {
  let admin: ReturnType<typeof postgres>, client: ReturnType<typeof postgres>, db: MinaDbClient
  let repository: DrizzleScreenwritingRepository, runtime: DrizzleScreenwritingRuntimeRepository, documents: ScriptDocumentsService
  const statements: string[] = []
  beforeAll(async () => {
    admin = postgres(normalizePostgresUrl(databaseUrl!), { max: 1, prepare: false, onnotice: () => {} })
    await admin.unsafe(`CREATE SCHEMA "${schemaName}"`)
    const scoped = new URL(normalizePostgresUrl(databaseUrl!)); scoped.searchParams.set('search_path', schemaName)
    client = postgres(scoped.toString(), { max: 4, prepare: false, onnotice: () => {}, debug: (_connection, query) => { statements.push(query) } })
    await createSchemaTables(client, ['accounts', 'script_playbooks', 'script_playbook_stages', 'script_playbook_modules', 'script_configuration_requests', 'scripts', 'script_sessions', 'script_stage_runs', 'script_playbook_snapshots', 'script_cast_sync_jobs', 'script_step_runs', 'script_documents', 'script_document_versions', 'script_document_proposals', 'script_document_proposal_revisions', 'script_step_run_outputs', 'script_episodes', 'script_session_messages', 'script_run_events', 'script_event_streams', 'script_model_progress', 'script_llm_calls', 'script_llm_call_payloads', 'script_llm_call_results', 'script_generation_configs', 'script_generation_rounds', 'script_generation_targets', 'script_generation_target_chunks', 'script_delivery_checks', 'script_checkpoints', 'script_rollback_previews'])
    await client`INSERT INTO accounts (id, owner_user_id, name, storage_root_prefix) VALUES (${accountId}, 'isolation-user', 'Isolation', 'test-root')`
    db = drizzle({ client }) as MinaDbClient
    repository = new DrizzleScreenwritingRepository(db); runtime = new DrizzleScreenwritingRuntimeRepository(db); documents = new ScriptDocumentsService(repository)
  })
  afterAll(async () => { if (client) await client.end(); if (admin) { await admin.unsafe(`DROP SCHEMA IF EXISTS "${schemaName}" CASCADE`); await admin.end() } })

  function fixture(definition?: PlaybookStage) {
    const defaults = blankFreeCreationStages('en')
    const source = definition ?? defaults[0]!
    const stage = normalizeScriptStage({ ...source, steps: [1, 2, 3, 4].map(no => ({ ...source.steps[0]!, id: `stable-${no}`, no, title: `Step ${no}`, instruction: `Only perform step ${no}.` })) })
    stage.steps[2]!.context = { includeInitialInput: false, sources: [{ kind: 'step_final', stage: stage.stage, step: 1, stepId: 'stable-1' }] }
    const playbook = resolveScriptPlaybook('en', { stages: defaults.map(item => item.stage === stage.stage ? stage : item) })
    const calls: any[] = []
    const gateway: ScriptModelGateway = {
      async extractStructuredData() { throw new Error('No routing modules in this fixture') },
      async generateCreativeText(input) {
        await input.beforeCall?.()
        if (input.trace.callId?.startsWith('reply_')) return { value: 'Result ready.', usage: { promptTokens: 0, completionTokens: 0, cachedTokens: 0 } }
        const packet = readScriptUserMessage(input.user); calls.push(packet)
        const value = `Result of step ${packet.execution.step}, episode ${packet.outputs[0].episodeNumber ?? 0}, call ${calls.length}`
        await input.onDelta?.(value)
        return { value, usage: { promptTokens: 10, completionTokens: 10, cachedTokens: 0 } }
      },
    }
    const scripts = new ScriptsService(repository, runtime)
    const committer = new DrizzleScriptCheckpointCommitter(db)
    const stages = new ScriptStagesService(repository, runtime, documents, scripts,
      new ScriptStepRunner(runtime, documents, gateway, undefined, undefined, new DrizzleScriptCandidateMaterializer(db)),
      { async resolve() { return playbook } }, committer)
    return { playbook, calls, stages, scripts, committer }
  }

  test('routing verdicts, step requests, method repinning and the auto-continue marker persist through PostgreSQL', async () => {
    const f = fixture()
    const script = await f.scripts.create(accountId, undefined, { title: 'Run-time orchestration', locale: 'en', initialInput: 'MATERIAL' })
    const started = await f.stages.start(accountId, script.id, 1)
    await f.stages.runStep({ accountId, scriptId: script.id, stage: 1, note: 'Keep the ending.' })
    const [stepRun] = (await runtime.listStepRuns({ accountId, scriptId: script.id, limit: 10 })).items
    const routing = { status: 'completed', fingerprint: 'fingerprint-a', decisions: [{ key: 'M02', name: 'Reskin', activate: true, reason: 'Chosen' }] }
    await client`UPDATE script_step_runs SET routing = ${JSON.stringify(routing)}::text::jsonb WHERE id = ${stepRun!.id}`
    expect(await runtime.findStepRouting({ accountId, stageRunId: started.id, step: 1, fingerprint: 'fingerprint-a' }))
      .toEqual({ status: 'completed', decisions: routing.decisions })
    expect(await runtime.findStepRouting({ accountId, stageRunId: started.id, step: 1, fingerprint: 'other' })).toBeUndefined()

    const notes = await runtime.listStepNotes({ accountId, sessionId: started.sessionId!, step: 1, limit: 10 })
    expect(notes.map(note => note.body.type === 'text' ? [note.body.text, note.body.inputScope?.generated] : [])).toEqual([['Keep the ending.', true]])
    expect(await runtime.listStepNotes({ accountId, sessionId: started.sessionId!, step: 2, limit: 10 })).toEqual([])

    const before = (await runtime.findStageRun(accountId, script.id, 1))!
    const latest = { ...f.playbook, fingerprint: 'latest-method' }
    const repinnedRevision = await runtime.repinPlaybook({ accountId, scriptId: script.id, stage: 1, expectedStateRevision: before.stateRevision ?? 1,
      playbookSnapshot: latest, playbookVersionTag: 'latest-method', timestamp: new Date().toISOString() })
    expect(repinnedRevision).toBe((before.stateRevision ?? 1) + 1)
    await expect(runtime.repinPlaybook({ accountId, scriptId: script.id, stage: 1, expectedStateRevision: before.stateRevision ?? 1,
      playbookSnapshot: latest, playbookVersionTag: 'stale-method', timestamp: new Date().toISOString() })).rejects.toThrow('SCRIPT_STAGE_STATE_CONFLICT')
    const repinned = (await runtime.findStageRun(accountId, script.id, 1))!
    expect(repinned.playbookSnapshot?.fingerprint).toBe('latest-method')
    expect(repinned.playbookVersionTag).toBe('latest-method')
    expect(repinned.stateRevision).toBe((before.stateRevision ?? 1) + 1)

    expect((await runtime.setAutoContinue({ accountId, scriptId: script.id, stage: 1, value: true, timestamp: new Date().toISOString() }))?.autoContinue).toBe(true)
    expect(await runtime.clearStaleAutoContinue({ staleBefore: '2000-01-01T00:00:00.000Z', timestamp: new Date().toISOString() })).toBe(0)
    expect(await runtime.clearStaleAutoContinue({ staleBefore: '2999-01-01T00:00:00.000Z', timestamp: new Date().toISOString() })).toBe(1)
    expect((await runtime.findStageRun(accountId, script.id, 1))?.autoContinue).toBeUndefined()
  })

  test('four steps own separate texts, read only selected confirmed versions and publish only the last result', async () => {
    const f = fixture()
    const script = await f.scripts.create(accountId, undefined, { title: 'Four isolated steps', locale: 'en', initialInput: 'INITIAL MATERIAL' })
    await f.stages.start(accountId, script.id, 1)
    const outputs = new Map<number, string>()
    for (const step of [1, 2, 3, 4]) {
      const result = await f.stages.runStep({ accountId, scriptId: script.id, stage: 1 })
      const own = await runtime.listStepOutputs(accountId, result.stageRun.pendingStepRunId!)
      expect(own).toHaveLength(1)
      outputs.set(step, own[0]!.documentId)
      const packet = f.calls.at(-1)!
      expect(packet.currentSections).toHaveLength(1)
      expect(packet.currentSections[0].documentId).toBe(own[0]!.documentId)
      expect(packet.currentSections[0].content).toBe('')
      expect(packet.bible).toBeUndefined(); expect(packet.seam).toBeUndefined(); expect(packet.siblingDrafts).toBeUndefined()
      const references = packet.readSections ?? []
      expect(references.map((item: any) => item.source.step)).toEqual(step === 1 ? [] : step === 2 || step === 3 ? [1] : [1, 2, 3])
      if (step === 3) expect(packet.upstream).toBe('')
      await f.stages.advance({ accountId, scriptId: script.id, stage: 1, decision: { decision: 'confirm' } })
      const all = await repository.listDocuments({ accountId, scriptId: script.id })
      expect(all.filter(item => item.finalizedVersion)).toHaveLength(step === 4 ? 1 : 0)
      for (const [number, id] of outputs) expect((await documents.get(accountId, id)).content).toContain(`Result of step ${number}`)
      const history = await f.stages.checkpointPage(accountId, script.id, { limit: 100 }, 1)
      expect(scriptCheckpointResultIds((await f.stages.checkpointDetail(accountId, script.id, history.headId!)).item)).toEqual([own[0]!.documentId])
    }
    expect(new Set(outputs.values()).size).toBe(4)
    const final = await documents.get(accountId, outputs.get(4)!)
    expect(final.docType).toBe('synopsis_package'); expect(final.finalizedVersion).toBe(final.version)
    const history = await f.stages.checkpointPage(accountId, script.id, { limit: 100 }, 1)
    const first = history.items.find(item => item.kind === 'commit' && item.label?.step === 1)!
    const run = (await runtime.findStageRun(accountId, script.id, 1))!
    statements.length = 0
    const preview = await f.stages.previewRollback(accountId, 'isolation-user', script.id, 1, { requestId: crypto.randomUUID(), checkpointId: first.id, expectedStateRevision: run.stateRevision!, scope: 'history', mode: 'continue' })
    expect(preview.canRestore).toBe(true)
    const checkpointReads = statements.filter(query => /^select .* from "script_checkpoints"/i.test(query))
    expect(checkpointReads).toHaveLength(2)
    expect(checkpointReads[0]).toContain('coalesce(')
    expect(checkpointReads[0]).not.toContain('"beforeDocuments"')
    expect(checkpointReads[1]).toMatch(/^select "record", "details_expired_at" .*"script_checkpoints"\."id" = .* limit/i)
    expect(statements.find(query => /^select .* from "script_document_versions"/i.test(query))).toContain('else null end')
    await f.stages.rollback(accountId, 'isolation-user', script.id, 1, { requestId: crypto.randomUUID(), previewToken: preview.previewToken, expectedStateRevision: preview.expectedStateRevision, acknowledgeManualChanges: true })
    await f.stages.runStep({ accountId, scriptId: script.id, stage: 1, generationKey: crypto.randomUUID() })
    expect(f.calls.at(-1).readSections[0].content).toContain('Result of step 1, episode 0, call 1')
    expect(f.calls.at(-1).currentSections[0].content).toBe('')
    expect(await documents.version(accountId, outputs.get(2)!, 2)).toMatchObject({ content: expect.stringContaining('Result of step 2') })
  }, 120_000)

  test('episodes keep separate step slots and automatic confirmations supply the next step context', async () => {
    const f = fixture(blankFreeCreationStages('en')[2]!)
    f.playbook.stages[2]!.steps[1]!.checkpoint = 'auto_if_ready'
    f.playbook.stages[2]!.episodic!.batchSize = 2
    // Step slots are the subject here; reading earlier outlines (continuity) is covered elsewhere.
    f.playbook.stages[2]!.episodic!.continuity = 0
    const script = await f.scripts.create(accountId, undefined, { title: 'Batch isolation', locale: 'en', initialInput: 'A three-episode story.' })
    await f.stages.start(accountId, script.id, 3)
    await f.stages.submitGate({ accountId, scriptId: script.id, stage: 3, totalEpisodes: 3 })
    let consumed = 0
    // Episodes are written one at a time whatever the batch size (docs/design/script-episode-serial §2).
    for (const episode of [1, 2, 3]) for (const step of [1, 2, 3, 4]) {
      // Step two adopts itself, so the server runs step three on its own.
      const result = step === 3
        ? (await drainScriptAutoContinuations(), { stageRun: (await runtime.findStageRun(accountId, script.id, 3))! })
        : await f.stages.runStep({ accountId, scriptId: script.id, stage: 3 })
      if (step === 3) expect(result.stageRun).toMatchObject({ step: 3, status: 'awaiting_checkpoint' })
      const expected = 1
      const calls = f.calls.slice(consumed, consumed + expected)
      consumed += expected
      expect(calls).toHaveLength(expected)
      for (const call of calls) {
        expect(call.outputs[0].episodeNumber).toBe(episode)
        expect(call.currentSections.every((section: any) => section.content === '')).toBe(true)
        // Automatic and explicitly selected references alike follow this output episode.
        expect(call.readSections ?? []).toHaveLength(step === 1 ? 0 : step === 4 ? 3 : 1)
        expect((call.readSections ?? []).every((section: any) => section.episodeNumber === call.outputs[0].episodeNumber)).toBe(true)
        expect(JSON.stringify(call.readSections ?? [])).not.toContain('forEpisodes')
      }
      if (step === 2) expect(result.stageRun).toMatchObject({ step: 3, status: 'running' })
      else await f.stages.advance({ accountId, scriptId: script.id, stage: 3, decision: { decision: 'confirm' } })
      const all = await repository.listDocuments({ accountId, scriptId: script.id })
      expect(all.filter(document => document.docType === 'step_result' && document.finalizedVersion)).toHaveLength(0)
      expect(all.filter(document => document.docType === 'episode_beatsheet' && document.finalizedVersion)).toHaveLength(step === 4 ? episode : episode - 1)
    }
    const all = await repository.listDocuments({ accountId, scriptId: script.id })
    expect(all.filter(document => document.ownerStage === 3)).toHaveLength(12)
    expect(new Set(all.map(document => `${document.ownerStage}:${document.ownerStepId}:${document.episodeId}`)).size).toBe(12)
    expect(await runtime.findStageRun(accountId, script.id, 3)).toMatchObject({ status: 'stage_done' })
  }, 180_000)

  test('a screenplay can use only selected step results without an implicit adopted outline at generation or confirmation', async () => {
    const f = fixture(blankFreeCreationStages('en')[3]!)
    const stage = f.playbook.stages[3]!
    for (const step of stage.steps) step.context = { includeInitialInput: true,
      sources: stage.steps.filter(prior => prior.no < step.no).map(prior => ({ kind: 'step_final', stage: 4, step: prior.no, stepId: prior.id! })) }
    const script = await f.scripts.create(accountId, undefined, { title: 'Selected context only', locale: 'en', initialInput: 'A complete author-supplied story.' })
    await f.stages.start(accountId, script.id, 3)
    await f.stages.submitGate({ accountId, scriptId: script.id, stage: 3, totalEpisodes: 1 })
    await f.stages.start(accountId, script.id, 4)
    for (const step of stage.steps) {
      await f.stages.runStep({ accountId, scriptId: script.id, stage: 4 })
      expect((f.calls.at(-1).readSections ?? []).every((section: any) => section.docType === 'step_result')).toBe(true)
      expect(f.calls.at(-1).readSections ?? []).toHaveLength(step.no - 1)
      await f.stages.advance({ accountId, scriptId: script.id, stage: 4, decision: { decision: 'confirm' } })
    }
    const final = (await repository.listDocuments({ accountId, scriptId: script.id, docType: 'episode_screenplay' }))[0]!
    expect(final.finalizedVersion).toBe(final.version)
    // Its basis is exactly what it read: its own earlier steps, no outline it never saw.
    expect(Object.keys(final.basisRefs ?? {}).every(id => id.length > 0)).toBe(true)
    const outlines = await repository.listDocuments({ accountId, scriptId: script.id, docType: 'episode_beatsheet' })
    expect(outlines.some(outline => final.basisRefs?.[outline.id] !== undefined)).toBe(false)
    expect(await runtime.findStageRun(accountId, script.id, 4)).toMatchObject({ status: 'stage_done' })
  }, 180_000)

  test('selective reversal keeps other AI changes and later human edits, resolves overlaps, and can be redone', async () => {
    const script = await repository.createScript({ accountId, id: crypto.randomUUID(), title: 'Selective review', locale: 'en', timestamp })
    const before = 'Original motivation\nA stable separator\nOriginal dialogue\nAnother stable separator\nOriginal ending\n'
    const after = 'AI motivation\nA stable separator\nAI dialogue\nAnother stable separator\nAI ending\n'
    const later = after + 'A later human addition\n'
    const document = await repository.createDocument({ accountId, scriptId: script.id, id: crypto.randomUUID(), versionId: crypto.randomUUID(), title: 'Review result', docType: 'step_result', ownerStage: 1, ownerStepId: 'review-step', content: before, timestamp })
    await documents.save({ accountId, documentId: document.id, expectedVersion: 1, content: after })
    await documents.save({ accountId, documentId: document.id, expectedVersion: 2, content: later })
    const diff = computeDocumentDiff({ before, after, fromVersion: 1, toVersion: 2 })
    const dialogue = diff.hunks.find(hunk => hunk.afterText.includes('AI dialogue'))!
    expect(diff.hunks).toHaveLength(3)
    const input = { source: { kind: 'versions' as const, fromVersion: 1, toVersion: 2 }, target: { kind: 'document' as const, expectedVersion: 3 }, hunkIds: [dialogue.id], direction: 'undo' as const, resolutions: {} }
    const preview = await documents.reverseChange(accountId, 'isolation-user', document.id, input, false)
    expect(preview).toMatchObject({ unresolved: false, content: later.replace('AI dialogue', 'Original dialogue') })
    expect((await documents.get(accountId, document.id)).version).toBe(3)
    const undone = await documents.reverseChange(accountId, 'isolation-user', document.id, input, true)
    expect(undone.document).toMatchObject({ version: 4, content: preview.content, changeKind: 'undo' })
    const redone = await documents.reverseChange(accountId, 'isolation-user', document.id, { ...input, direction: 'redo', target: { kind: 'document', expectedVersion: 4 } }, true)
    expect(redone.document).toMatchObject({ version: 5, content: later, changeKind: 'redo' })
    await documents.save({ accountId, documentId: document.id, expectedVersion: 5, content: later.replace('AI dialogue', 'Human dialogue') })
    const overlap = { ...input, target: { kind: 'document' as const, expectedVersion: 6 } }
    const conflict = await documents.reverseChange(accountId, 'isolation-user', document.id, overlap, true)
    expect(conflict.unresolved).toBe(true)
    expect((await documents.get(accountId, document.id)).version).toBe(6)
    const resolved = await documents.reverseChange(accountId, 'isolation-user', document.id, { ...overlap, resolutions: Object.fromEntries(conflict.conflicts.map(item => [item.id, 'reversal' as const])) }, true)
    expect(resolved.document?.content).toBe(preview.content)
    await expect(documents.reverseChange(accountId, 'isolation-user', document.id, overlap, true)).rejects.toMatchObject({ code: 'SCRIPT_DOCUMENT_VERSION_CONFLICT' })
    expect((await documents.version(accountId, document.id, 2)).content).toBe(after)
  }, 120_000)

  test('intermediate identity is unique per stage/step/episode and schema upgrade is idempotent', async () => {
    await upgradeScriptStepOwnership(client); await upgradeScriptStepOwnership(client)
    const script = await repository.createScript({ accountId, id: crypto.randomUUID(), title: 'Slots', locale: 'en', timestamp })
    const make = (ownerStage: number, ownerStepId: string) => repository.createDocument({ accountId, scriptId: script.id, id: crypto.randomUUID(), versionId: crypto.randomUUID(), title: ownerStepId, docType: 'step_result', ownerStage, ownerStepId, content: '', timestamp })
    const first = await make(1, 'a'), second = await make(1, 'b'), third = await make(2, 'a')
    expect(new Set([first.id, second.id, third.id]).size).toBe(3)
    await expect(make(1, 'a')).rejects.toThrow()
    await expect(repository.findDocumentSlot({ accountId, scriptId: script.id, docType: 'step_result' })).rejects.toThrow('SCRIPT_STEP_OWNER_REQUIRED')
    expect((await repository.findDocumentSlot({ accountId, scriptId: script.id, docType: 'step_result', ownerStage: 1, ownerStepId: 'a' }))?.id).toBe(first.id)
    expect(await repository.findDocument('other-account', first.id)).toBeUndefined()
  }, 120_000)
})
