import { describe, expect, test } from 'bun:test'
import type { WatchObservation } from '@mina/contracts/modules/production/edit-protocol'

import type { AgentTool, JobOutcome, ToolContext } from '../../agent-kernel/public/capability'
import { JOB_KINDS, type ChainOutcome, type ProductionEditingPort, type ProductionPorts } from '../studio-ports'
import { editingTools } from './editing'
import { reviewTools } from '../video-studio/tools/review'

const workspace = { projectId: 'p', episodeId: 'e', workflowId: 'w' }
const observed = (id: string, words: number): WatchObservation => ({
  id, mediaObjectId: `media_${id}`, range: [0, 9056], method: 'frames', cached: false, tokens: 9000,
  result: {
    picture: Array.from({ length: words }, (_, index) => ({ from: index, to: index + 1, place: '露天岩石矿场，黑色矿车位于前景', people: '穿白色上衣的女子', action: `视线从左侧转向右侧 ${index}`, expression: '神情平静、略显严肃', camera: '固定机位', words: undefined })),
    defects: [], usable: [{ from: 0, to: 8.5, note: '完整可用' }],
    sound: { speech: [{ from: 5.34, to: 6.81, text: undefined }], pauses: [{ from: 0, to: 5.3 }], recognized: false },
    summary: '女子站在矿车后方，镜头固定。',
  },
})

const harness = (input: { outcome: ChainOutcome; cache?: WatchObservation[]; answered?: { gateId: string; optionId?: string; text?: string } }) => {
  const delivered: string[][] = [], warnings: string[] = [], invoked: string[] = [], saved: unknown[] = []
  const editing: Pick<ProductionEditingPort, 'observations' | 'delivered'> & Record<string, unknown> = {
    resolve: async () => ({ items: [{ id: 'a', mediaObjectId: 'media_a' }], problems: [] }),
    round: async () => ({ allowed: true, used: 1, limit: 2, stopped: false }),
    record: async () => undefined,
    observations: async (_session, items) => input.cache ?? items.map(item => ({ id: item.id, mediaObjectId: item.mediaObjectId, error: 'none', failure: { code: 'MEDIA_VIEWING_NOT_SAVED', stage: 'deliver' as const, message: 'none' } })),
    delivered: async (_session, _key, ids) => { delivered.push([...ids]) },
    estimate: async () => ({ tokens: 2_000, cached: 1, regenerationCredits: 0, ownKey: true }),
    get: async () => ({ current: null }),
    takes: async () => ({ items: [{ id: 't1', shotId: 'sh_a', nodeId: 'n', taskId: 'task', mediaObjectId: 'media_f44a8798-2192-4e1c-9467-ab119f3afa99', index: 1, createdAt: '2026-11-30T00:00:00.000Z', current: true, stale: false, viewed: true }] }),
    save: async (_session: unknown, _workspace: unknown, args: unknown) => { saved.push(args); return { current: { version: 1, state: 'draft', edit: { clips: [] }, documentId: 'doc', hash: 'h' }, corrections: [] } },
  }
  const ports = {
    editing,
    log: { warn: (_detail: Record<string, unknown>, message: string) => { warnings.push(message) } },
    chains: { outcome: async () => input.outcome, reconcile: async () => undefined, cancel: async () => undefined, invoke: async (_session: unknown, _workspace: unknown, call: { chain: string }) => { invoked.push(call.chain); return { runId: 'run_1' } } },
    reader: { overview: async () => ({ shots: [{ id: 'sh_a', index: 1, title: 'A', status: 'succeeded', videoMediaObjectId: 'media_a' }], assets: [] }) },
  } as unknown as ProductionPorts
  const context: ToolContext = { sessionId: 's', accountId: 'a', userId: 'u', locale: 'zh-Hans', callId: 'c1', idempotencyKey: 's:c1',
    workspace: async () => workspace, existingWorkspace: () => workspace, attachment: async () => undefined, autonomy: 'checkpoint',
    answeredQuestion: async () => input.answered } as ToolContext
  const tools = [...editingTools(ports), ...reviewTools(ports)]
  const tool = (name: string): AgentTool => tools.find(entry => entry.name === name)!
  const finished: JobOutcome = { targets: [{ kind: JOB_KINDS.chain, refId: 'run_1', status: 'succeeded' }] }
  return { tool, context, finished, delivered, warnings, invoked, saved }
}

