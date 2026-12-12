import { describe, expect, spyOn, test } from 'bun:test'
import type { ScriptBatch } from '@mina/contracts/modules/series/script-batch'
import type { AssistantChatResponder } from '../chat/assistant-responder'
import { ClassifiedChatAssistantError, toClassification } from '../chat/chat-error-classifier'
import { SupersededAssistantRunError } from '../chat/superseded-assistant-run'
import { ChatService } from '../chat/chat.service'
import { InMemoryChatEventBus } from '../chat/chat-event-bus'
import { MediaObjectService } from '../media/media-object.service'
import { StyleProfileService } from '../agent/services/style-profile.service'
import { splitByEpisodeMarkers } from '../agent/chains/writing/episode-breakdown/episode-markers'
import { FakeChatRepository, FakeMediaObjectRepository, FakeObjectStorage } from '../../test/doubles'
import { FakeStyleProfilesRepository } from '../../test/doubles/agent/fake-style-profiles.repository'
import { FakeProjectRepository } from '../../test/doubles/projects/fake-project.repository'
import { FakeProductionLifecycleRepository } from '../../test/doubles/projects/fake-production-lifecycle.repository'
import { FakeSeriesRepository } from '../../test/doubles/series/fake-series.repository'
import { FakeStoryAssetsRepository } from '../../test/doubles/story-assets/fake-story-assets.repository'
import { FakeWorkflowDefinitionRepository } from '../../test/doubles/workflows/fake-workflow-definition.repository'
import { ScriptBatchesService, type ScriptExportReader } from './script-batches.service'
import { StoryDocumentsService } from './story-documents.service'
import { EpisodesService } from './episodes.service'
import { StudioWorkbenchService } from './studio-workbench.service'
import { StudioOperationsService } from './studio-operations.service'
import { renumberHeadings } from './studio-numbering'
import { credentialError } from '../ai-credentials/credential-errors'

const accountId = 'account_1', projectId = 'project_1', userId = 'user_1'
const timestamp = () => new Date().toISOString()
const source = (start: number, count: number) => Array.from({ length: count }, (_, i) => `第${start + i}集\n△门开了。\n甲：你好，第 1 集发生了什么？\n`).join('\n')
const summary = (start: number, count: number) => ({ continuityNotes: [], storySummary: '开门相逢。', episodes: Array.from({ length: count }, (_, i) => ({ episodeNumber: start + i, synopsis: '两人在门口相逢。', title: `相逢 ${i + 1}` })) })
const waitFor = async (predicate: () => Promise<boolean>) => {
  for (let i = 0; i < 200; i++) { if (await predicate()) return; await new Promise(resolve => setTimeout(resolve, 5)) }
  throw new Error('Expected state was not reached')
}

