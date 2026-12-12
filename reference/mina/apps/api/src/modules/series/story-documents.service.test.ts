import { describe, expect, spyOn, test } from 'bun:test'
import { FakeProjectRepository } from '../../test/doubles/projects/fake-project.repository'
import { FakeSeriesRepository } from '../../test/doubles/series/fake-series.repository'
import { FakeWorkflowDefinitionRepository } from '../../test/doubles/workflows/fake-workflow-definition.repository'
import { ScriptBatchesService } from './script-batches.service'
import { StoryDocumentsService, type SaveDocumentFromRunInput } from './story-documents.service'

const accountId = 'account_1'
const scope = { id: 'project_1', type: 'project' as const }
const original = '第一集\n△门开了。\n林：你好。\n\n△天亮了。'
const updated = original.replace('你好。', '请进。')
const setup = async () => {
  const workflows = new FakeWorkflowDefinitionRepository()
  const projects = new FakeProjectRepository(workflows)
  const series = new FakeSeriesRepository()
  await projects.create({ accountId, id: scope.id, name: 'Series', timestamp: new Date().toISOString(), workflowIds: [] })
  const batches = new ScriptBatchesService(series, projects)
  const documents = new StoryDocumentsService(series, projects, workflows, batches)
  const batch = await batches.create(accountId, 'user_1', scope.id, { content: original, label: '第一批' })
  const input: SaveDocumentFromRunInput = {
    accountId, content: updated, scope,
    source: { chainKey: 'writing.screenplay', messageId: 'message_ai_1', runId: 'run_1' },
    target: { baseVersion: 1, batchId: batch.id, docType: 'script_batch' },
  }
  return { batch, batches, documents, input, series }
}

describe('automatic AI document commits', () => {
  test('archives the source and keeps a durable receipt for retries after a rollback', async () => {
    const { batch, documents, input, series } = await setup()
    const result = await documents.saveFromRun(input)
    expect(result).toMatchObject({ kind: 'committed', fromVersion: 1, toVersion: 2, document: { content: updated } })
    expect((await series.findVersion(accountId, batch.document.id, 1))?.content).toBe(original)
    expect((await series.findProposalBySourceMessage(accountId, 'message_ai_1'))?.status).toBe('applied')
    expect(await documents.saveFromRun(input)).toMatchObject({ kind: 'committed', fromVersion: 1, toVersion: 2 })
    await documents.restoreVersion(accountId, batch.document.id, 1, 2)
    expect(await documents.saveFromRun(input)).toMatchObject({ kind: 'committed', fromVersion: 1, toVersion: 2, document: { content: original, version: 3 } })
    expect((await series.findDocument(accountId, scope, 'master_script'))?.content).toBe(original)
  })

  test('a no-op normalization updates episode structure without creating duplicate text versions', async () => {
    const { batch, batches, documents, input } = await setup()
    const result = await documents.saveFromRun({ ...input, content: original, batchMetadata: {
      outline: [{ anchor: '第一集', level: 'episode', title: '相逢' }],
      summary: { continuityNotes: [], episodes: [{ episodeNumber: 1, synopsis: '两人相逢。', title: '相逢' }], storySummary: '相逢。' },
    } })
    expect(result).toMatchObject({ kind: 'committed', fromVersion: 1, toVersion: 1, stats: { hunkCount: 0 } })
    expect(await batches.get(accountId, batch.id)).toMatchObject({ status: 'ready', outline: [{ anchor: '第一集' }], summary: { episodes: [{ episodeNumber: 1 }] } })
  })

  test('merges a concurrent human edit outside the AI selected passage', async () => {
    const { batch, documents, input, series } = await setup()
    const start = original.indexOf('你好。')
    await documents.saveDocument(accountId, batch.document.id, { content: original.replace('天亮', '下雨'), expectedVersion: 1 })
    const result = await documents.saveFromRun({ ...input, content: '请进。', target: { ...input.target, selection: { start, end: start + 3, version: 1 } } })
    expect(result).toMatchObject({ kind: 'committed', fromVersion: 2, toVersion: 3, document: { content: updated.replace('天亮', '下雨'), changeKind: 'merge' } })
    expect((await series.findVersion(accountId, batch.document.id, 2))?.content).toBe(original.replace('天亮', '下雨'))
  })

  test('overlapping edits keep the human text and expose the AI result for recovery', async () => {
    const { batch, documents, input } = await setup()
    const human = original.replace('你好。', '再见。')
    await documents.saveDocument(accountId, batch.document.id, { content: human, expectedVersion: 1 })
    expect(await documents.saveFromRun(input)).toMatchObject({ kind: 'proposal', document: { content: human, version: 2 }, proposal: { status: 'conflict', proposedContent: updated } })
  })

  test('retries a version race at the atomic commit without losing intervening edits', async () => {
    const { batch, documents, input } = await setup()
    const apply = FakeSeriesRepository.prototype.applyProposalContent
    const spy = spyOn(FakeSeriesRepository.prototype, 'applyProposalContent').mockImplementationOnce(async function (this: FakeSeriesRepository, args) {
      await this.replaceContent({ accountId, documentId: batch.document.id, content: original.replace('天亮', '下雨'), expectedVersion: 1, revisionId: 'concurrent_revision', timestamp: new Date().toISOString() })
      return apply.call(this, args)
    })
    try {
      expect(await documents.saveFromRun(input)).toMatchObject({ kind: 'committed', fromVersion: 2, toVersion: 3, document: { content: updated.replace('天亮', '下雨') } })
    } finally { spy.mockRestore() }
  })

  test('rolls back an interrupted batch projection and retries the complete atomic write', async () => {
    const { batch, batches, documents, input } = await setup()
    const spy = spyOn(ScriptBatchesService.prototype, 'recordNormalizedOutput').mockRejectedValueOnce(new Error('Projection unavailable'))
    try {
      await expect(documents.saveFromRun(input)).rejects.toThrow('Projection unavailable')
      expect((await batches.get(accountId, batch.id)).document.version).toBe(1)
      expect(await documents.saveFromRun(input)).toMatchObject({ kind: 'committed', fromVersion: 1, toVersion: 2 })
      expect((await batches.get(accountId, batch.id)).document.version).toBe(2)
    } finally { spy.mockRestore() }
  })

  test('automatically saves episode text revisions and restores any earlier version', async () => {
    const { documents, input, series } = await setup()
    await series.createEpisode({ accountId, episodeNumber: 1, id: 'episode_1', projectId: scope.id, timestamp: new Date().toISOString(), title: '相逢', workflowId: 'workflow_1' })
    const episodeInput: SaveDocumentFromRunInput = { ...input, content: original, source: { chainKey: 'writing.screenplay', messageId: 'episode_message_1' }, target: { docType: 'episode_script', episodeId: 'episode_1' } }
    const first = await documents.saveFromRun(episodeInput)
    const second = await documents.saveFromRun({ ...episodeInput, content: updated, source: { chainKey: 'writing.screenplay', messageId: 'episode_message_2' }, target: { ...episodeInput.target, baseVersion: 1 } })
    expect(second).toMatchObject({ kind: 'committed', fromVersion: 1, toVersion: 2 })
    expect(await documents.restoreVersion(accountId, first.document.id, 1, 2)).toMatchObject({ content: original, version: 3, changeKind: 'restore' })
    expect((await series.findVersion(accountId, first.document.id, 2))?.content).toBe(updated)
    expect(await documents.saveFromRun(episodeInput)).toMatchObject({ kind: 'committed', fromVersion: 0, toVersion: 1, document: { version: 3, content: original } })
  })
})

