/** 分集范围投影与连写估价文案测试，移植自 mina `features/screenwriting/domain/episode-scope.spec.ts` 并覆盖 Hua 视图推导。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import { createFakeChains, chainDefinitions, ChainRegistry } from '@hua/chains'
import { createFakeDocuments } from '@hua/documents'
import type { CanvasId } from '@hua/ids'
import { createFakePlaybooks, type AutoWriteQuote, type MethodDefinition, type QuoteId, type RequestId, type ScriptId, type StageId, type StepId } from '@hua/playbooks'
import { describe, expect, it } from 'vitest'
import {
  autoWriteReach,
  buildEpisodeScope,
  deriveStageEpisodeScope,
  episodeProgressState,
  episodeScopeMeter,
  formatAutoWriteCost,
} from '../src/client/index.ts'
import { createTranslator, SAMPLE_METHOD_DEF, stageId, stepId } from './workbench.client.ts'

describe('episodeScope projection', () => {
  it('whole-work stages and episode-less scripts have no scope to show', () => {
    expect(buildEpisodeScope({ totalEpisodes: 40 })).toBeUndefined()
    expect(buildEpisodeScope({ batchSize: 5, totalEpisodes: 0 })).toBeUndefined()
  })

  it('the cursor episode is written while earlier ones read as adopted, auto-adopted ones as awaiting review', () => {
    const scope = buildEpisodeScope({
      batchSize: 5,
      cursorFrom: 6,
      cursorTo: 6,
      status: 'running',
      totalEpisodes: 40,
      review: new Set([4, 5]),
      stale: new Set([2]),
    })!
    expect(scope.current).toEqual({ from: 6, to: 6 })
    expect(scope.defaultRun).toBe(5)
    expect(scope.completedEpisodes).toBe(5)
    expect(episodeProgressState(scope, 3)).toBe('adopted')
    expect(episodeProgressState(scope, 5)).toBe('review')
    expect(episodeProgressState(scope, 6)).toBe('writing')
    expect(episodeProgressState(scope, 7)).toBe('pending')
    expect(scope.episodes[1]?.stale).toBe(true)
    expect(episodeScopeMeter(scope)).toEqual({ completed: 13, current: 3 })
  })

  it('a draft waiting for the author reads as confirm and respects explicit out-of-order adopted sets', () => {
    const legacy = buildEpisodeScope({
      batchSize: 5,
      cursorFrom: 6,
      cursorTo: 8,
      status: 'awaiting_checkpoint',
      totalEpisodes: 10,
    })!
    expect([6, 7, 8].map(number => episodeProgressState(legacy, number))).toEqual(['confirm', 'confirm', 'confirm'])
    expect(episodeProgressState(legacy, 9)).toBe('pending')

    const outOfOrder = buildEpisodeScope({
      batchSize: 2,
      cursorFrom: 1,
      status: 'awaiting_checkpoint',
      totalEpisodes: 4,
      adopted: new Set([3]),
    })!
    expect(outOfOrder.completedEpisodes).toBe(1)
    expect(episodeProgressState(outOfOrder, 1)).toBe('confirm')
    expect(episodeProgressState(outOfOrder, 2)).toBe('pending')
    expect(episodeProgressState(outOfOrder, 3)).toBe('adopted')
  })

  it('a finished stage has nothing in progress and a stage invalidated by recovery shows nothing adopted', () => {
    const done = buildEpisodeScope({ batchSize: 5, cursorFrom: 36, status: 'stage_done', totalEpisodes: 40 })!
    expect(done.current).toBeUndefined()
    expect(done.completedEpisodes).toBe(40)
    expect(episodeScopeMeter(done)).toEqual({ completed: 100, current: 0 })

    const rebase = buildEpisodeScope({
      batchSize: 5,
      cursorFrom: 36,
      status: 'needs_rebase',
      totalEpisodes: 40,
      adopted: new Set([1]),
    })!
    expect(rebase.completedEpisodes).toBe(0)
    expect(rebase.episodes.every(item => item.state === 'pending')).toBe(true)
  })

  it('auto-write reach counts the cursor episode and stops at the last episode', () => {
    expect(autoWriteReach({ count: 5, cursorFrom: 6, step: 2, totalEpisodes: 40, totalSteps: 3 })).toEqual({
      toEpisode: 10,
      generations: 2 + 4 * 3,
    })
    expect(autoWriteReach({ count: 20, cursorFrom: 38, step: 1, totalEpisodes: 40, totalSteps: 2 })).toEqual({
      toEpisode: 40,
      generations: 6,
    })
  })

  it('derives upstream waiting episodes for episodic.follows stages and formats priced and unpriced quotes safely', () => {
    const documents = createFakeDocuments()
    const unused = (): never => { throw new Error('unused') }
    const registry = new ChainRegistry(chainDefinitions.map(({ key }) => ({
      key,
      execute: async () => ({
        status: 'succeeded' as const,
        usage: { currency: 'CNY', amount: 0.1, metrics: { calls: 1 } },
        diagnostics: [],
        candidate: { chain: 'screenplay' as const, content: 'draft', basisRefs: [] },
      }),
      protocols: { en: { system: key, output: 'out' }, 'zh-Hans': { system: key, output: '输出' } },
    })))
    const { chains, playbooks: privileged } = createFakeChains({
      registry,
      canAccess: () => true,
      quote: () => ({ currency: 'CNY', amount: 0.1, metrics: { calls: 1 } }),
      approved: () => true,
      targets: {
        documents,
        storyAssets: { get: unused, manifest: unused, upsert: unused },
        styleProfiles: { read: unused, save: unused },
        insertPlan: unused,
        generation: { spec: unused },
        resolveBinding: unused,
      },
    })
    const playbooks = createFakePlaybooks({
      documents,
      canAccess: () => true,
      chains,
      playbookChains: privileged,
      approved: () => true,
      origin: () => ({ author: 'person' }),
    })
    const beatsStage = brandString<StageId>('beats')
    const beatsStep = brandString<StepId>('beats-step')
    const scriptStage = brandString<StageId>('script')
    const scriptStep = brandString<StepId>('script-step')
    const episodicFollowsMethod: MethodDefinition = {
      name: '两阶分集',
      formatVersion: 1,
      language: 'zh-Hans',
      delivery: { stageId: scriptStage, stepId: scriptStep },
      stages: [{
        id: beatsStage,
        title: '分集细纲',
        episodic: { batchSize: 2, resumeStep: beatsStep, continuity: 1 },
        steps: [{ id: beatsStep, title: '细纲', instruction: '写本集细纲。', scope: 'episode', context: [{ kind: 'source' }] }],
      }, {
        id: scriptStage,
        title: '分集剧本',
        episodic: { batchSize: 2, resumeStep: scriptStep, continuity: 1, follows: beatsStage },
        steps: [{ id: scriptStep, title: '剧本', instruction: '写本集剧本。', scope: 'episode', context: [{ kind: 'follows_delivery', stageId: beatsStage }] }],
      }],
    }
    const scope = { kind: 'canvas', id: brandString<CanvasId>('canvas-1') } as const
    const published = playbooks.publish(scope, episodicFollowsMethod)
    const initial = playbooks.createFromText(scope, {
      methodId: published.id,
      title: '迷雾灯塔',
      text: '海雾散去。',
      requestId: brandString<RequestId>('req-follow-1'),
    }, 'person')
    const created = playbooks.update({ scriptId: initial.id, expectedRevision: initial.revision }, {
      kind: 'setEpisodeCount',
      count: 4,
      confirmed: false,
    })

    const reviewed = deriveStageEpisodeScope({
      ...created, stages: created.stages.map(item => item.stageId === beatsStage
        ? { ...item, completed: item.total, episodes: ['done', 'redo', 'done', 'done'] } : item),
    }, beatsStage)!
    expect(reviewed.scope.current).toBeUndefined()
    expect(reviewed.scope.episodes[1]).toMatchObject({ state: 'adopted', stale: true })
    expect(reviewed.scope.completedEpisodes).toBe(4)

    const derived = deriveStageEpisodeScope(created, scriptStage)!
    expect(derived.scope.totalEpisodes).toBe(4)
    expect(derived.waiting?.title).toBe('分集细纲')
    expect([...(derived.waiting?.episodes ?? [])]).toEqual([1, 2, 3, 4])

    const zhT = createTranslator('zh')
    const enT = createTranslator('en')
    const sampleInitial = playbooks.createFromText(scope, {
      methodId: playbooks.publish(scope, SAMPLE_METHOD_DEF).id,
      title: '短片',
      text: '海边。',
      requestId: brandString<RequestId>('req-sample-1'),
    }, 'person')
    const sampleScript = playbooks.update({ scriptId: sampleInitial.id, expectedRevision: sampleInitial.revision }, {
      kind: 'setEpisodeCount',
      count: 3,
      confirmed: false,
    })
    const baseQuote: AutoWriteQuote = {
      id: brandString<QuoteId>('q-1'),
      request: { scriptId: brandString<ScriptId>('s-1'), expectedRevision: 1, stageId, toEpisode: 3 },
      fromEpisode: 1,
      toEpisode: 3,
      episodeCount: 3,
      stepCount: 3,
      firstStep: playbooks.estimate({
        scriptId: sampleScript.id,
        expectedRevision: sampleScript.revision,
        stageId,
        stepId,
        episode: 1,
      }),
      ceiling: { currency: 'CNY', amount: 0.35, metrics: { episodes: 3, steps: 3 } },
      requestDigest: 'digest',
    }
    expect(formatAutoWriteCost(baseQuote, zhT)).toBe('预计不超过 ¥0.35')
    expect(formatAutoWriteCost(baseQuote, enT)).toBe('Estimated up to ¥0.35')

    const unpricedQuote: AutoWriteQuote = {
      ...baseQuote,
      ceiling: { currency: 'UNPRICED', amount: 0, metrics: { episodes: 3, steps: 3 } },
    }
    expect(formatAutoWriteCost({ ...unpricedQuote, ceilings: [
      { currency: 'CNY', amount: 0.8172, metrics: { steps: 2 } },
      { currency: 'USD', amount: 0.001, metrics: { steps: 1 } },
    ] }, zhT)).toBe('预计不超过 ¥0.82 + 不足 $0.01')
    expect(formatAutoWriteCost(unpricedQuote, zhT)).toBe('未设单价')
    expect(formatAutoWriteCost(unpricedQuote, enT)).toBe('No unit price')
    expect(formatAutoWriteCost(unpricedQuote, zhT)).not.toContain('UNPRICED')
    expect(formatAutoWriteCost(unpricedQuote, zhT)).not.toContain('免费')
  })
})