async function setup(reader?: ScriptExportReader) {
  const workflows = new FakeWorkflowDefinitionRepository()
  const projects = new FakeProjectRepository(workflows)
  const series = new FakeSeriesRepository()
  const batches = new ScriptBatchesService(series, projects, reader)
  const documents = new StoryDocumentsService(series, projects, workflows, batches)
  await projects.create({ accountId, id: projectId, name: 'Production', workflowIds: [], timestamp: timestamp() })
  const canvases = new Map<string, string>()
  const episodes = new EpisodesService(series, projects, documents, {
    createEpisodeCanvas: async (accountId, projectId, name, key) => {
      const workflowId = key ? canvases.get(key) ?? `workflow_${key}` : `workflow_${crypto.randomUUID()}`
      if (!await workflows.findById(workflowId)) {
        await workflows.create({ accountId, id: workflowId, name, version: 1, timestamp: timestamp() })
        await projects.addWorkflow({ accountId, projectId, workflowId, timestamp: timestamp() })
      }
      if (key) canvases.set(key, workflowId)
      return { workflowId }
    }, renameEpisodeCanvas: async () => {},
  }, new FakeProductionLifecycleRepository(projects, workflows, series, new FakeStoryAssetsRepository()))
  const chatRepository = new FakeChatRepository(series)
  let fail = false
  let failure: unknown
  const responder: AssistantChatResponder = { isEnabled: () => true, streamAssistantMessage: async input => {
    if (failure) throw failure
    if (fail) throw new ClassifiedChatAssistantError(toClassification('AI_PROVIDER_TIMEOUT', 'Test timeout'))
    const batch = await batches.get(accountId, input.run!.documentTarget!.batchId!)
    const segments = splitByEpisodeMarkers(batch.document.content)
    if (input.run!.chainKey === 'writing.episode_breakdown') {
      const result = await episodes.applyBreakdown({ accountId, projectId, scriptBatchId: batch.id, expectedDocumentVersion: batch.document.version,
        episodes: segments, source: { runId: input.run!.id, attempt: input.run!.attempt! } })
      return { status: 'sent', parts: [{ type: 'episode_changes', ...result }] }
    }
    return { status: 'sent', parts: [{ type: 'document', protocol: 'markdown', text: renumberHeadings(batch.document.content, batch.startEpisodeNumber),
      outline: segments.map((segment, index) => ({ level: 'episode', anchor: `第${batch.startEpisodeNumber + index}集`, title: segment.title })),
      batch: { id: batch.id, index: batch.batchIndex, label: batch.label, summary: { ...summary(batch.startEpisodeNumber, segments.length), ...(input.run!.chainKey === 'writing.episode_plan' ? { reviewRequired: true, splittingRules: '', changeSummary: '已更新分集安排。' } : {}) } } }] }
  } }
  const media = new MediaObjectService(new FakeMediaObjectRepository(), new FakeObjectStorage(), { fetch: async () => { throw new Error('unused') } })
  const chat = new ChatService(chatRepository, media, new InMemoryChatEventBus(), responder, { documentSink: documents, assistantRunMaxAttempts: 1 })
  series.assertOwnership = async scope => {
    if (!scope.ownership) return
    const run = await chatRepository.findAssistantRun({ accountId: scope.accountId, runId: scope.ownership.runId })
    if (!run || run.status !== 'running' || run.attemptCount !== scope.ownership.attempt) throw new SupersededAssistantRunError(scope.ownership.runId)
  }
  const styles = new StyleProfileService(new FakeStyleProfilesRepository(), projects, workflows)
  const workbench = new StudioWorkbenchService(series, batches, chatRepository, styles, episodes)
  const newQueue = () => new StudioOperationsService(series, batches, chat, chatRepository, workbench)
  const thread = await chat.createThread(accountId, { projectId, purpose: 'series_script' }, userId)
  const normalized = async (count: number) => {
    const batch = await batches.create(accountId, userId, projectId, { content: source((await series.maxEpisodeNumber(accountId, projectId)) + 1, count) })
    await documents.saveFromRun({ accountId, scope: { type: 'project', id: projectId }, source: { messageId: `normal_${batch.id}`, chainKey: 'writing.screenplay' },
      target: { docType: 'script_batch', batchId: batch.id }, content: source(batch.startEpisodeNumber, count),
      batchMetadata: { summary: summary(batch.startEpisodeNumber, count), outline: [{ anchor: `第${batch.startEpisodeNumber}集`, level: 'episode', title: '开端' }] } })
    return batches.get(accountId, batch.id)
  }
  const apply = (batch: ScriptBatch) => episodes.applyBreakdown({ accountId, projectId, scriptBatchId: batch.id, expectedDocumentVersion: batch.document.version, episodes: splitByEpisodeMarkers(batch.document.content) })
  return { series, batches, documents, episodes, chat, chatRepository, workbench, newQueue, thread, normalized, apply, canvases,
    fail: (value: boolean) => { fail = value }, failWith: (value: unknown) => { failure = value } }
}

test('a disabled platform preserves imported source and can retry the same batch after configuring a connection', async () => {
  const env = await setup()
  const refusal = spyOn(env.chat, 'createMessage').mockRejectedValue(credentialError.systemDisabled())
  const queue = env.newQueue()
  const content = source(1, 2)
  const op = await queue.create(accountId, userId, projectId, { clientOperationId: 'disabled_platform',
    threadId: env.thread.id, kind: 'import', segments: [content], labels: ['原稿'], plan: { episodeSeconds: 120 } }, 'zh-Hans')
  try {
    await waitFor(async () => { await queue.reconcile(); return (await env.series.findStudioOperation(accountId, op.id))?.state === 'failed' })
    const restored = await env.workbench.overview(accountId, projectId)
    expect(restored.operations[0]!.items[0]).toMatchObject({ state: 'failed', errorCode: 'AI_SYSTEM_CREDENTIALS_DISABLED', errorParams: { domainCode: 'AI_SYSTEM_CREDENTIALS_DISABLED' } })
    expect(restored.operations[0]!.items[0]!.runId).toBeUndefined()
    const batchId = restored.operations[0]!.items[0]!.batchId!
    expect((await env.batches.get(accountId, batchId)).document.content).toBe(content)
    refusal.mockRestore()
    await queue.update(accountId, projectId, op.id, 'retry')
    await waitFor(async () => { await queue.reconcile(); return (await env.series.findStudioOperation(accountId, op.id))?.state === 'succeeded' })
    const recovered = (await env.workbench.overview(accountId, projectId)).operations[0]!
    expect(recovered.items[0]).toMatchObject({ batchId, state: 'succeeded' })
    expect(recovered.items[0]!.errorCode).toBeUndefined()
    expect(recovered.items[0]!.errorParams).toBeUndefined()
    expect(await env.batches.list(accountId, projectId)).toHaveLength(1)
  } finally { refusal.mockRestore(); await queue.drain() }
})

