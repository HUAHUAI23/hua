import { describe, expect, test } from 'bun:test'

import { FakeProjectRepository } from '../../test/doubles/projects/fake-project.repository'
import { FakeSeriesRepository } from '../../test/doubles/series/fake-series.repository'
import { FakeWorkflowDefinitionRepository } from '../../test/doubles/workflows/fake-workflow-definition.repository'
import { ScriptBatchesService } from './script-batches.service'
import type { ScriptExportReader } from './script-batches.service'
import { StoryDocumentsService } from './story-documents.service'
import { createSplitPlan } from './script-split-plan'

const timestamp = new Date().toISOString()

const setup = async (reader?: ScriptExportReader) => {
  const workflows = new FakeWorkflowDefinitionRepository()
  const projects = new FakeProjectRepository(workflows)
  const series = new FakeSeriesRepository()
  await projects.create({
    accountId: 'account_1',
    id: 'project_1',
    name: 'Series',
    timestamp,
    workflowIds: [],
  })
  const batches = new ScriptBatchesService(series, projects, reader)
  const documents = new StoryDocumentsService(series, projects, workflows, batches)
  return { batches, documents, series }
}

describe('ScriptBatchesService', () => {
  test('a normalized batch reserves its episode numbers so the next batch continues after it', async () => {
    const { batches } = await setup()
    const first = await batches.create('account_1', 'user_1', 'project_1', {
      content: '第1集\n一。\n第2集\n二。\n第3集\n三。',
      label: '第一批剧本',
    })
    await batches.recordNormalizedOutput({
      accountId: 'account_1',
      batchId: first.id,
      summary: {
        continuityNotes: [],
        episodes: [1, 2, 3].map((episodeNumber) => ({
          episodeNumber,
          synopsis: `第 ${episodeNumber} 集剧情。`,
          title: `第 ${episodeNumber} 集`,
        })),
        storySummary: '前三集。',
      },
    })
    expect((await batches.get('account_1', first.id)).endEpisodeNumber).toBe(3)

    const second = await batches.create('account_1', 'user_1', 'project_1', {
      content: '第4集\n四。',
      label: '第二批剧本',
    })
    expect(second.startEpisodeNumber).toBe(4)
  })

  test('a failed normalization is recorded without disturbing a batch that already succeeded', async () => {
    const { batches } = await setup()
    const batch = await batches.create('account_1', 'user_1', 'project_1', {
      content: '第1集\n一。',
      label: '第一批剧本',
    })
    await batches.markNormalizationFailed('account_1', batch.id)
    expect((await batches.get('account_1', batch.id)).status).toBe('failed')

    await batches.recordNormalizedOutput({ accountId: 'account_1', batchId: batch.id })
    expect((await batches.get('account_1', batch.id)).status).toBe('ready')

    await batches.markNormalizationFailed('account_1', batch.id)
    expect((await batches.get('account_1', batch.id)).status).toBe('ready')
  })

  test('builds the read-only master projection from normalized batches', async () => {
    const { batches, series } = await setup()
    const first = await batches.create('account_1', 'user_1', 'project_1', {
      content: '第1集\n第一批。',
      label: '第一批剧本',
    })
    await batches.recordNormalizedOutput({
      accountId: 'account_1',
      batchId: first.id,
      outline: [{ anchor: '第1集', level: 'episode', title: '开端' }],
      summary: {
        continuityNotes: ['主角拿到钥匙'],
        episodes: [{ episodeNumber: 1, synopsis: '主角启程。', title: '开端' }],
        storySummary: '主角拿到钥匙并启程。',
      },
    })

    const master = await series.findDocument(
      'account_1',
      { id: 'project_1', type: 'project' },
      'master_script',
    )
    expect(master?.content).toBe('第1集\n第一批。')
    expect((await batches.get('account_1', first.id)).status).toBe('ready')

    const ready = await batches.get('account_1', first.id)
    await series.replaceContent({
      accountId: 'account_1',
      content: '',
      documentId: ready.document.id,
      expectedVersion: ready.document.version,
      revisionId: 'revision_empty',
      timestamp,
    })
    await batches.recordManualEdit('account_1', first.id)
    expect((await series.findDocument(
      'account_1',
      { id: 'project_1', type: 'project' },
      'master_script',
    ))?.content).toBe('')
  })

  test('a normalized batch carries continuity forward before it is broken down', async () => {
    const { batches } = await setup()
    const first = await batches.create('account_1', 'user_1', 'project_1', {
      content: '第1集\n第一批完整正文。',
      label: '第一批剧本',
    })
    await batches.recordNormalizedOutput({
      accountId: 'account_1',
      batchId: first.id,
      summary: {
        continuityNotes: ['钥匙仍在阿青手里'],
        episodes: [{ episodeNumber: 1, synopsis: '阿青取得钥匙。', title: '钥匙' }],
        storySummary: '阿青取得钥匙。',
      },
    })
    // Still 'ready', never locked: this is every batch after the first
    // in one auto-split import.
    expect((await batches.get('account_1', first.id)).status).toBe('ready')
    const second = await batches.create('account_1', 'user_1', 'project_1', {
      content: '第二批原文。',
      label: '第二批剧本',
    })

    const context = await batches.previousBatchContext('account_1', second.id, 'zh-Hans')
    expect(context).toContain('阿青取得钥匙。')
    expect(context).toContain('钥匙仍在阿青手里')
    expect(context).not.toContain('第一批完整正文')
  })

  test('locks a broken-down batch and exposes only its summary to later batches', async () => {
    const { batches, documents } = await setup()
    const first = await batches.create('account_1', 'user_1', 'project_1', {
      content: '第1集\n第一批完整正文。',
      label: '第一批剧本',
    })
    await batches.recordNormalizedOutput({
      accountId: 'account_1',
      batchId: first.id,
      summary: {
        continuityNotes: ['钥匙仍在阿青手里'],
        episodes: [{ episodeNumber: 1, synopsis: '阿青取得钥匙。', title: '钥匙' }],
        storySummary: '阿青取得钥匙。',
      },
    })
    await batches.lock({ accountId: 'account_1', batchId: first.id, endEpisodeNumber: 1 })
    const second = await batches.create('account_1', 'user_1', 'project_1', {
      content: '第二批原文。',
      label: '第二批剧本',
    })

    const context = await batches.previousBatchContext('account_1', second.id, 'zh-Hans')
    expect(context).toContain('阿青取得钥匙。')
    expect(context).toContain('钥匙仍在阿青手里')
    expect(context).not.toContain('第一批完整正文')

    await expect(documents.saveDocument('account_1', first.document.id, {
      content: '不允许覆盖。',
      expectedVersion: first.document.version,
    })).rejects.toMatchObject({ code: 'SCRIPT_BATCH_LOCKED', status: 409 })
  })

  test('invalidates AI analysis after a manual edit and refuses to lock stale continuity', async () => {
    const { batches, documents } = await setup()
    const batch = await batches.create('account_1', 'user_1', 'project_1', {
      content: '第1集\n旧剧情。',
      label: '第一批剧本',
    })
    await batches.recordNormalizedOutput({
      accountId: 'account_1',
      batchId: batch.id,
      outline: [{ anchor: '第1集', level: 'episode', title: '旧标题' }],
      summary: {
        continuityNotes: ['旧状态'],
        episodes: [{ episodeNumber: 1, synopsis: '旧剧情。', title: '旧标题' }],
        storySummary: '旧剧情。',
      },
    })

    const ready = await batches.get('account_1', batch.id)
    await documents.saveDocument('account_1', ready.document.id, {
      content: '第1集\n新剧情。',
      expectedVersion: ready.document.version,
    })

    const edited = await batches.get('account_1', batch.id)
    expect(edited.outline).toEqual([])
    expect(edited.summary).toBeUndefined()
    await expect(batches.lock({
      accountId: 'account_1',
      batchId: batch.id,
      endEpisodeNumber: 1,
    })).rejects.toMatchObject({ code: 'SCRIPT_BATCH_SUMMARY_REQUIRED', status: 409 })
  })

  test('reset removes batches but keeps an empty read-only studio marker', async () => {
    const { batches, series } = await setup()
    const batch = await batches.create('account_1', 'user_1', 'project_1', { content: 'Raw.' })
    await batches.recordNormalizedOutput({ accountId: 'account_1', batchId: batch.id })
    await batches.clearProject('account_1', 'project_1')

    expect(await batches.list('account_1', 'project_1')).toEqual([])
    const master = await series.findDocument(
      'account_1',
      { id: 'project_1', type: 'project' },
      'master_script',
    )
    expect(master?.content).toBe('')
  })

  test('imports finalized screenplay ranges as isolated ready snapshots with deterministic renumbering', async () => {
    let sourceSuffix = 'original'
    const reader: ScriptExportReader = {
      async export(_accountId, scriptId, from, to = from) {
        const episodes = Array.from({ length: to - from + 1 }, (_, index) => {
          const number = from + index
          return {
            content: `# 第${number}集 · Source ${number}\n\nScene ${number} ${sourceSuffix}`,
            number,
            synopsis: `Synopsis ${number}`,
            title: `Source ${number}`,
          }
        })
        return {
          kind: 'episodes' as const,
          content: episodes.map((episode) => episode.content).join('\n'),
          episodes,
          from,
          scriptId,
          title: 'Source script',
          to,
        }
      },
    }
    const { batches } = await setup(reader)
    const first = await batches.create('account_1', 'user_1', 'project_1', {
      source: { from: 11, kind: 'script', note: 'Approved handoff', scriptId: 'script_1', to: 12 },
    })
    const second = await batches.create('account_1', 'user_1', 'project_1', {
      source: { from: 20, kind: 'script', scriptId: 'script_1', to: 21 },
    })
    expect(first).toMatchObject({
      endEpisodeNumber: 2,
      importNote: 'Approved handoff',
      importSource: 'script_workbench',
      startEpisodeNumber: 1,
      status: 'ready',
    })
    expect(first.document.content).toContain('# 第1集 · Source 11')
    expect(first.document.content).toContain('# 第2集 · Source 12')
    expect(first.summary?.episodes.map((episode) => episode.episodeNumber)).toEqual([1, 2])
    expect(second).toMatchObject({ startEpisodeNumber: 3, endEpisodeNumber: 4, status: 'ready' })
    expect(second.document.content).toContain('# 第3集 · Source 20')

    sourceSuffix = 'changed upstream'
    expect((await batches.get('account_1', first.id)).document.content).toContain('original')
    expect((await batches.get('account_1', first.id)).document.content).not.toContain('changed upstream')
  })
})


test('saving a split with a mismatched source snapshot rolls back the new document', async () => {
  const { batches, documents } = await setup()
  const source = '第1集\n林岚：走。'
  const content = '第1集\n林岚：等。'
  const batch = await batches.create('account_1', 'user_1', 'project_1', { content: source })
  const forged = createSplitPlan({ source: content, content, sourceVersion: 1, bodyStart: 0, bodyEnd: content.length,
    segments: [{ sourceStart: 0, sourceEnd: content.length, start: 0, end: content.length, headingStart: 0 }] })
  await expect(documents.saveFromRun({ accountId: 'account_1', scope: { type: 'project', id: 'project_1' }, content,
    target: { docType: 'script_batch', batchId: batch.id, baseVersion: 1 },
    source: { chainKey: 'writing.episode_plan', messageId: 'wrong-source' },
    batchMetadata: { summary: { splitPlan: forged, storySummary: '相遇。', continuityNotes: [],
      episodes: [{ episodeNumber: 1, title: '相遇', synopsis: '林岚说话。' }] } },
  })).rejects.toMatchObject({ code: 'SCRIPT_SPLIT_PLAN_STALE' })
  expect((await batches.get('account_1', batch.id)).document).toEqual(batch.document)
})
