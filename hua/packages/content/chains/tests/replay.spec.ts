/** 真实 Session 和本地提示词库上的初次调用、修复与冷启动。 */
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ImageBlock, LlmResolvedModelInfo } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as Jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import {
  callLoggedChainModel, checkChainApproval, estimateChainRun, prepareChainQuote, newChainRunId, prepareChainInput, prepareChainRepair, readChainInputSnapshots,
  type ChainInputServices, type ChainModelRequest, type ChainRequest, type ChainRun,
} from '@hua/chains'
import { ModelKeySchema, ShotIdSchema } from '@hua/contracts'
import { openTestDatabase } from '@hua/db'
import { createFakeDocuments } from '@hua/documents'
import { newCanvasId, newMediaObjectId, newProjectId } from '@hua/ids'
import { createPromptPacksService, getPromptPack, PROMPT_PACK_MIGRATIONS } from '@hua/prompt-packs'
import { createFakeStoryAssets } from '@hua/story-assets'
import { createFakeStyleProfiles } from '@hua/style-profiles'
import { expect, it, onTestFinished, vi } from 'vitest'

const sessionId = SessionId('chain-replay')
const agentOptions = { provider: 'mock', model: 'mock' }
const scope = { kind: 'project', id: newProjectId() } as const
const base = { scope, locale: 'zh-Hans', idempotencyKey: 'private-key' } as const
const target = { kind: 'create', title: '写入目标' } as const
const shotIds = [ShotIdSchema.parse('sh_1001')]
const profile = { summary: '雨夜', image: { prompt: '蓝' }, video: { prompt: '缓慢' } }

function fixture() {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  database.registerMigrations('prompt_packs', PROMPT_PACK_MIGRATIONS)
  database.registerBackupTable({ table: 'prompt_modules', entityType: 'prompt_module' })
  const documents = createFakeDocuments()
  const doc = documents.create(scope, { kind: 'storyboard', title: '稿', content: '前渡口后', author: 'person' })
  const storyboard = { documentId: doc.id, version: 1, range: { from: 1, to: 3 } }
  const execution = {
    runId: newChainRunId(), protocols: { system: '系统', output: '输出' }, signal: new AbortController().signal,
  }
  const model: LlmResolvedModelInfo = { provider: 'mock', id: 'mock', name: 'mock', inputModalities: ['image', 'text'] }
  const capabilities = { outputKind: 'video', maxInputImages: 2 } as const
  const spec = vi.fn<ChainInputServices['generation']['spec']>(key => ({
    key, kind: 'video', displayName: '视频', apiFormats: [], capabilities: { ...capabilities }, pricing: { currency: 'CNY' },
  }))
  const image: ImageBlock = {
    type: 'image', attachment: {
      attachmentId: brandString<ImageBlock['attachment']['attachmentId']>('sha256:' + 'a'.repeat(64)),
      mediaType: 'image/png', bytes: 10, width: 1, height: 1,
    },
  }
  const readMedia = vi.fn<ChainInputServices['readMedia']>(async () => [{ type: 'text', text: '首帧' }, image])
  const services = {
    documents, storyAssets: createFakeStoryAssets(), styleProfiles: createFakeStyleProfiles(),
    promptPacks: createPromptPacksService(database), generation: { spec }, readMedia,
    chains: { get: vi.fn<ChainInputServices['chains']['get']>(), outcome: vi.fn<ChainInputServices['chains']['outcome']>() },
  }
  async function open(restore = false) {
    const ctx = new Context()
    onTestFinished(async () => { await ctx.fiber.dispose() })
    await mountAgentLoopTestDependencies(ctx)
    await ctx.plugin(Jsonl, { root: join(dirname(path), 'sessions'), compression: 'none' })
    await mountAgentLoopTestHarness(ctx)
    const handle = restore
      ? await ctx.agents.createFromData(await ctx.sessionData.open(sessionId, { mode: 'write' }), { mode: 'restore', agentOptions })
      : await ctx.agents.create({ sessionId, agentOptions })
    const { session } = handle.agent
    const prepare = (request: ChainRequest) => prepareChainInput(request, execution, services, session, model, { temperature: 0 })
    return { session, sessions: ctx.sessions, prepare, close: async () => {
      await handle.dispose()
      await ctx.fiber.dispose()
    } }
  }
  return { open, services, storyboard, model, execution, image }
}

