/** 离线模型驱动真实报价、Session、job 和逐镜报告持久化。 */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId, JobSpec } from '@deepseek-ai/dsh-jobs'
import type { StreamChunk } from '@deepseek-ai/dsh-llm/types'
import * as chains from '@hua/chains'
import { isPlanItemBlocked, ModelKeySchema, ShotIdSchema } from '@hua/contracts'
import { newCanvasId, newMediaObjectId } from '@hua/ids'
import { expect, it, vi } from 'vitest'
import { base, fixture, scope } from './model-fixture.ts'

const a = ShotIdSchema.parse('sh_aaaa')
const b = ShotIdSchema.parse('sh_bbbb')
const c = ShotIdSchema.parse('sh_cccc')
const video = { model: ModelKeySchema.parse('video'), params: {} }
const firstFrame = { model: ModelKeySchema.parse('image'), params: {} }
const limits = { maxRepairs: 1, maxInputTokens: 20000, maxTokens: 1000 }
const price = () => ({ currency: 'CNY', input: 2, output: 10, cacheRead: 1, cacheWrite: 4 })
const inputTokens = () => 600
const draft = (body: string) => `duration: 4s\n---\n${body}`

async function* reply(text: string): AsyncGenerator<StreamChunk> {
  yield { type: 'text-delta', index: 0, text }
  yield { type: 'block-end', index: 0, block: { type: 'text', text } }
  yield { type: 'usage', usage: { inputTokens: 60, outputTokens: 20 } }
  yield { type: 'finish', reason: { kind: 'stop' } }
}

async function setup(shotResources?: chains.ChainInputServices['shotResources']) {
  const { database, open, services, model } = fixture()
  const { ctx, session, close } = await open()
  const readers = { ...services, ...(shotResources && { shotResources }) }
  let done: Promise<unknown> | undefined
  let counter = 0
  ctx.provide('jobs', {
    start(spec: JobSpec) {
      const id = brandString<JobId>(`job-${counter}`)
      done = spec.run({ id, append() {}, updateProgress() {} }).done
      return id
    },
  })
  ctx.provide('huaDb', database)
  await ctx.plugin(chains)
  const stream = vi.spyOn(ctx.llm, 'stream')
  const insertPlan = vi.fn<chains.ChainTargets['insertPlan']>()
  const preview = vi.fn<NonNullable<chains.ChainModelBinding['preview']>>()
  const canvasId = newCanvasId()
  const settings = { maxReferenceImages: 2, supportsFirstFrame: true, step: 2 }
  services.generation.spec.mockImplementation(key => ({
    key, kind: key === video.model ? 'video' : 'image', displayName: key, apiFormats: [], pricing: { currency: 'CNY' },
    capabilities: key === video.model
      ? { outputKind: 'video', supportsFirstFrame: settings.supportsFirstFrame, maxReferenceImages: settings.maxReferenceImages }
      : { outputKind: 'image', maxInputImages: 1 },
    ui: { defaults: { durationSeconds: 8 }, fields: [{
      key: 'durationSeconds', kind: 'integer', section: 'basic', label: '时长', min: 4, max: 8, step: settings.step,
    }] },
  }))
  function intent(content: string, shotIds = [a]): chains.ChainIntents['shots_compile'] {
    const doc = services.documents.create(scope, { kind: 'storyboard', title: '分镜', author: 'person', content })
    return { canvasId, storyboard: { documentId: doc.id, version: 1 }, shotIds, assets: {}, video, firstFrame }
  }
  async function run(value: chains.ChainIntents['shots_compile'], replies: string[], compilerVersion = 'v1') {
    const request = { ...base, idempotencyKey: `run-${++counter}`, chain: 'shots_compile', intent: value } as const
    const quote = await chains.prepareChainQuote({ request, initiator: { author: 'person' } }, {
      protocols: chains.shotsCompileProtocols[request.locale], signal: new AbortController().signal,
      session, services: readers, model, limits, price, inputTokens,
    })
    for (const text of replies) stream.mockImplementationOnce(() => reply(text))
    const approval = () => ({ digest: quote.digest, ...quote.estimate })
    const { id } = ctx.chainJobs.run(quote.input, {
      registry: chains.localChains, sessionId: session.id, currency: 'CNY', compilerVersion,
      model: { ctx, session, quote, policy: { approval, price, inputTokens }, preview, recordUsage: vi.fn() },
    })
    await done
    const outcome = new chains.ChainStore(database).outcome(id)
    const apply = () => chains.applyStoredCandidate(ctx.chainStore, {
      authorize() {}, verify: () => undefined, context: () => quote.units[0].context,
      targets: { ...readers, insertPlan, resolveBinding: () => undefined },
    }, id, { kind: 'all' }, { author: 'person' })
    return { outcome, quote, apply, run: ctx.chainJobs.get(id) }
  }
  return { services, settings, run, intent, stream, preview, insertPlan, database, close, reopen: () => open(true) }
}