describe('storyboard shot identity', () => {
  const storyboardText = [
    '#shot 1 [sh_a1b2]',
    'duration: 12s',
    '---',
    '悬崖边缘。',
    '',
    '#shot 2 [sh_c3d4]',
    'duration: 8s',
    '---',
    '下方的沙滩。',
  ].join('\n')

  const setupStoryboard = async () => {
    const { documents } = await setup()
    const document = await documents.createDocument(accountId, 'user_1', {
      content: storyboardText,
      docType: 'storyboard',
      format: 'storyboard',
      scope,
      title: '本集分镜表',
    })
    return { document, documents }
  }

  test('restores a shot id a hand edit deleted, so the video binding survives', async () => {
    const { document, documents } = await setupStoryboard()

    const saved = await documents.saveDocument(accountId, document.id, {
      content: storyboardText.replace('#shot 2 [sh_c3d4]', '#shot 2'),
      expectedVersion: document.version,
    })

    expect(saved.content).toContain('[sh_c3d4]')
    expect(saved.content).toContain('下方的沙滩。')
  })

  test('gives a copied block its own id instead of leaving two shots claiming one', async () => {
    const { document, documents } = await setupStoryboard()

    const saved = await documents.saveDocument(accountId, document.id, {
      content: `${storyboardText}\n\n#shot 3 [sh_a1b2]\nduration: 4s\n---\n重复的一镜。`,
      expectedVersion: document.version,
    })

    const ids = [...saved.content.matchAll(/\[(sh_[a-z0-9]{4,8})\]/g)].map((match) => match[1])
    expect(new Set(ids).size).toBe(3)
    expect(ids.slice(0, 2)).toEqual(['sh_a1b2', 'sh_c3d4'])
  })

  test('leaves the rest of a hand edit exactly as written', async () => {
    const { document, documents } = await setupStoryboard()

    const edited = storyboardText.replace('下方的沙滩。', '下方的沙滩，浪很大。')
    const saved = await documents.saveDocument(accountId, document.id, {
      content: edited,
      expectedVersion: document.version,
    })

    expect(saved.content).toBe(edited)
  })

  test('confirms a storyboard whose durations are written loosely', async () => {
    const { document, documents } = await setupStoryboard()

    const saved = await documents.saveDocument(accountId, document.id, {
      content: storyboardText.replace('duration: 12s', 'duration: 12 秒'),
      expectedVersion: document.version,
    })
    expect(saved.content).toContain('duration: 12 秒')
    await expect(documents.finalizeDocument(accountId, document.id)).resolves.toBeDefined()
  })

  test('refuses to confirm text in which no shot can be read', async () => {
    const { document, documents } = await setupStoryboard()
    await documents.saveDocument(accountId, document.id, { content: 'just some notes, no shots', expectedVersion: document.version })
    await expect(documents.finalizeDocument(accountId, document.id)).rejects.toMatchObject({
      code: 'STORYBOARD_PROTOCOL_INVALID',
    })
  })
})