test('background and historical wrapped connection errors keep their actionable domain code after reload', async () => {
  const env = await setup()
  env.failWith(credentialError.invalid())
  const queue = env.newQueue()
  const op = await queue.create(accountId, userId, projectId, { clientOperationId: 'invalid_connection',
    threadId: env.thread.id, kind: 'import', segments: [source(1, 2)], labels: ['原稿'], plan: { episodeSeconds: 120 } }, 'zh-Hans')
  await waitFor(async () => { await queue.reconcile(); return (await env.series.findStudioOperation(accountId, op.id))?.state === 'failed' })
  const overview = await env.workbench.overview(accountId, projectId)
  expect(overview.batches[0]!.run).toMatchObject({ status: 'failed', errorCode: 'AI_CREDENTIAL_INVALID' })
  expect(overview.operations[0]!.items[0]).toMatchObject({ errorCode: 'AI_CREDENTIAL_INVALID', errorParams: { domainCode: 'AI_CREDENTIAL_INVALID' } })
  const stored = (await env.series.findStudioOperation(accountId, op.id))!
  stored.items[0]!.errorCode = 'CHAT_OPERATION_FAILED'
  delete stored.items[0]!.errorParams
  await env.series.saveStudioOperation({ ...stored, revision: stored.revision + 1 }, stored.revision)
  const reloaded = await env.workbench.overview(accountId, projectId)
  expect(reloaded.operations[0]!.items[0]).toMatchObject({ errorCode: 'AI_CREDENTIAL_INVALID', errorParams: { domainCode: 'AI_CREDENTIAL_INVALID' } })
  await queue.drain()
})