it('冷启动从 JSONL 重建两次实际请求，修复沿用已冻结的片段、清单、档案、能力、附件与本地模块', async () => {
  const { open, services, storyboard, execution, model, image } = fixture()
  const { storyAssets, styleProfiles, promptPacks, documents, generation } = services
  const first = await open()
  const style = styleProfiles.save(scope, profile, null)
  const asset = storyAssets.upsert(scope, { type: 'prop', name: '小船' }, { author: 'person' })
  const key = 'production.storyboard_to_video'
  const pack = getPromptPack(key, base.locale)
  const override = promptPacks.save(key, base.locale, pack.order[0]!, { content: '原模块', isEnabled: true }, null)
  const video = { model: ModelKeySchema.parse('video'), params: {} }
  const effort = brandString<NonNullable<ChainModelRequest['reasoningEffort']>>('medium')
  model.reasoning = { efforts: [{ id: effort, name: '中' }], defaultEffort: effort }
  model.defaultMaxTokens = 1024
  const pending = first.prepare({
    ...base, chain: 'shots_compile', intent: {
      storyboard, shotIds, canvasId: newCanvasId(), video, assets: {}, style, uploads: [newMediaObjectId(), newMediaObjectId()],
    },
  })
  model.id = 'other'
  model.defaultMaxTokens = 2048
  delete model.reasoning
  execution.protocols.system = '新协议'
  documents.save(storyboard.documentId, '新稿', { author: 'person', expectedVersion: 1 })
  storyAssets.delete(asset.id)
  styleProfiles.save(scope, { ...profile, summary: '晴' }, style.rev)
  promptPacks.reset(key, base.locale, override.key, override.rev)
  generation.spec.mockImplementation(() => { throw new Error('模型已下架') })
  const initial = await pending
  const original = structuredClone(image)
  image.attachment.width = 20
  expect(initial.context).toMatchObject({
    documents: [{ ...storyboard, content: '渡口' }], profile: style, video: { maxInputImages: 2 },
  })
  expect(initial.context.assets?.text).toContain('小船')
  expect(Object.values(initial.context.assets!.refs)).toContainEqual({ kind: 'asset', assetId: asset.id })
  expect(initial.request).toMatchObject({ maxTokens: 1024, reasoningEffort: effort, temperature: 0 })
  expect(initial.packageVersion).toBe(pack.digest)
  expect(initial.prompt.modules[0]).toEqual(override)
  expect(initial.request.system).toMatch(/系统[\s\S]*原模块[\s\S]*输出/)
  const content = initial.request.messages[0]?.content
  expect(content?.[0]).toHaveProperty('text', expect.stringContaining('渡口'))
  expect(content?.slice(1)).toEqual([
    { type: 'text', text: '[附件 1｜upload_1]' }, { type: 'text', text: '首帧' }, original,
    { type: 'text', text: '[附件 2｜upload_2]' }, { type: 'text', text: '首帧' }, original,
  ])
  expect(JSON.stringify(initial.request)).not.toMatch(/前渡口后|private-key|新稿|新协议/)
  expect(Object.isFrozen(initial.request.messages[0]?.content)).toBe(true)
  const sent: ChainModelRequest[] = []
  const invoke = async (request: ChainModelRequest) => {
    sent.push(structuredClone(request))
    request.messages.length = 0
  }
  await callLoggedChainModel(first.session, first.sessions, initial, execution.signal, invoke)
  const repair = prepareChainRepair(initial, '错误输出', '镜头 1 缺少时长')
  await callLoggedChainModel(first.session, first.sessions, repair, execution.signal, invoke)
  expect(repair.request.messages).toMatchObject([
    initial.request.messages[0], { role: 'assistant', content: [{ text: '错误输出' }] },
    { role: 'user', content: [{ text: '镜头 1 缺少时长' }] },
  ])
  await first.close()
  const restored = await open(true)
  const attempts = await readChainInputSnapshots(restored.session)
  expect(attempts).toEqual([initial, repair])
  expect(attempts.map(item => item.request)).toEqual(sent)
  expect(sent.map(request => request.model)).toEqual(['mock', 'mock'])
  await restored.close()
})

it.each(['append', 'flush', 'missing', 'cancel'] as const)('%s 阻断派发，模型零调用', async mode => {
  const { open } = fixture()
  const { session, sessions, prepare, close } = await open()
  const initial = await prepare({ ...base, chain: 'style', intent: { description: '雨' } })
  const controller = new AbortController()
  const call = vi.fn()
  if (mode === 'append') vi.spyOn(session, 'append').mockImplementationOnce(() => { throw new Error('readonly') })
  else {
    vi.spyOn(sessions, 'flush').mockImplementationOnce(async () => {
      if (mode === 'flush') throw new Error('disk full')
      if (mode === 'cancel') controller.abort()
      return mode !== 'missing'
    })
  }
  await expect(callLoggedChainModel(session, sessions, initial, controller.signal, call)).rejects.toMatchObject(
    mode === 'cancel' ? { name: 'AbortError' } : { code: 'HUA_CHAIN_SESSION_LOG_FAILED' },
  )
  expect(call).not.toHaveBeenCalled()
  await close()
})