function items({ outcome }: { outcome: chains.ChainOutcome | undefined }) {
  expect(outcome).toMatchObject({ status: 'succeeded', receipts: [], candidate: { chain: 'shots_compile' } })
  if (outcome?.status !== 'succeeded' || outcome.candidate.chain !== 'shots_compile') throw new Error('缺少计划')
  return outcome.candidate.graph.items
}

it('按请求顺序只生成选中镜头，保留手改并按文档顺序回放接续和逐镜报告', async () => {
  const host = await setup()
  const request = host.intent([
    '#shot 9 [sh_aaaa] - 开场', 'duration: 7s', '---', '渡口。', '--- keyframe ---', '手改木桥。',
    '#shot 5 [sh_bbbb] - 过场', '---', '未选中。',
    '#shot 2 [sh_cccc] - 结尾', 'continues: sh_aaaa', 'duration: default', '---', '离船。',
  ].join('\n'), [c, a])
  const result = await host.run({ ...request, edits: [{ shotId: c, body: '手改离船。', firstFrame: null }] }, [
    '错误格式', draft('模型离船。\n--- keyframe ---\n多余首帧。'), draft('缓慢推进。\n--- keyframe ---\n模型木桥。'),
  ])
  const [opening, end] = items(result)
  const promptOf = (node: NonNullable<typeof opening>['nodes'][number] | undefined): string => {
    if (!node || node.nodeType === 'text') throw new Error('预期生成节点')
    return node.prompt
  }
  expect(promptOf(opening?.nodes[0])).toBe('手改木桥。')
  expect(promptOf(opening?.nodes[1])).toContain('缓慢推进。')
  expect(promptOf(end?.nodes[0])).toContain('手改离船。')
  expect(opening).toMatchObject({
    identity: { shotId: a },
    report: { durationSeconds: 6, adjustments: [{ code: 'duration_clamped', before: 7, after: 6 }] },
  })
  expect(end).toMatchObject({
    identity: { shotId: c },
    edges: [{ kind: 'continuation', source: 'sh_aaaa-video' }], report: { mode: 'first_frame', durationSeconds: 8 },
  })
  expect(host.services.generation.spec).toHaveBeenCalledTimes(2)
  expect(() => result.apply()).toThrow('HUA_CHAIN_PLAN_BLOCKED')
  expect(result.run.progress).toEqual({ completed: 2, total: 2 })
  expect(result.outcome?.usage.metrics.calls).toBe(3)
  expect(host.preview.mock.calls.filter(([event]) => event.kind === 'text').map(([event]) => [event.unit, event.attempt])).toEqual([[0, 1], [0, 2], [1, 1]])
  expect(host.insertPlan).not.toHaveBeenCalled()
  await host.close()
  const restored = await host.reopen()
  const snapshots = await chains.readChainInputSnapshots(restored.session)
  expect(snapshots.map(item => item.attempt)).toEqual([1, 2, 1])
  expect(snapshots[0]?.request).toEqual(result.quote.units[0].request)
  expect(JSON.stringify(snapshots[1]?.request.messages)).toContain('错误格式')
  expect(JSON.stringify(snapshots[2]?.request.messages)).not.toContain('手改离船。')
  expect(new chains.ChainStore(host.database).outcome(result.run.id)).toEqual(result.outcome)
})