describe('production workbench', () => {
  for (const order of [[1, 0, 2], [0, 2, 1]]) test(`out-of-order breakdown ${order.join('→')} preserves ranges and is idempotent`, async () => {
    const env = await setup()
    const batches = [await env.normalized(2), await env.normalized(3), await env.normalized(2)]
    expect(batches.map(batch => [batch.startEpisodeNumber, batch.endEpisodeNumber])).toEqual([[1, 2], [3, 5], [6, 7]])
    const initial = await env.workbench.overview(accountId, projectId)
    expect(initial.canBindStyle).toBe(false); expect(initial.canProduce).toBe(false)
    for (const index of order) await env.apply(batches[index]!)
    const identities = (await env.series.listEpisodes(accountId, projectId)).map(episode => [episode.id, episode.workflowId])
    await Promise.all([env.apply(batches[1]!), env.apply(batches[1]!)])
    expect((await env.series.listEpisodes(accountId, projectId)).map(episode => [episode.id, episode.workflowId])).toEqual(identities)
    expect(env.canvases.size).toBe(7)
    const result = await env.workbench.overview(accountId, projectId)
    expect(result.episodeCount).toBe(7); expect(result.canBindStyle).toBe(true)
    expect(result.batches.every(batch => batch.status === 'locked' && !batch.canBreakdown)).toBe(true)
  })
  test('concurrent imports cannot reserve the same range before normalization', async () => {
    const { batches } = await setup()
    const results = await Promise.allSettled([batches.create(accountId, userId, projectId, { content: source(1, 1) }), batches.create(accountId, userId, projectId, { content: source(1, 1) })])
    expect(results.filter(result => result.status === 'fulfilled')).toHaveLength(1)
    expect((await batches.list(accountId, projectId))).toHaveLength(1)
  })
  test('fills a missing script without replacing an existing episode identity', async () => {
    const env = await setup(), batch = await env.normalized(1)
    await env.series.createEpisode({ accountId, projectId, id: 'existing_episode', workflowId: 'existing_canvas', episodeNumber: 1, scriptBatchId: batch.id, timestamp: timestamp(), title: '相逢' })
    await env.apply(batch)
    expect((await env.series.findEpisode(accountId, 'existing_episode'))?.workflowId).toBe('existing_canvas')
    expect((await env.series.listEpisodesWithFacts(accountId, projectId))[0]?.hasScript).toBe(true)
    expect(env.canvases.size).toBe(0)
  })
  test('manual episodes do not take another batch’s reserved numbers', async () => {
    const env = await setup()
    await env.normalized(2); await env.normalized(3)
    const episode = await env.episodes.createEpisode(accountId, userId, projectId, { title: 'Extra episode' })
    expect(episode.episodeNumber).toBe(6)
    await expect(env.episodes.createEpisode(accountId, userId, projectId, { title: 'Conflict', episodeNumber: 3 })).rejects.toMatchObject({ code: 'EPISODE_NUMBER_TAKEN' })
  })
  test('a completed batch with a missing episode exposes a recovery action', async () => {
    const env = await setup(), batch = await env.normalized(2)
    await env.apply(batch)
    const first = (await env.series.listEpisodes(accountId, projectId))[0]!
    await env.episodes.deleteEpisode(accountId, first.id)
    const overview = await env.workbench.overview(accountId, projectId)
    expect(overview.batches[0]).toMatchObject({ status: 'locked', createdEpisodeCount: 1, canBreakdown: true })
    const queue = env.newQueue()
    const op = await queue.create(accountId, userId, projectId, { kind: 'breakdown', batchIds: [batch.id], threadId: env.thread.id, clientOperationId: 'restore' }, 'zh-Hans')
    await waitFor(async () => { await queue.reconcile(); return (await env.series.findStudioOperation(accountId, op.id))?.state === 'succeeded' })
    const restored = (await env.series.listEpisodes(accountId, projectId)).find(episode => episode.episodeNumber === first.episodeNumber)!
    expect(restored.workflowId).not.toBe(first.workflowId)
    expect((await env.workbench.overview(accountId, projectId)).batches[0]).toMatchObject({ createdEpisodeCount: 2, canBreakdown: false })
  })
  test('rejects stale analysis and late document writers', async () => {
    const env = await setup(), batch = await env.normalized(1)
    await env.documents.saveDocument(accountId, batch.document.id, { content: batch.document.content + '\n新台词', expectedVersion: batch.document.version })
    await expect(env.apply(batch)).rejects.toMatchObject({ code: 'STORY_DOCUMENT_VERSION_CONFLICT' })
    await expect(env.documents.saveFromRun({ accountId, scope: { id: projectId, type: 'project' }, target: { docType: 'script_batch', batchId: batch.id }, content: 'Late text', source: { runId: 'superseded', attempt: 1 } })).rejects.toBeInstanceOf(SupersededAssistantRunError)
    expect((await env.batches.get(accountId, batch.id)).document.content).toContain('新台词')
  })
  test('legacy overlapping ranges get an explicit repair that preserves existing episode and canvas IDs', async () => {
    const env = await setup()
    const batches = [await env.normalized(12), await env.normalized(18), await env.normalized(7)]
    await env.apply(batches[0]!); await env.apply(batches[2]!)
    for (const [index, start] of [[1, 1], [2, 19]] as const) {
      const batch = batches[index]!, count = batch.summary!.episodes.length
      await env.series.updateScriptBatch({ accountId, batchId: batch.id, startEpisodeNumber: start, endEpisodeNumber: start + count - 1,
        summary: summary(start, count), analysisVersion: null, timestamp: timestamp() })
      await env.series.replaceContent({ accountId, documentId: batch.document.id, content: source(start, count), revisionId: `old_${index}`, timestamp: timestamp() })
    }
    const oldEpisodes = await env.series.listEpisodesWithFacts(accountId, projectId)
    for (const episode of oldEpisodes.filter(episode => episode.scriptBatchId === batches[2]!.id)) {
      await env.series.renumberEpisode(accountId, episode.id, episode.episodeNumber - 12, timestamp())
    }
    const before = (await env.series.listEpisodes(accountId, projectId)).map(episode => [episode.id, episode.workflowId]).sort()
    const preview = await env.workbench.previewRepair(accountId, projectId)
    expect(preview.canApply).toBe(true)
    expect(preview.batches.map(batch => [batch.afterStart, batch.afterEnd])).toEqual([[1, 12], [13, 30], [31, 37]])
    expect(preview.batches[2]?.changesExistingEpisodes).toBe(true)
    await expect(env.workbench.applyRepair(accountId, projectId, { fingerprint: preview.fingerprint, acknowledgeExistingEpisodeRenumbering: false })).rejects.toMatchObject({ code: 'STUDIO_REPAIR_ACK_REQUIRED' })
    await env.workbench.applyRepair(accountId, projectId, { fingerprint: preview.fingerprint, acknowledgeExistingEpisodeRenumbering: true })
    expect((await env.series.listEpisodes(accountId, projectId)).map(episode => [episode.id, episode.workflowId]).sort()).toEqual(before)
    const second = await env.batches.get(accountId, batches[1]!.id)
    expect(second.document.content).toContain('第13集')
    expect(second.document.content).toContain('你好，第 1 集发生了什么？')
    await env.apply(second)
    expect((await env.workbench.overview(accountId, projectId)).episodeCount).toBe(37)
    await expect(env.workbench.applyRepair(accountId, projectId, { fingerprint: preview.fingerprint, acknowledgeExistingEpisodeRenumbering: true })).rejects.toMatchObject({ code: 'STUDIO_REPAIR_STALE' })
  })
  test('server queue survives service recreation and persists unprocessed sources after a failure', async () => {
    const env = await setup(); env.fail(true)
    const input = { clientOperationId: 'import_once', threadId: env.thread.id, kind: 'import' as const,
      segments: [source(1, 2), source(1, 3), source(1, 1)], labels: ['第一批', '第二批', '第三批'], plan: { episodeSeconds: 120 } }
    const queue = env.newQueue(), op = await queue.create(accountId, userId, projectId, input, 'zh-Hans')
    expect((await queue.create(accountId, userId, projectId, input, 'zh-Hans')).id).toBe(op.id)
    await waitFor(async () => { await queue.reconcile(); return (await env.series.findStudioOperation(accountId, op.id))?.state === 'failed' })
    const failed = (await env.series.findStudioOperation(accountId, op.id))!
    expect(failed.input).toMatchObject({ segments: input.segments }); expect(failed.items.slice(1).every(item => item.state === 'queued')).toBe(true)
    env.fail(false)
    const restarted = env.newQueue()
    await restarted.update(accountId, projectId, op.id, 'retry')
    await waitFor(async () => { await restarted.reconcile(); return (await env.series.findStudioOperation(accountId, op.id))?.state === 'succeeded' })
    const result = await env.batches.list(accountId, projectId)
    expect(result.map(batch => [batch.startEpisodeNumber, batch.endEpisodeNumber])).toEqual([[1, 2], [3, 5], [6, 6]])
    expect(result).toHaveLength(3)
  })
  test('server preflight splits 405 marked episodes losslessly before queueing and rejects impossible custom counts', async () => {
    const env = await setup(), queue = env.newQueue()
    const reconcile = spyOn(queue, 'reconcile').mockResolvedValue(0)
    const material = source(1, 405)
    const input = { clientOperationId: 'large-import', threadId: env.thread.id, kind: 'import' as const,
      segments: [material], labels: ['全部剧本'], plan: { episodeSeconds: 120 } }
    await expect(queue.create(accountId, userId, projectId, { ...input, plan: { ...input.plan, episodeCount: 207 } }, 'zh-Hans'))
      .rejects.toMatchObject({ code: 'SCRIPT_SPLIT_RANGE_EXCEEDED' })
    expect(await env.series.listStudioOperations(accountId, projectId)).toHaveLength(0)
    const op = await queue.create(accountId, userId, projectId, input, 'zh-Hans')
    const saved = (await env.series.findStudioOperation(accountId, op.id))!
    expect(saved.input.kind).toBe('import')
    if (saved.input.kind !== 'import') throw new Error('Expected imported segments')
    expect(saved.input.segments.map(text => splitByEpisodeMarkers(text).length)).toEqual([200, 200, 5])
    expect(saved.input.segments.join('')).toBe(material)
    expect(saved.items).toHaveLength(3)
    reconcile.mockRestore()
  })
  test('pause preserves the remaining source and a new scheduler resumes it', async () => {
    const env = await setup(), queue = env.newQueue()
    const stamp = timestamp()
    const record = { id: 'paused_queue', accountId, userId, projectId, threadId: env.thread.id, locale: 'zh-Hans' as const,
      kind: 'import' as const, state: 'paused' as const, revision: 1, createdAt: stamp, updatedAt: stamp,
      input: { clientOperationId: 'pause', threadId: env.thread.id, kind: 'import' as const, segments: [source(1, 1), source(1, 2)], labels: ['一', '二'], plan: { episodeSeconds: 120 } },
      items: [0, 1].map(index => ({ index, label: `Batch ${index}`, state: 'queued' as const, attempt: 0 })) }
    await env.series.saveStudioOperation(record)
    await queue.reconcile()
    expect(await env.batches.list(accountId, projectId)).toHaveLength(0)
    await expect(env.batches.clearProject(accountId, projectId)).rejects.toMatchObject({ code: 'STUDIO_OPERATION_ACTIVE' })
    await env.newQueue().update(accountId, projectId, record.id, 'resume')
    await waitFor(async () => { await queue.reconcile(); return (await env.series.findStudioOperation(accountId, record.id))?.state === 'succeeded' })
    expect((await env.batches.list(accountId, projectId)).map(batch => [batch.startEpisodeNumber, batch.endEpisodeNumber])).toEqual([[1, 1], [2, 3]])
  })
  test('an enqueue response lost after commit keeps the durable run association', async () => {
    const env = await setup(), queue = env.newQueue(), create = env.chat.createMessage.bind(env.chat)
    const lostResponse = spyOn(env.chat, 'createMessage').mockImplementation(async (...args) => {
      await create(...args)
      throw new Error('Response lost after commit')
    })
    try {
      const op = await queue.create(accountId, userId, projectId, { clientOperationId: 'lost_response', kind: 'import',
        threadId: env.thread.id, segments: [source(1, 1)], labels: ['Batch'], plan: { episodeSeconds: 120 } }, 'zh-Hans')
      await waitFor(async () => { await queue.reconcile(); return (await env.series.findStudioOperation(accountId, op.id))?.state === 'succeeded' })
      expect(lostResponse).toHaveBeenCalledTimes(1)
      expect((await env.series.findStudioOperation(accountId, op.id))?.items[0]?.runId).toBeDefined()
      expect(await env.batches.list(accountId, projectId)).toHaveLength(1)
    } finally { lostResponse.mockRestore() }
  })
  test('cancellation cleanup survives a process failure before the run is cancelled', async () => {
    const env = await setup(), stamp = timestamp()
    const input = { clientOperationId: 'cancel', threadId: env.thread.id, kind: 'import' as const, segments: [source(1, 1)], labels: ['一'], plan: { episodeSeconds: 120 } }
    await env.series.saveStudioOperation({ id: 'cancel_queue', accountId, userId, projectId, threadId: env.thread.id, locale: 'zh-Hans', kind: 'import',
      state: 'running', revision: 1, createdAt: stamp, updatedAt: stamp, input,
      items: [{ index: 0, label: 'Batch', state: 'running', attempt: 0, runId: 'run', messageId: 'message' }] })
    let calls = 0
    const cancel = spyOn(env.chat, 'cancelAssistantMessage').mockImplementation(async () => {
      calls++; if (calls === 1) throw new Error('Process exited')
      return { id: 'message', accountId, threadId: env.thread.id, role: 'assistant', status: 'failed', orderIndex: 1, parts: [], createdAt: stamp, updatedAt: stamp }
    })
    try {
      await expect(env.newQueue().update(accountId, projectId, 'cancel_queue', 'cancel')).rejects.toThrow('Process exited')
      expect(await env.series.findStudioOperation(accountId, 'cancel_queue')).toMatchObject({ state: 'cancelled', cancellationPending: true })
      await env.newQueue().reconcile()
      expect(calls).toBe(2)
      expect((await env.series.findStudioOperation(accountId, 'cancel_queue'))?.cancellationPending).toBeUndefined()
      expect(await env.batches.list(accountId, projectId)).toHaveLength(0)
    } finally { cancel.mockRestore() }
  })
})

