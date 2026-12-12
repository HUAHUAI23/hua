import { describe, expect, test } from 'bun:test'
import { APICallError, type LanguageModel } from 'ai'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'

import type { GenerateAssistantMessageInput } from '../../../../chat/assistant-responder'
import type { ChainRuntimeDeps } from '../../../core/chain-module'
import type { SegmentResult, StoredCut } from '../../../../reference-video/reference.repository'
import { assembleBreakdown, firstAppearances, MAX_FIRST_LOOKS, referenceAnalyzeChain, type ReadShot } from './chain'
import type { SynthesisOutput } from './schema'
import { pieceFrameTimes, type FramePlan } from '../../../../reference-video/segments'
import { renderReferenceBrief } from '@mina/contracts/modules/reference-video'

const usageOf = (input: number) => ({ inputTokens: { cacheRead: undefined, cacheWrite: undefined, noCache: input, total: input }, outputTokens: { reasoning: undefined, text: 1, total: 1 } })
const reply = (text: string, usage = usageOf(1)) => ({
  stream: simulateReadableStream({
    chunks: [
      { type: 'stream-start' as const, warnings: [] },
      { type: 'text-start' as const, id: 't' }, { type: 'text-delta' as const, id: 't', delta: text }, { type: 'text-end' as const, id: 't' },
      { type: 'finish' as const, finishReason: { raw: 'stop', unified: 'stop' } as const, usage },
    ],
    chunkDelayInMs: null, initialDelayInMs: null,
  }),
})

/** Ten 4-second shots of a 40 s vertical clip. */
const cuts: StoredCut[] = Array.from({ length: 10 }, (_, index) => ({ index: index + 1, start: index * 4, end: index * 4 + 4, sheetMediaId: `sheet_${index + 1}`, soundShare: 1 }))
const shotsOfTask = (text: string): number[] => {
  const match = /R(\d+)(?:–R(\d+))?/.exec(text.split('\n')[0] ?? '')
  if (!match) return []
  const from = Number(match[1]), to = Number(match[2] ?? match[1])
  return Array.from({ length: to - from + 1 }, (_, offset) => from + offset)
}
const unit = (shots: number[]) => JSON.stringify({
  shots: shots.map(index => ({ index, framing: '近景', angle: '平视', camera: index % 2 ? '缓慢推近' : '固定', action: '', content: `第 ${index} 镜`, cast: ['女子'], transition: index === 1 ? '开场' : '硬切', onScreenText: '', speech: '', sound: '' })),
  cast: [{ name: '女子', type: 'character', description: '长发、白衣' }], notes: '',
})
const synthesis = JSON.stringify({
  overview: { pacing: '匀速', tone: '安静', structure: [{ label: '开场', firstShot: 1, lastShot: 3, purpose: '建立情境' }] },
  style: { look: '电影感', palette: '暖灰', lighting: '自然光', lens: '浅景深', motion: '缓慢', editing: '硬切', typography: '', avoid: '' },
  cast: [{ id: 'c1', type: 'character', name: '女主', description: '长发白衣', aliases: ['女子'] }],
  narrative: { logline: '一个安静的早晨', beats: [], hook: '', callToAction: '' },
  audio: { voice: '', music: '钢琴', notes: '' }, limitations: [],
})