it('缺失素材保留阻塞镜头和独立报告，整图不能写入画布', async () => {
  const host = await setup()
  const request = host.intent('#shot 1 [sh_aaaa]\n---\n@img_lost 船。\n#shot 2 [sh_bbbb]\n---\n雨。', [a, b])
  const result = await host.run(request, [draft('@img_lost 船。'), draft('江面落雨。')])
  const graph = items(result)
  expect(graph.map(isPlanItemBlocked)).toEqual([true, false])
  expect(graph[0]?.report.blockedRefs).toMatchObject([{ refKey: 'img_lost', expectedKind: 'image' }])
  expect(() => result.apply()).toThrow('HUA_CHAIN_PLAN_BLOCKED')
  expect(host.insertPlan).not.toHaveBeenCalled()
})

it('重编选中镜头沿用身份，主图、编译版本、时长范围和模型能力变化更新指纹', async () => {
  const host = await setup()
  const assets = host.services.storyAssets
  const actor = assets.upsert(scope, { type: 'character', name: '林岚' }, { author: 'person' })
  assets.addImage(actor.defaultVariantId, newMediaObjectId(), { isPrimary: false })
  const media = newMediaObjectId()
  assets.addImage(actor.defaultVariantId, media, { isPrimary: true })
  const body = `@${actor.refKey} 走上木桥。`
  const request = host.intent(`#shot 1 [sh_aaaa]\nduration: 6s\n---\n${body}\n#shot 2 [sh_bbbb]\n---\n远景。`, [a, b])
  const [first] = items(await host.run(request, [draft(body), draft('远景。')]))
  expect(first?.nodes[0]).toMatchObject({ bindings: [{ mediaObjectId: media }] })
  const single = { ...request, shotIds: [a] }
  const repeated = await host.run(single, [draft('@林岚 走上木桥。')])
  expect(items(repeated)).toEqual([first])
  const [updated] = items(await host.run(single, [draft(body)], 'v2'))
  expect(updated?.inputFingerprint).not.toBe(first?.inputFingerprint)
  const next = newMediaObjectId()
  assets.addImage(actor.defaultVariantId, next, { isPrimary: true })
  const replacement = await host.run(single, [draft(body)])
  const [changed] = items(replacement)
  expect(changed?.nodes[0]).toMatchObject({ bindings: [{ mediaObjectId: next }] })
  expect(changed?.inputFingerprint).not.toBe(first?.inputFingerprint)
  host.settings.step = 4
  expect(() => replacement.apply()).toThrow('HUA_CHAIN_STALE_INPUT')
  host.settings.maxReferenceImages = 0
  host.settings.supportsFirstFrame = false
  const [blocked] = items(await host.run(single, [draft(body)]))
  expect(blocked?.identity).toEqual(first?.identity)
  expect(blocked?.inputFingerprint).not.toBe(changed?.inputFingerprint)
  expect(blocked?.report.issues).toContainEqual(expect.objectContaining({ code: 'no_supported_video_mode' }))
  expect(host.insertPlan).not.toHaveBeenCalled()
})

it('无效分镜与漏选前驱在第一次调用前失败，修复耗尽不发布部分计划', async () => {
  const host = await setup()
  for (const content of [
    '#shot 1 [sh_aaaa]\n---\n雨。\n#shot 2 [sh_aaaa]\n---\n雪。',
    '#shot 1 [sh_bbbb]\n---\n雨。\n#shot 2 [sh_aaaa]\ncontinues: sh_bbbb\n---\n雪。',
    '#shot 1 [sh_bbbb]\n---\n雨。',
  ]) {
    expect((await host.run(host.intent(content), [])).outcome).toMatchObject({ errorCode: 'HUA_CHAIN_INVALID_INPUT' })
  }
  expect(host.stream).not.toHaveBeenCalled()
  const request = host.intent('#shot 1 [sh_aaaa]\n---\n雨。\n#shot 2 [sh_bbbb]\n---\n@prop_boat 船。', [a, b])
  const { outcome } = await host.run(request, [draft('雨。'), draft('遗漏引用。'), '无效'])
  expect(outcome).toMatchObject({ status: 'failed', errorCode: 'HUA_CHAIN_OUTPUT_INVALID', usage: { metrics: { calls: 3 } } })
  expect(outcome?.diagnostics).toContainEqual(expect.objectContaining({ code: 'INVALID_SHOT_PRODUCTION', shotId: b }))
  expect(outcome).not.toHaveProperty('candidate')
})