test('one import prepares drafts across a worker restart and creates episodes only after explicit confirmation', async () => {
  const env = await setup(), queue = env.newQueue()
  const send = spyOn(env.chat, 'createMessage')
  const op = await queue.create(accountId, userId, projectId, { kind: 'import', autoBreakdown: true,
    threadId: env.thread.id, clientOperationId: 'combined-import', labels: [], segments: [source(1, 2), source(3, 1)],
    plan: { episodeSeconds: 180, instructions: '按场次分集，保留原文。' } }, 'zh-Hans')
  await waitFor(async () => { await env.newQueue().reconcile(); return (await env.series.findStudioOperation(accountId, op.id))?.state === 'succeeded' })
  expect((await env.workbench.overview(accountId, projectId)).episodeCount).toBe(0)
  expect((await env.batches.list(accountId, projectId)).every(batch => batch.status === 'ready')).toBe(true)
  const calls = send.mock.calls.map(call => call[3])
  expect(calls.map(call => call.chainKey)).toEqual(['writing.episode_plan', 'writing.episode_plan'])
  expect(calls[0]!.runIntent).toMatchObject({ mode: 'plan_episodes', instructions: '按场次分集，保留原文。' })
  expect(new Set(calls.map(call => call.clientMessageId)).size).toBe(2)
  for (const batch of await env.batches.list(accountId, projectId)) {
    await expect(env.apply(batch)).rejects.toMatchObject({ code: 'STUDIO_SPLIT_CONFIRMATION_REQUIRED' })
    const preview = await env.workbench.previewConfirmation(accountId, projectId, batch.id)
    await env.workbench.confirmSplit(accountId, userId, projectId, batch.id, { expectedVersion: preview.version, fingerprint: preview.fingerprint })
  }
  expect((await env.workbench.overview(accountId, projectId)).episodeCount).toBe(3)
  expect(send.mock.calls).toHaveLength(2)
})