const harness = (input: { video: boolean; refuseVideo?: boolean; failShots?: number[]; dropVideo?: 'tokens' | 'marker'; speech?: 'heard' | 'fails'; stills?: 'cut' | 'fails'; detail?: 'quality' | 'economy'; providerBusy?: number }) => {
  const prompts: Array<{ kind: string; shots: number[] }> = []
  let rejected = false
  let busy = input.providerBusy ?? 0
  const model = new MockLanguageModelV3({
    doStream: async options => {
      if (busy > 0) {
        busy -= 1
        throw new APICallError({ message: 'Our servers are currently overloaded. Please try again later.', url: 'u', requestBodyValues: {}, statusCode: 503, isRetryable: true,
          responseBody: '{"error":{"message":"Our servers are currently overloaded. Please try again later."}}' })
      }
      const parts = options.prompt.flatMap(message => Array.isArray(message.content) ? message.content as Array<{ type: string; text?: string }> : [])
      const text = parts.flatMap(part => part.type === 'text' ? [part.text ?? ''] : []).join('\n')
      const watched = parts.some(part => part.type === 'text' && (part.text ?? '').startsWith('[video:'))
      const task = text.slice(text.indexOf('## '))
      if (watched && input.refuseVideo) {
        prompts.push({ kind: 'refused', shots: shotsOfTask(task) })
        throw new APICallError({ message: 'Bad Request', url: 'u', requestBodyValues: {}, statusCode: 400, isRetryable: false,
          responseBody: '{"error":{"message":"video_url is not supported for this model"}}' })
      }
      if (task.startsWith('## 任务：写出参考片的整体层')) { prompts.push({ kind: 'synthesis', shots: [], text: task } as { kind: string; shots: number[] }); return reply(synthesis) }
      if (task.startsWith('## 任务：概括')) { prompts.push({ kind: 'section', shots: [] }); return reply(JSON.stringify({ label: '段', purpose: '', pacing: '', tone: '', beats: [] })) }
      const shots = shotsOfTask(task)
      prompts.push({ kind: watched ? 'video' : 'stills', shots, text: task } as { kind: string; shots: number[] })
      if (watched && input.dropVideo === 'marker') return reply(JSON.stringify({ shots: [], cast: [], notes: 'NO_VIDEO_RECEIVED' }), usageOf(90_000))
      // A watched clip costs many tokens; a relay that dropped the video reports only the text's.
      return reply(shots.some(shot => input.failShots?.includes(shot)) ? 'not a breakdown' : unit(shots), watched && input.dropVideo !== 'tokens' ? usageOf(90_000) : usageOf(800))
    },
  })
  const segments: Record<string, SegmentResult> = {}
  const record = { id: 'ref_1', accountId: 'account_1', sourceName: 'ad.mp4', sourceMediaObjectId: 'media_ad', segments, overviewSheetIds: ['overview_1'], cuts, focus: [], castMapping: [] }
  let saved: { breakdown: unknown; extra: unknown } | undefined
  const updates: unknown[] = []
  const released: string[] = []
  const service = {
    get: async () => record,
    repository: {
      update: async (_account: string, _id: string, patch: Record<string, unknown>) => { updates.push(patch); return record },
      saveBreakdown: async (_account: string, _id: string, breakdown: unknown, _version: unknown, extra: unknown) => { saved = { breakdown, extra }; return { ...record, breakdown } },
    },
    withPrepared: async (_account: string, _id: string, work: (prepared: unknown) => Promise<unknown>) =>
      work({ record, probe: { durationSeconds: 40, width: 1080, height: 1920, hasAudio: true, silence: [{ start: 20, end: 21 }] }, cuts, path: '/tmp/none', workDir: '/tmp/none' }),
    saveSegment: async (_record: unknown, key: string, result: SegmentResult) => { segments[key] = result },
    proxyUrl: async () => ({ url: 'https://storage.test/proxy', bytes: 20_000_000, inline: false, mediaObjectId: 'proxy_1' }),
    releaseProxy: async (_account: string, mediaObjectId: string | undefined) => { if (mediaObjectId) released.push(mediaObjectId) },
    readImage: async () => new Uint8Array([0xff, 0xd8, 0xff]),
    audioClip: async () => new Uint8Array([1, 2, 3]),
    ...(input.stills ? { analysisImages: async (_prepared: unknown, cut: StoredCut, plan: FramePlan, detail: 'quality' | 'economy') => {
      if (input.stills === 'fails') throw new Error('ffmpeg failed')
      const times = pieceFrameTimes(cut, plan)
      // Quality: each still its own image; economy: a tall picture puts twelve on an image.
      return detail === 'quality' ? times.map(time => ({ data: new Uint8Array([0xff, 0xd8, 0xff]), times: [time] }))
        : Array.from({ length: Math.ceil(times.length / 12) }, (_, index) => ({ data: new Uint8Array([0xff, 0xd8, 0xff]), times: times.slice(index * 12, index * 12 + 12) }))
    } } : {}),
  }
  const heard: string[] = []
  const speech = input.speech ? {
    isConfigured: () => true, providerName: () => 'test', createModel: () => model as LanguageModel, audioInputRefused: () => false,
    transcribe: async () => {
      if (input.speech === 'fails') throw Object.assign(new Error('audio refused'), { refused: true })
      heard.push('clip')
      return { text: '早上好', segments: [{ start: 1, end: 2.5, text: '早上好' }], transport: 'transcriptions' }
    },
  } : undefined
  const factory = {
    isConfigured: () => true, providerName: () => 'test', createModel: () => model as LanguageModel,
    modelId: () => 'doubao-seed-2-1-pro-260628', videoInputRefused: () => false, rejectVideoInput: () => { rejected = true },
  }
  const deps = {
    modelFactory: factory, timeoutMs: 60_000, llmTrace: { record: async () => undefined },
    promptModulesService: { listActiveModules: async () => ({ items: [] }) },
    languageModelFacts: async () => ({ vision: true, video: input.video }),
    referenceVideos: service,
    ...(speech ? { audioModelFactory: async () => speech } : {}),
  } as unknown as ChainRuntimeDeps
  const run = {
    accountId: 'account_1', userId: 'user_1', locale: 'zh-Hans',
    history: [{ id: 'm1', role: 'user', parts: [{ type: 'text', text: '复刻它的运镜' }] }] as unknown as GenerateAssistantMessageInput['history'],
    run: { id: 'run_1', attempt: 1, chainKey: 'reference.analyze', runIntent: { mode: 'analyze_reference', referenceId: 'ref_1', scope: 'all', ...(input.detail ? { detail: input.detail } : {}) } } as unknown as GenerateAssistantMessageInput['run'],
  } as GenerateAssistantMessageInput
  return { execute: () => referenceAnalyzeChain.createExecutor(deps)(run, () => undefined), prompts: prompts as Array<{ kind: string; shots: number[]; text?: string }>, segments, saved: () => saved, rejected: () => rejected, updates, released, heard }
}