it('各链只装配声明的资料，审阅取成功候选，看片按授权区间读取附件', async () => {
  const { open, services, storyboard, execution, model } = fixture()
  const { prepare, close } = await open()
  const { documents, chains, storyAssets, readMedia, styleProfiles } = services
  const manifest = vi.spyOn(storyAssets, 'manifest')
  const doc = documents.create(scope, { kind: 'script', title: '剧本', content: '夜航', author: 'person' })
  const script = { documentId: doc.id, version: 1 }
  const current = styleProfiles.save(scope, profile, null)
  const screenplay = await prepare({
    ...base, chain: 'screenplay', intent: { instruction: '续写', target, source: script, draft: script, continuity: [script] },
  })
  expect(screenplay.context.documents.map(item => item.content)).toEqual(['夜航', '夜航', '夜航'])
  expect(JSON.stringify(screenplay.request.messages)).not.toContain(target.title)
  const style = await prepare({ ...base, chain: 'style', intent: { script, current } })
  expect(style.context.profile).toEqual(current)
  expect(manifest).not.toHaveBeenCalled()
  const extraction = await prepare({ ...base, chain: 'assets_extract', intent: { script, assets: {} } })
  expect(extraction.context.assets).toBeDefined()
  const board = await prepare({ ...base, chain: 'storyboard', intent: { script, draft: storyboard, assets: {}, target } })
  expect(board.context.documents.map(item => item.content)).toEqual(['夜航', '渡口'])
  expect(board.context.profile).toBeUndefined()
  expect(manifest).toHaveBeenCalledTimes(2)
  expect(readMedia).not.toHaveBeenCalled()
  const segment = { mediaId: newMediaObjectId(), fromMs: 500, toMs: 800 }
  const watch = await prepare({ ...base, locale: 'en', chain: 'watch', intent: { segments: [segment] } })
  expect(readMedia).toHaveBeenCalledWith(scope, segment, model.inputModalities, execution.signal)
  expect(watch.request.messages[0]?.content[1]).toEqual({ type: 'text', text: '[Attachment 1 | upload_1]' })
  expect(JSON.stringify(watch.request.messages)).not.toContain(segment.mediaId)
  const runId = newChainRunId()
  chains.get.mockReturnValue({
    id: runId, jobId: brandString<NonNullable<ChainRun['jobId']>>('job'), scope, chain: 'watch',
    status: 'succeeded', seq: 3, stage: 'running', attempt: 1, application: 'none', progress: { completed: 1, total: 1 },
  })
  const review = (kind: 'watch' | 'plan') => prepare({
    ...base, chain: 'review', intent: { storyboard, shotIds, subject: { kind, runId } },
  })
  await expect(review('watch')).rejects.toMatchObject({ code: 'HUA_CHAIN_INVALID_INPUT' })
  chains.outcome.mockReturnValue({
    runId, status: 'succeeded', candidate: { chain: 'watch', observations: [] },
    receipts: [], diagnostics: [], usage: { currency: 'CNY', amount: 0, metrics: {} },
  })
  await expect(review('plan')).rejects.toMatchObject({ code: 'HUA_CHAIN_INVALID_INPUT' })
  expect(JSON.stringify((await review('watch')).request.messages[0]?.content)).toContain('observations')
  expect(services.generation.spec).not.toHaveBeenCalled()
  await close()
})

it('跨域文档、过期风格、空附件与缺失模块都不能生成快照', async () => {
  const { open, services, storyboard } = fixture()
  const { prepare, close } = await open()
  const other = { ...scope, id: newProjectId() }
  await expect(prepare({ ...base, scope: other, chain: 'style', intent: { script: storyboard } }))
    .rejects.toMatchObject({ code: 'HUA_CHAIN_FORBIDDEN' })
  const current = services.styleProfiles.save(scope, profile, null)
  services.styleProfiles.save(scope, profile, current.rev)
  await expect(prepare({ ...base, chain: 'style', intent: { description: '雨夜', current } }))
    .rejects.toMatchObject({ code: 'HUA_CHAIN_STALE_INPUT' })
  services.readMedia.mockResolvedValueOnce([])
  await expect(prepare({
    ...base, chain: 'watch', intent: { segments: [{ mediaId: newMediaObjectId(), fromMs: 0, toMs: 500 }] },
  })).rejects.toMatchObject({ code: 'HUA_CHAIN_MEDIA_UNAVAILABLE' })
  vi.spyOn(services.promptPacks, 'list').mockReturnValueOnce([])
  await expect(prepare({ ...base, chain: 'style', intent: { description: '雨夜' } }))
    .rejects.toMatchObject({ code: 'HUA_CHAIN_PACK_INVALID' })
  await close()
})