test('pausing a combined import completes the current batch but preserves the next source', async () => {
  const env = await setup(), batch = await env.normalized(2), stamp = timestamp()
  const record = { id: 'combined-paused', accountId, userId, projectId, threadId: env.thread.id, locale: 'zh-Hans' as const,
    kind: 'import' as const, state: 'paused' as const, revision: 1, createdAt: stamp, updatedAt: stamp,
    input: { clientOperationId: 'combined-paused', threadId: env.thread.id, kind: 'import' as const, autoBreakdown: true,
      labels: ['First', 'Second'], segments: [source(1, 2), source(3, 1)], plan: { episodeSeconds: 180 } },
    items: [{ index: 0, batchId: batch.id, label: 'First', state: 'queued' as const, phase: 'breakdown' as const, attempt: 0, contentVersion: batch.document.version },
      { index: 1, label: 'Second', state: 'queued' as const, attempt: 0 }] }
  await env.series.saveStudioOperation(record)
  await waitFor(async () => { await env.newQueue().reconcile(); return (await env.series.findStudioOperation(accountId, record.id))?.items[0]?.state === 'succeeded' })
  expect((await env.series.findStudioOperation(accountId, record.id))?.state).toBe('paused')
  expect((await env.batches.list(accountId, projectId))).toHaveLength(1)
  expect((await env.workbench.overview(accountId, projectId)).episodeCount).toBe(2)
  await env.newQueue().update(accountId, projectId, record.id, 'resume')
  await waitFor(async () => { await env.newQueue().reconcile(); return (await env.series.findStudioOperation(accountId, record.id))?.state === 'succeeded' })
  expect((await env.workbench.overview(accountId, projectId)).episodeCount).toBe(3)
})