describe('reference.analyze', () => {
  test('a model that takes video watches the clip in segments ending on cuts', async () => {
    const test = harness({ video: true })
    const result = await test.execute()
    expect(result.status).toBe('sent')
    expect(test.prompts.filter(prompt => prompt.kind === 'video').map(prompt => prompt.shots)).toEqual([[1, 2, 3, 4, 5, 6, 7, 8, 9, 10]])
    expect(test.prompts.some(prompt => prompt.kind === 'stills')).toBe(false)
    const saved = test.saved() as { breakdown: { shots: Array<{ method: string; castIds: string[] }>; cast: Array<{ id: string; shots: number[] }> }; extra: { method: string } }
    expect(saved.extra.method).toBe('video')
    expect(saved.breakdown.shots.every(shot => shot.method === 'video')).toBe(true)
    // Names the segments used are resolved to the film-wide cast by the synthesis' aliases.
    expect(saved.breakdown.shots[0]!.castIds).toEqual(['c1'])
    expect(saved.breakdown.cast[0]!.shots).toHaveLength(10)
    // A proxy sent by signed URL lives only for the call that read it.
    expect(test.released).toEqual(['proxy_1'])
  })

  test('a refused video part is learned and the clip is read from stills instead', async () => {
    const test = harness({ video: true, refuseVideo: true })
    await test.execute()
    expect(test.rejected()).toBe(true)
    expect(test.prompts.filter(prompt => prompt.kind === 'stills').map(prompt => prompt.shots).sort((a, b) => a[0]! - b[0]!)).toEqual([[1, 2, 3, 4, 5, 6, 7, 8, 9], [10]])
    expect((test.saved()!.extra as { method: string }).method).toBe('frames')
  })

  test('a video the relay accepted but never showed the model is caught and read from stills', async () => {
    for (const dropVideo of ['tokens', 'marker'] as const) {
      const test = harness({ video: true, dropVideo })
      await test.execute()
      expect(test.rejected()).toBe(true)
      expect(test.prompts.filter(prompt => prompt.kind === 'stills').map(prompt => prompt.shots).sort((a, b) => a[0]! - b[0]!)).toEqual([[1, 2, 3, 4, 5, 6, 7, 8, 9], [10]])
      expect((test.saved()!.extra as { method: string }).method).toBe('frames')
    }
  })

  test('with a speech model the sound is transcribed and the words reach the readers; without one, subtitles are read and it says so', async () => {
    const heard = harness({ video: false, speech: 'heard' })
    await heard.execute()
    expect(heard.heard.length).toBeGreaterThan(0)
    expect(heard.prompts.find(prompt => prompt.kind === 'stills' && prompt.shots[0] === 1)!.text).toContain('早上好')
    const saved = heard.saved()!.breakdown as { transcript: Array<{ text: string }>; limitations: string[] }
    expect(saved.transcript[0]!.text).toBe('早上好')
    expect(saved.limitations.some(line => line.includes('未识别音频'))).toBe(false)
    for (const speech of [undefined, 'fails'] as const) {
      const fallback = harness({ video: false, ...(speech ? { speech } : {}) })
      await fallback.execute()
      expect(fallback.prompts.find(prompt => prompt.kind === 'stills' && prompt.shots[0] === 1)!.text).toContain('画面上的字幕')
      const breakdown = fallback.saved()!.breakdown as { transcript: unknown[]; limitations: string[] }
      expect(breakdown.transcript).toEqual([])
      expect(breakdown.limitations.some(line => line.includes('未识别音频'))).toBe(true)
    }
  })

  test('the synthesis sees where each cast candidate first appears, beside its name and look', async () => {
    const run = harness({ video: false })
    await run.execute()
    const text = run.prompts.find(prompt => prompt.kind === 'synthesis')!.text!
    expect(text).toContain('[候选「女子」首次出现于 R1')
    expect(text).toContain('它的不同外观写成 states')
  })

  test('a subject seen in two looks is one cast entry with two states, and each shot names its look', () => {
    const read = new Map<number, ReadShot>([1, 2, 3].map(index => [index, { index, framing: '', angle: '', camera: '', action: '', content: `第 ${index} 镜`, cast: index === 3 ? ['灰衣男子'] : ['讲者'],
      transition: '', onScreenText: '', speech: '', sound: '', speechSource: '', layer: 'footage', method: 'frames' } satisfies ReadShot]))
    const result: SynthesisOutput = {
      overview: { pacing: '', tone: '', medium: '', structure: [] },
      style: { look: '', palette: '', lighting: '', lens: '', motion: '', editing: '', typography: '', avoid: '' },
      cast: [{ id: 'speaker', type: 'character', name: '讲者', description: '短黑发、圆框眼镜', aliases: ['灰衣男子'],
        states: [{ label: '室内黑衣', description: '黑色短袖', shots: [1, 2] }, { label: '室外灰衣', description: '灰色翻领上衣', shots: [3, 9] }] }],
      narrative: { logline: '', beats: [], hook: '', callToAction: '' }, audio: { voice: '', music: '', notes: '' }, limitations: [],
      staging: [], world: { people: '', era: '', region: '' },
    }
    const { breakdown } = assembleBreakdown({ cuts: cuts.slice(0, 3), probe: { durationSeconds: 12, hasAudio: false } } as never, read, result, 'zh-Hans')
    expect(breakdown.cast).toHaveLength(1)
    expect(breakdown.cast[0]!.shots).toEqual([1, 2, 3])
    // A look keeps only the shots the subject is in.
    expect(breakdown.cast[0]!.states).toEqual([
      { id: 'S1', label: '室内黑衣', description: '黑色短袖', shots: [1, 2] },
      { id: 'S2', label: '室外灰衣', description: '灰色翻领上衣', shots: [3] }])
    expect(breakdown.shots.map(shot => shot.castStates)).toEqual([[{ castId: 'speaker', stateId: 'S1' }], [{ castId: 'speaker', stateId: 'S1' }], [{ castId: 'speaker', stateId: 'S2' }]])
    // One look only: no per-shot state is needed.
    const single = assembleBreakdown({ cuts: cuts.slice(0, 3), probe: { durationSeconds: 12, hasAudio: false } } as never, read,
      { ...result, cast: [{ ...result.cast[0]!, states: [{ label: '黑衣', description: '', shots: [1, 2, 3] }] }] }, 'zh-Hans')
    expect(single.breakdown.shots.every(shot => shot.castStates === undefined)).toBe(true)
  })

  test('first appearances show people first, one sheet each, within the limit', () => {
    const candidate = (name: string, type: string, shots: number[]) => ({ name, type, look: '', shots: new Set(shots) })
    const picks = firstAppearances([candidate('街道', 'scene', [2]), candidate('讲者', 'character', [2, 3]), candidate('同事', 'character', [2, 4]), candidate('无图', 'prop', [99])], cuts)
    // The street's only shot is already shown for the speaker, and the prop has no sheet.
    expect(picks.map(pick => [pick.name, pick.shot])).toEqual([['讲者', 2], ['同事', 4]])
    const many = firstAppearances(Array.from({ length: 20 }, (_, index) => candidate(`人${index}`, 'character', [index % 10 + 1, ((index + 5) % 10) + 1])), cuts)
    expect(many.length).toBeLessThanOrEqual(MAX_FIRST_LOOKS)
    expect(new Set(many.map(pick => pick.sheetMediaId)).size).toBe(many.length)
  })

  test('stills are read two a second, cut from the source for this run; when cutting fails the stored sheet stands in', async () => {
    const dense = harness({ video: false, stills: 'cut' })
    expect((await dense.execute()).status).toBe('sent')
    const read = dense.prompts.filter(prompt => prompt.kind === 'stills')
    // Ten 4-second pieces at two a second: 8 stills each, 80 in all, so two requests stay within the per-call budget.
    expect(read.map(prompt => prompt.shots).sort((a, b) => a[0]! - b[0]!)).toEqual([[1, 2, 3, 4, 5, 6, 7, 8, 9], [10]])
    expect(read.find(prompt => prompt.shots[0] === 1)!.text).toContain('8 帧，按从左到右、从上到下依次为')
    expect(read.find(prompt => prompt.shots[0] === 1)!.text).toContain('排在一张或几张图上')
    const stored = harness({ video: false, stills: 'fails' })
    expect((await stored.execute()).status).toBe('sent')
    const fallback = stored.prompts.filter(prompt => prompt.kind === 'stills')
    expect(fallback.flatMap(prompt => prompt.shots)).toHaveLength(10)
    expect(fallback.find(prompt => prompt.shots[0] === 1)!.text).toContain('10%、50%、90%')
  })

  test('with quality viewing every still is its own image and a request carries at most sixteen of them', async () => {
    const sharp = harness({ video: false, stills: 'cut', detail: 'quality' })
    expect((await sharp.execute()).status).toBe('sent')
    const read = sharp.prompts.filter(prompt => prompt.kind === 'stills')
    // Eight stills a piece, sixteen a request: two pieces per request.
    expect(read.map(prompt => prompt.shots).sort((a, b) => a[0]! - b[0]!)).toEqual([[1, 2], [3, 4], [5, 6], [7, 8], [9, 10]])
    const first = read.find(prompt => prompt.shots[0] === 1)!.text!
    expect(first).toContain('每一帧单独一张图、保持原片分辨率')
    expect(first).toContain('第 8/8 张')
  })

  test('a busy provider is waited out instead of ending the analysis', async () => {
    const busy = harness({ video: false, providerBusy: 3 })
    expect((await busy.execute()).status).toBe('sent')
    expect(busy.saved()).toBeDefined()
    // The first read of each batch outlasts the busy spell: nothing was split or left unread.
    expect(Object.values(busy.segments).every(result => result.status === 'succeeded' && result.attempts === 1)).toBe(true)
  })

  test('a batch that keeps failing leaves its shots unread and the rest stands', async () => {
    const test = harness({ video: false, failShots: [9] })
    await test.execute()
    const failed = Object.entries(test.segments).filter(([, result]) => result.status === 'failed')
    // The batch that failed is halved until only the piece that cannot be read is left unread.
    expect(failed.map(([key]) => key)).toEqual(['f:R9'])
    expect(failed[0]![1].attempts).toBe(2)
    const breakdown = test.saved()!.breakdown as { shots: Array<{ index: number; method: string }>; limitations: string[] }
    expect(breakdown.shots.filter(shot => shot.method === 'none').map(shot => shot.index)).toEqual([9])
    expect(breakdown.limitations.some(line => line.includes('R9'))).toBe(true)
  })

  test('the synthesis spaces are numbered here, keep only measured shots, and each shot names its setup', () => {
    const read = new Map<number, ReadShot>([1, 2, 3].map(index => [index, { index, framing: '', angle: '', camera: '', action: '', content: `第 ${index} 镜`, cast: [],
      transition: '', onScreenText: '', speech: '', sound: '', speechSource: '', layer: 'footage', method: 'frames' } satisfies ReadShot]))
    const result: SynthesisOutput = {
      overview: { pacing: '', tone: '', medium: '', structure: [] },
      style: { look: '', palette: '', lighting: '', lens: '', motion: '', editing: '', typography: '', avoid: '' },
      cast: [], narrative: { logline: '', beats: [], hook: '', callToAction: '' }, audio: { voice: '', music: '', notes: '' }, limitations: [],
      staging: [{ label: '井口前空地', shots: [], layout: '女主在矿车旁，矿工从井口走向她', axis: '女主与男主之间', crowd: '矿工松散成群', movement: '矿工由远及近',
        setups: [{ label: '女主单人', shots: [1, 3, 40], camera: '轴的南侧，平视', sees: '碎石坡', screen: '女主在右，看向左' },
          { label: '男主与矿工', shots: [2], camera: '轴的南侧，反打', sees: '井口', screen: '男主在左，看向右' }] }],
      world: { people: '东亚外观', era: '1980 年代（推断）', region: '北方矿区' },
    }
    const { breakdown } = assembleBreakdown({ cuts: cuts.slice(0, 3), probe: { durationSeconds: 12, hasAudio: false } } as never, read, result, 'zh-Hans')
    expect(breakdown.staging).toHaveLength(1)
    expect(breakdown.staging[0]!.id).toBe('P1')
    expect(breakdown.staging[0]!.shots).toEqual([1, 2, 3])
    expect(breakdown.staging[0]!.setups.map(setup => [setup.id, setup.shots])).toEqual([['P1A', [1, 3]], ['P1B', [2]]])
    expect(breakdown.shots.map(shot => shot.setup)).toEqual(['P1A', 'P1B', 'P1A'])
    expect(breakdown.world.era).toBe('1980 年代（推断）')
    const brief = renderReferenceBrief({ breakdown, focus: [], castMapping: [], sourceName: 'u.mp4' }, 'zh-Hans')
    expect(brief).toContain('### 空间与调度')
    expect(brief).toContain('看到的一面: 井口')
    expect(brief).toContain('机位: P1A 女主单人')
    expect(brief).toContain('原片的世界（出处：参考片所见；标明推断的是从画面推断）: 人物外观: 东亚外观；年代: 1980 年代（推断）；地域: 北方矿区')
  })
})