it('拒绝向其他会话写入，并在所属会话确认落盘后才派发', async () => {
  const { open, execution } = fixture()
  const { session, sessions, prepare, close } = await open()
  const initial = await prepare({ ...base, chain: 'style', intent: { description: '雨夜' } })
  const other = { ...initial, request: { ...initial.request, sessionId: SessionId('other') } }
  const call = vi.fn(async () => '已派发')
  await expect(callLoggedChainModel(session, sessions, other, execution.signal, call))
    .rejects.toMatchObject({ code: 'HUA_CHAIN_FORBIDDEN' })
  expect(await readChainInputSnapshots(session)).toEqual([])
  const gate = Promise.withResolvers<undefined>()
  const flush = sessions.flush.bind(sessions)
  const pending = vi.spyOn(sessions, 'flush').mockImplementationOnce(async owner => {
    await gate.promise
    return flush(owner)
  })
  const result = callLoggedChainModel(session, sessions, initial, execution.signal, call)
  expect(pending).toHaveBeenCalledWith(session)
  expect(call).not.toHaveBeenCalled()
  gate.resolve(undefined)
  await expect(result).resolves.toBe('已派发')
  expect(call).toHaveBeenCalledExactlyOnceWith(initial.request, execution.signal)
  await close()
})

const rates = { currency: 'CNY', input: 2, cacheRead: 1, cacheWrite: 4, output: 10 }
const limits = { maxRepairs: 2, maxInputTokens: 1000, maxTokens: 100 }

it('按镜头、修复次数和最贵输入类别估算，缺价或不可表示的上限不放行', () => {
  const request: ChainRequest = {
    ...base, chain: 'review', intent: {
      shotIds: [...shotIds, ShotIdSchema.parse('sh_1002')],
      storyboard: fixture().storyboard, subject: { kind: 'watch', runId: newChainRunId() },
    },
  }
  expect(estimateChainRun(request, limits, rates)).toEqual({
    currency: 'CNY', amount: 0.03, metrics: { units: 2, calls: 6, inputTokens: 6000, outputTokens: 600 },
  })
  for (const price of [undefined, { ...rates, input: -1 }, { ...rates, output: Infinity }, { ...rates, currency: '' }]) {
    expect(() => estimateChainRun(request, limits, price)).toThrow('HUA_CHAIN_ESTIMATE_UNAVAILABLE')
  }
  expect(() => estimateChainRun(request, { ...limits, maxRepairs: -1 }, rates)).toThrow('HUA_CHAIN_INVALID_INPUT')
  expect(() => estimateChainRun(request, { ...limits, maxTokens: Number.MAX_SAFE_INTEGER }, rates))
    .toThrow('HUA_CHAIN_ESTIMATE_UNAVAILABLE')
})

it('分段报价绑定实际媒体、协议与单价，同一材料可复核，拒绝撤销、降额和变价', async () => {
  const { open, services, model, execution } = fixture()
  const { session } = await open()
  const mediaId = newMediaObjectId()
  const segments = [{ mediaId, fromMs: 0, toMs: 20 }, { mediaId, fromMs: 20, toMs: 50 }]
  const request: ChainRequest = { ...base, chain: 'watch', intent: { segments } }
  const price = { ...rates }
  const binding = { ...execution, session, services, model, limits, price: () => price, inputTokens: () => 999 }
  const prepare = () => prepareChainQuote({ request, initiator: { author: 'person' } }, binding)
  const quote = await prepare()
  expect(quote.estimate.metrics).toMatchObject({ units: 2, calls: 6 })
  expect(quote.units.map(unit => unit.context.media)).toEqual(segments.map(segment => [segment]))
  expect(quote.units[0]?.request.maxTokens).toBe(100)
  expect((await prepare()).digest).toBe(quote.digest)
  const grant = { digest: quote.digest, ...quote.estimate }
  const policy = { ...binding, approval: () => grant }
  checkChainApproval(quote, policy)
  segments[0]!.toMs = 15
  expect(quote.units[0]?.context.media[0]).toMatchObject({ toMs: 20 })
  const changed = await prepare()
  expect(() => checkChainApproval(changed, policy)).toThrow('HUA_CHAIN_APPROVAL_REQUIRED')
  expect(() => checkChainApproval(quote, { ...policy, approval: () => undefined })).toThrow('HUA_CHAIN_APPROVAL_REQUIRED')
  expect(() => checkChainApproval(quote, { ...policy, approval: () => ({ ...grant, amount: 0 }) }))
    .toThrow('HUA_CHAIN_BUDGET_EXCEEDED')
  price.cacheRead = 0.5
  expect(() => checkChainApproval(quote, policy)).toThrow('HUA_CHAIN_APPROVAL_REQUIRED')
  expect(await readChainInputSnapshots(session)).toEqual([])
})