test('confirmed splitting rules survive more than one page of processing messages', async () => {
  const env = await setup(), stamp = timestamp()
  const create = (id: string, parts: Parameters<typeof env.chatRepository.createMessage>[0]['parts'], status: 'sent' | 'failed' = 'sent') => env.chatRepository.createMessage({
    accountId, threadId: env.thread.id, id, parts, status, role: 'assistant', timestamp: stamp })
  const first = await create('rules1', [{ type: 'split_rules', instructions: '以 *** 为分集标记' }])
  for (let i = 0; i < 30; i++) await create(`progress${i}`, [{ type: 'text', text: '分集完成' }])
  await create('failed-rules', [{ type: 'split_rules', instructions: '不应采用' }], 'failed')
  const page = await env.chat.listMessages(accountId, env.thread.id, { limit: 2 })
  expect(page.items.some(message => message.id === first.id)).toBe(false)
  expect(page.splitRules?.instructions).toBe('以 *** 为分集标记')
  const reset = await create('rules2', [{ type: 'split_rules', instructions: '' }])
  expect((await env.chat.listMessages(accountId, env.thread.id, { limit: 2 })).splitRules?.instructions).toBe('')
  expect((await env.chatRepository.findLatestSplitRules({ accountId, threadId: env.thread.id, beforeOrder: reset.orderIndex }))?.id).toBe(first.id)
  expect(await env.chatRepository.findLatestSplitRules({ accountId: 'other', threadId: env.thread.id })).toBeUndefined()
})


test('redo saves a distinct draft even when only rules changed, and rejects obsolete confirmation', async () => {
  const env = await setup(), initial = await env.normalized(2)
  const save = (instruction: string) => env.documents.saveFromRun({ accountId, scope: { type: 'project', id: projectId },
    source: { messageId: crypto.randomUUID(), chainKey: 'writing.episode_plan' }, target: { docType: 'script_batch', batchId: initial.id },
    content: initial.document.content, batchMetadata: { outline: initial.outline, summary: { ...initial.summary!, reviewRequired: true, changeSummary: instruction, splittingRules: instruction } } })
  await save('保持当前边界')
  const first = await env.workbench.previewConfirmation(accountId, projectId, initial.id)
  await save('按场次分集，仍保留当前边界')
  const second = await env.workbench.previewConfirmation(accountId, projectId, initial.id)
  expect(second.version).toBe(first.version + 1)
  await expect(env.workbench.confirmSplit(accountId, userId, projectId, initial.id, { expectedVersion: first.version, fingerprint: first.fingerprint })).rejects.toMatchObject({ code: 'STUDIO_SPLIT_STALE' })
  await Promise.all([1, 2].map(() => env.workbench.confirmSplit(accountId, userId, projectId, initial.id, { expectedVersion: second.version, fingerprint: second.fingerprint })))
  expect(await env.episodes.listEpisodes(accountId, projectId)).toHaveLength(2)
  expect(env.canvases.size).toBe(2)
})