it('共用一次授权的上传快照，逐镜隔离手改并复核 Host 的组合限制', async () => {
  const mediaId = newMediaObjectId()
  const voice = newMediaObjectId()
  const seconds = [6]
  const resources = vi.fn<NonNullable<chains.ChainInputServices['shotResources']>>(() => ({
    voices: [{ refKey: 'voice_lin', mediaId: voice, authorized: true }],
    capabilities: {
      maxReferenceImages: 1, maxReferenceVideos: 0, maxReferenceAudio: 1, maxKeyframeInputs: 1,
      referenceAudioRequiresVisualInput: true, defaultDurationSeconds: 6, durations: { reference_images: seconds },
    },
  }))
  const host = await setup(resources)
  const request = host.intent('#shot 1 [sh_aaaa]\nduration: 6s\n---\n甲。\n#shot 2 [sh_bbbb]\nduration: 6s\n---\n乙。', [a, b])
  const result = await host.run({
    ...request, uploads: [mediaId], edits: [{ shotId: a, firstFrame: '手改起幅 @upload_1' }],
  }, [draft('镜头缓推。'), draft('@upload_1 中的人开口 @voice_lin。')])
  const [opening, second] = items(result)
  expect(host.services.readMedia).toHaveBeenCalledOnce()
  expect(resources).toHaveBeenCalledOnce()
  expect(opening?.nodes[0]).toMatchObject({ bindings: [{ mediaObjectId: mediaId, slot: 'inputImages' }] })
  expect(second?.nodes[0]).toMatchObject({
    bindings: [{ mediaObjectId: mediaId }, { mediaObjectId: voice }], params: { durationSeconds: 6 },
  })
  expect(JSON.stringify(result.quote.units[1]?.request.messages)).not.toContain('手改起幅')
  seconds.push(8)
  expect(() => result.apply()).toThrow('HUA_CHAIN_STALE_INPUT')
  expect(host.insertPlan).not.toHaveBeenCalled()
})

it('拒绝未选中或重复的手改镜号，取消时不派发模型调用', async () => {
  const host = await setup()
  const request = host.intent('#shot 1 [sh_aaaa]\n---\n江面。')
  for (const edits of [[{ shotId: b, body: '乙' }], [{ shotId: a, body: '甲' }, { shotId: a, firstFrame: null }]]) {
    await expect(host.run({ ...request, edits }, [])).rejects.toThrow('HUA_CHAIN_INVALID_INPUT')
  }
  const streamChainText = vi.fn<NonNullable<chains.ChainExecution['model']>['streamChainText']>()
  const outcome = await chains.executeShotsCompileChain({ ...base, chain: 'shots_compile', intent: request }, {
    runId: chains.newChainRunId(), protocols: chains.shotsCompileProtocols[base.locale],
    signal: AbortSignal.abort(), progress: vi.fn(), compilerVersion: 'v1',
    model: {
      streamChainText, limits, usage: { currency: 'CNY', amount: 0, metrics: {} },
      context: () => ({
        documents: [{ ...request.storyboard, content: '#shot 1 [sh_aaaa]\n---\n江面。' }],
        media: [], shotReferences: { assets: [], voices: [], uploads: [] },
      }),
    },
  })
  expect(outcome).toMatchObject({ status: 'cancelled' })
  expect(streamChainText).not.toHaveBeenCalled()
})