describe('watch delivers every observation', () => {
  test('a changed primary image or changed comparison basis is excluded from delivered observations', async () => {
    for (const item of [{ id: 'a', mediaObjectId: 'media_old' }, { id: 'a', mediaObjectId: 'media_a', comparisonHash: 'previous' }]) {
      const observations = [{ ...observed('a', 3), mediaObjectId: item.mediaObjectId }]
      const h = harness({ outcome: { status: 'succeeded', text: JSON.stringify({ observations }), media: [item] } })
      const result = await h.tool('watch').complete!(h.context, { targets: [{ asset: 'a' }] }, h.finished)
      expect(result.status).toBe('failed')
      expect(result.summary).toContain('已排除')
      expect(h.delivered).toEqual([])
    }
  })

  test('a reply far longer than 2,000 characters is read whole and rendered as facts', async () => {
    const observations = [observed('a', 12), observed('b', 12), observed('c', 12)]
    const text = JSON.stringify({ observations })
    expect(text.length).toBeGreaterThan(4_096)
    const h = harness({ outcome: { status: 'succeeded', text, media: observations.map(item => ({ id: item.id, mediaObjectId: (item as { mediaObjectId: string }).mediaObjectId })) } })
    const result = await h.tool('watch').complete!(h.context, { targets: [{ shot: 'sh_a', takes: 'current' }] }, h.finished)
    expect(result.status).toBe('succeeded')
    expect(result.summary).toContain('已观看 3/3 个素材，0 个失败。')
    expect(result.summary).toContain('### c · media_c')
    expect(result.summary).toContain('11–12s 露天岩石矿场，黑色矿车位于前景 | 穿白色上衣的女子 | 视线从左侧转向右侧 11')
    expect(result.summary).toContain('语音 5.34–6.81s (内容未识别)')
    expect(h.delivered).toEqual([['media_a', 'media_b', 'media_c']])
  })

  test('an unreadable reply is rebuilt from the viewing cache, and says so', async () => {
    const h = harness({ outcome: { status: 'succeeded', text: '{"observations":[{"mediaObjectId":"media_a","ra', media: [{ id: 'a', mediaObjectId: 'media_a' }] }, cache: [{ ...observed('a', 2), cached: true, tokens: 0 }] })
    const result = await h.tool('watch').complete!(h.context, { targets: [{ shot: 'sh_a', takes: 'current' }] }, h.finished)
    expect(result.status).toBe('succeeded')
    expect(result.summary).toContain('从观看缓存中读回')
    expect(result.summary).toContain('### a · media_a')
    expect(h.warnings).toHaveLength(1)
  })

  test('with neither the reply nor a saved observation, the failure names its stage', async () => {
    const h = harness({ outcome: { status: 'succeeded', text: '', media: [{ id: 'a', mediaObjectId: 'media_a' }] } })
    const result = await h.tool('watch').complete!(h.context, { targets: [{ shot: 'sh_a', takes: 'current' }] }, h.finished)
    expect(result.status).toBe('failed')
    expect(result.data).toMatchObject({ failure: { code: 'WATCH_RESULT_UNREADABLE', stage: 'deliver' } })
    expect(h.delivered).toEqual([])
  })
})

describe('review delivers its conclusions', () => {
  test('the closing part of a long review reaches the agent', async () => {
    const text = `${'#1 sh_a 画面观察。'.repeat(300)}\n\n跨镜头情况\n\n右臂在 #1 与 #2 之间不连续，需重生成。`
    const h = harness({ outcome: { status: 'succeeded', text, media: [{ id: 'sh_a', mediaObjectId: 'media_a' }] } })
    const result = await h.tool('review_shots').complete!(h.context, { shots: ['sh_a'] }, h.finished)
    expect(result.status).toBe('succeeded')
    expect(result.summary.endsWith('右臂在 #1 与 #2 之间不连续，需重生成。')).toBe(true)
    expect(h.delivered).toEqual([['media_a']])
  })
})

describe('review asks with true costs', () => {
  test('regenerating on the person\'s own key is said as such, not as zero credits', async () => {
    const h = harness({ outcome: { status: 'succeeded', text: '' } })
    const asked = await h.tool('review_shots').execute(h.context, { shots: 'all', decision: 'review', request: '', basis: 'look' })
    expect(asked.status).toBe('ask')
    expect(asked.status === 'ask' && asked.question).toContain('（1 个已看过）')
    expect(asked.status === 'ask' && asked.question).toContain('使用你的密钥，不扣平台积分')
  })
})

describe('an answer is not asked for twice', () => {
  test('after the person chose to review, the next call reviews without asking again', async () => {
    const h = harness({ outcome: { status: 'succeeded', text: '' }, answered: { gateId: 'g1', optionId: 'review' } })
    const started = await h.tool('review_shots').execute(h.context, { shots: 'all', decision: 'review', request: '', basis: 'look' })
    expect(started.status).toBe('started')
    expect(h.invoked).toEqual(['review'])
  })

  test('after the person chose to deliver, the review ends', async () => {
    const h = harness({ outcome: { status: 'succeeded', text: '' }, answered: { gateId: 'g1', optionId: 'deliver' } })
    const ended = await h.tool('review_shots').execute(h.context, { shots: 'all', request: '', basis: 'look' })
    expect(ended.status === 'ok' && ended.summary).toContain('The person ended review')
    expect(h.invoked).toEqual([])
  })

  test('an answer in words is not a choice to spend: the review still asks', async () => {
    const h = harness({ outcome: { status: 'succeeded', text: '' }, answered: { gateId: 'g1', text: 'look at the arms' } })
    expect((await h.tool('review_shots').execute(h.context, { shots: 'all', request: '', basis: 'look' })).status).toBe('ask')
  })
})

describe('a material id copied with a slip is read as the take it can only mean', () => {
  test('one character off is corrected and the correction is reported', async () => {
    const h = harness({ outcome: { status: 'succeeded', text: '' } })
    const settings = { ...h.context, settings: { editing: 'advanced' as const } }
    const result = await h.tool('write_edit').execute(settings, { baseVersion: 0, edit: { mode: 'storyboard', clips: [{ id: 'c1', in: 0, out: 1000, take: { mediaObjectId: 'media_f44a8798-2194-4e1c-9467-ab119f3afa99' } }] }, request: '', basis: 'cut' } as never)
    expect(result.status).toBe('ok')
    expect((h.saved[0] as { edit: { clips: Array<{ take: { mediaObjectId: string } }> } }).edit.clips[0]!.take.mediaObjectId).toBe('media_f44a8798-2192-4e1c-9467-ab119f3afa99')
    expect(result.status === 'ok' && result.summary).toContain('read as media_f44a8798-2192-4e1c-9467-ab119f3afa99')
  })
})