test('confirming a longer earlier draft previews downstream renumbering and preserves production identities and other draft versions', async () => {
  const env = await setup(), first = await env.normalized(2), middle = await env.normalized(2), last = await env.normalized(2)
  await env.apply(last)
  const before = await env.episodes.listEpisodes(accountId, projectId)
  await env.documents.saveFromRun({ accountId, scope: { type: 'project', id: projectId }, source: { messageId: 'longer', chainKey: 'writing.episode_plan' },
    target: { docType: 'script_batch', batchId: first.id }, content: source(1, 3), batchMetadata: { summary: { ...summary(1, 3), reviewRequired: true }, outline: first.outline } })
  const preview = await env.workbench.previewConfirmation(accountId, projectId, first.id)
  expect(preview.batches.find(row => row.batchId === last.id)).toMatchObject({ beforeStart: 5, afterStart: 6, changesExistingEpisodes: true })
  await env.workbench.confirmSplit(accountId, userId, projectId, first.id, { expectedVersion: preview.version, fingerprint: preview.fingerprint })
  const after = (await env.episodes.listEpisodes(accountId, projectId)).filter(episode => episode.scriptBatchId === last.id)
  expect(after.map(episode => [episode.id, episode.workflowId])).toEqual(before.map(episode => [episode.id, episode.workflowId]))
  expect(after.map(episode => episode.episodeNumber)).toEqual([6, 7])
  expect((await env.batches.get(accountId, middle.id)).document.version).toBe(middle.document.version)
  const middlePreview = await env.workbench.previewConfirmation(accountId, projectId, middle.id)
  await env.workbench.confirmSplit(accountId, userId, projectId, middle.id, { expectedVersion: middlePreview.version, fingerprint: middlePreview.fingerprint })
  expect((await env.episodes.listEpisodes(accountId, projectId)).map(episode => episode.episodeNumber)).toEqual([1, 2, 3, 4, 5, 6, 7])
})

test('a failed redo preserves the preceding valid draft and still allows its confirmation', async () => {
  const env = await setup(), initial = await env.normalized(2)
  await env.documents.saveFromRun({ accountId, scope: { type: 'project', id: projectId },
    source: { messageId: 'valid-draft', chainKey: 'writing.episode_plan' }, target: { docType: 'script_batch', batchId: initial.id },
    content: initial.document.content, batchMetadata: { outline: initial.outline, summary: { ...initial.summary!, reviewRequired: true, changeSummary: '保留两集', splittingRules: '' } } })
  const valid = await env.batches.get(accountId, initial.id)
  env.fail(true)
  const queue = env.newQueue()
  const op = await queue.create(accountId, userId, projectId, { kind: 'normalize', threadId: env.thread.id, clientOperationId: 'failed-redo', batchIds: [initial.id], plan: { episodeSeconds: 180, revisionInstruction: '合并为一集' } }, 'zh-Hans')
  await waitFor(async () => { await queue.reconcile(); return (await env.series.findStudioOperation(accountId, op.id))?.state === 'failed' })
  const after = await env.batches.get(accountId, initial.id)
  expect(after.document).toEqual(valid.document)
  expect(after.status).toBe('ready')
  const preview = await env.workbench.previewConfirmation(accountId, projectId, initial.id)
  expect(preview.canApply).toBe(true)
  await env.workbench.confirmSplit(accountId, userId, projectId, initial.id, { expectedVersion: valid.document.version, fingerprint: preview.fingerprint })
  expect(await env.episodes.listEpisodes(accountId, projectId)).toHaveLength(2)
})


test('workbench imports three authoritative bodies; preview and confirmation create exactly three episodes despite six headings', async () => {
  const bodies = ['一', '二', '三'].map((n, index) => `《夏末长信》\n\n第${n}集\n\n林岚：第${index + 1}次见面。\n`)
  const env = await setup({ export: async (_account, scriptId, from, to = from) => ({ kind: 'episodes' as const, scriptId, from, to, title: '夏末长信',
    content: bodies.join('\n'), episodes: bodies.map((content, index) => ({ number: index + 1, title: `第 ${index + 1} 集`, content,
      episodeId: `source_ep_${index}`, documentId: `source_doc_${index}`, documentVersion: 7 })) }) })
  const batch = await env.batches.create(accountId, userId, projectId, { source: { kind: 'script', scriptId: 'script', from: 1, to: 3 } })
  expect(batch.summary?.splitPlan?.segments).toHaveLength(3)
  expect(batch.importSnapshot?.episodes[0]).toMatchObject({ episodeId: 'source_ep_0', documentId: 'source_doc_0', documentVersion: 7 })
  expect(splitByEpisodeMarkers(batch.document.content)).toHaveLength(6)
  const preview = await env.workbench.previewConfirmation(accountId, projectId, batch.id)
  expect(preview).toMatchObject({ canApply: true, episodeCount: 3 })
  await env.workbench.confirmSplit(accountId, userId, projectId, batch.id, { expectedVersion: preview.version, fingerprint: preview.fingerprint })
  const episodes = (await env.series.listEpisodes(accountId, projectId)).sort((a, b) => a.episodeNumber - b.episodeNumber)
  expect(episodes).toHaveLength(3)
  for (const [index, episode] of episodes.entries()) {
    const doc = await env.series.findDocument(accountId, { type: 'project', id: projectId }, 'episode_script', episode.id)
    expect(doc?.content).toContain(bodies[index]!)
  }
  expect((await env.batches.get(accountId, batch.id)).importSnapshot).toEqual(batch.importSnapshot)
})
