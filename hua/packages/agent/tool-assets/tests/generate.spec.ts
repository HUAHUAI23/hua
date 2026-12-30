/** 两次模型工具调用经过真实链工具、审批策略、画布与流程服务，替身只返回提取候选和生成回执。 */
import { isDeepStrictEqual } from 'node:util'
import { createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import UserQuestionService, { type AskUserQuestionRequest } from '@deepseek-ai/dsh-user-questions'
import type { ChainRunId } from '@hua/chains'
import { compilePlanGraph } from '@hua/compiler'
import { DocumentIdSchema, ModelKeySchema, ShotIdSchema } from '@hua/contracts'
import { installBindings, pendingImages } from '@hua/story-assets'
import * as flows from '@hua/flows'
import type { GenTask, GenTasks } from '@hua/gen-tasks'
import * as generation from '@hua/generation'
import { openAIImageSpec } from '@hua/generation-openai-images'
import { newGenTaskId, newMediaObjectId } from '@hua/ids'
import { expect, it, vi } from 'vitest'
import { assetCandidateId, createChainToolHost } from '../../tool-chains/tests/fixture.ts'
import * as plugin from '../src/index.ts'

async function setup() {
  const names = ['林雾', '夏舟']
  const host = await createChainToolHost({ executors: {
    assets_extract: async () => ({
      status: 'succeeded', diagnostics: [], usage: { currency: 'USD', amount: 0.1, metrics: { tokens: 10 } },
      candidate: { chain: 'assets_extract', items: names.map((name, i) => ({
        itemId: assetCandidateId(`candidate-${i}`), evidence: name,
        input: { type: 'character', name, description: i ? '长发' : '短发', createOnly: true },
      })) },
    }),
  } })
  const { ctx, documents, storyAssets, styleProfiles, openAgent, invoke } = host
  ctx.provide('documents', documents)
  ctx.provide('storyAssets', storyAssets)
  ctx.provide('styleProfiles', styleProfiles)
  const getMedia = vi.fn<() => { status: string; mime: string } | undefined>(() => ({ status: 'ready', mime: 'image/png' }))
  ctx.provide('mediaStore', { get: getMedia, ref: vi.fn(), unref: vi.fn() })
  ctx.provide('mediaDerive', { derive: vi.fn() })
  Object.assign(ctx.connections, { resolveSource: () => 'byok', selector: { candidates: () => [{}] } })
  await ctx.plugin(generation)
  ctx.generation.models.register(openAIImageSpec)
  const tasks = new Map<string, GenTask>()
  const create = vi.fn<GenTasks['create']>(input => {
    const validated = ctx.generation.validate(input.draft)
    const task: GenTask = {
      ...input, id: newGenTaskId(), model: validated.model, config: validated.config, status: 'queued',
      statusVersion: 1, attempt: 0, resources: [], estimate: ctx.generation.estimate(validated),
      createdAt: 1, updatedAt: 1, deadlineAt: 999,
    }
    tasks.set(task.id, task)
    return task
  })
  const outcomes: GenTask['status'][] = []
  const settle = (task: GenTask, status: GenTask['status']) => {
    const current = { ...task, status, statusVersion: task.statusVersion + 1,
      resources: status === 'succeeded' ? [{ role: 'output', slot: 'image', ordinal: 0, mediaId: newMediaObjectId() }] : [] }
    tasks.set(task.id, current)
    ctx.emit('hua/task/settled', current, task.status)
  }
  ctx.provide('genTasks', {
    create, get: (id: string) => tasks.get(id),
    list: ({ origin }: { origin: GenTask['origin'] }) => [...tasks.values()].filter(task => isDeepStrictEqual(task.origin, origin)),
    attachJob(id: string) {
      const task = tasks.get(id)
      if (!task) throw new Error('Missing submitted task')
      const status = outcomes.shift() ?? 'succeeded'
      if (status !== 'queued') settle(task, status)
      return id
    },
  })
  await ctx.plugin(flows)
  const agent = await openAgent('asset-images')
  const bindings = { inject: ['huaDb', 'genTasks', 'canvas', 'storyAssets', 'styleProfiles'], apply: installBindings }
  const registration = ctx.plugin(bindings)
  await agent.ctx.plugin(plugin)
  await registration
  const { id } = ctx.canvas.create({ title: '渡口' })
  ctx.canvas.bindSession(id, agent.session.id)
  ctx.canvas.apply(id, [{ op: 'set_generation_default', kind: 'image', choice: { model: openAIImageSpec.key, params: {} } }], { author: 'person', clientId: 'fixture' })
  const scope = { kind: 'canvas', id } as const
  styleProfiles.save(scope, { summary: '手绘', image: { prompt: '水墨', negativePrompt: '霓虹色' }, video: { prompt: '长镜头' } }, null)
  const approval = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  const calls: string[] = []
  const call = (name: string, args: object) => {
    calls.push(name)
    return invoke(agent, name, args)
  }
  const draw = (refs = names) => call('generate_asset_images', { refs, request: '白底正面' })
  return { ...host, getMedia, bindings, registration, agent, scope, approval, names, calls, call, draw, create, outcomes, settle, tasks }
}

it('未设默认值的资产图只在没有指定模型时要求先选，核价不提交', async () => {
  const { ctx, scope, call, storyAssets, create } = await setup()
  ctx.canvas.apply(scope.id, [{ op: 'set_generation_default', kind: 'image', choice: null }], { author: 'person', clientId: 'fixture' })
  storyAssets.upsert(scope, { type: 'character', name: '林雾' }, { author: 'person' })
  const refs = ['林雾']
  expect((await call('estimate_asset_images', { refs })).error?.message).toContain('canvas_set_default')
  const request = { refs, model: openAIImageSpec.key }
  expect((await call('estimate_asset_images', request)).isError).toBe(false)
  expect(create).not.toHaveBeenCalled()
  expect((await call('generate_asset_images', request)).isError).toBe(false)
  expect(create).toHaveBeenCalledOnce()
  expect(ctx.canvas.read(scope.id).generationDefaults?.image).toBeUndefined()
})

it('资产图仅换模型时用原尺寸表换算目标尺寸，报价与节点和任务一致', async () => {
  const { ctx, scope, call, storyAssets, create } = await setup()
  const source = ModelKeySchema.parse('image/test/source')
  const model = ModelKeySchema.parse('image/test/target')
  for (const [key, size] of [[source, '2304x1536'], [model, '1536x1024']] as const) {
    ctx.generation.models.register({ ...openAIImageSpec, key, ui: { fields: [], defaults: {}, frame: {
      resolutionKey: 'size', resolutions: [{ value: '2K', label: '2K' }], ratios: [{ value: '3:2', label: '3:2' }],
      sizes: { '2K': { '3:2': size } },
    } } })
  }
  const person = { author: 'person', clientId: 'test' } as const
  ctx.canvas.apply(scope.id, [{ op: 'set_generation_default', kind: 'image',
    choice: { model: source, params: { size: '2304x1536' } } }], person)
  storyAssets.upsert(scope, { type: 'character', name: '林雾' }, { author: 'person' })
  const request = { refs: ['林雾'], model, userOverride: true }
  const result = await call('estimate_asset_images', request)
  if (typeof result.value !== 'string') throw new Error('缺少估价')
  expect(JSON.parse(result.value)).toMatchObject({ items: [{ resolution: '2K', ratio: '3:2' }] })
  expect((await call('generate_asset_images', request)).isError).toBe(false)
  expect(create.mock.calls[0]?.[0].draft.params).toMatchObject({ size: '1536x1024' })
  expect(ctx.canvas.read(scope.id).nodes[0]?.data).toMatchObject({ model, params: { size: '1536x1024' } })
})

it.each([false, true])('只读核价按资产状态去重并跳过已有主图和在途任务，与提交数量和金额一致，直接生成 %s', async direct => {
  const { ctx, agent, scope, names, call, draw, approval, create, storyAssets, outcomes } = await setup()
  ctx.huaPolicy.setDirect(agent.session, direct)
  for (const name of names) storyAssets.upsert(scope, { type: 'character', name }, { author: 'person' })
  const refs = [names[0]!, '@林雾', '@夏舟']
  const quote = async (): Promise<unknown> => {
    const result = await call('estimate_asset_images', { refs, request: '白底正面' })
    expect(result.isError).toBe(false)
    if (typeof result.value !== 'string') throw new Error('缺少估价')
    return JSON.parse(result.value)
  }
  const saved = ctx.canvas.read(scope.id)
  const preview = await quote()
  expect(preview).toMatchObject({ count: 2, items: [{ ref: names[0] }, { ref: '@夏舟' }], skipped: [] })
  expect(create).not.toHaveBeenCalled()
  expect(approval).not.toHaveBeenCalled()
  expect(ctx.canvas.read(scope.id)).toEqual(saved)
  outcomes.push('succeeded', 'queued')
  expect((await draw(refs)).isError).toBe(false)
  expect(create).toHaveBeenCalledTimes(2)
  const amounts = create.mock.calls.map(([input]) => ctx.generation.estimate(ctx.generation.validate(input.draft)).amount)
  expect(preview).toMatchObject({ estimate: { amount: amounts[0]! + amounts[1]! } })
  expect(await quote()).toMatchObject({ count: 0, items: [], skipped: [expect.stringContaining('已有图片'), expect.any(String)], estimate: { amount: 0 } })
  expect(approval).toHaveBeenCalledTimes(direct ? 0 : 1)
})

it('抽出剧本里的角色并给每个人画一张定妆照', async () => {
  const { ctx, scope, names, calls, call, draw, approval, create, documents, storyAssets } = await setup()
  const doc = documents.create(scope, { kind: 'script', title: '渡口', author: 'person', content: '短发林雾遇见长发夏舟。' })
  const extracted = await call('extract_assets', { script: { documentId: doc.id, version: 1 } })
  expect(extracted).toMatchObject({ isError: false })
  const { runId } = extracted.value as { runId: ChainRunId }
  // 用户在候选卡片上勾选角色。
  names.forEach((_, i) => ctx.chains.apply(runId, { kind: 'asset', itemId: assetCandidateId(`candidate-${i}`) }, { author: 'person' }))
  const result = await draw([names[0]!, '@林雾', '@夏舟'])
  expect(result).toMatchObject({ isError: false, value: { results: [
    { status: 'succeeded' }, { status: 'succeeded' },
  ] } })
  expect(calls).toEqual(['extract_assets', 'generate_asset_images'])
  expect(approval).toHaveBeenCalledOnce()
  expect(create).toHaveBeenCalledTimes(2)
  const nodes = ctx.canvas.read(scope.id).nodes
  expect(nodes).toHaveLength(2)
  for (const [i, node] of nodes.entries()) {
    expect(node.data).toMatchObject({ nodeType: 'image_generation', mediaView: { versions: [expect.any(Object)] } })
    const asset = storyAssets.list(scope).find(item => item.name === names[i])!
    const prompt = create.mock.calls[i]![0].draft.params?.prompt
    for (const phrase of [asset.description, '水墨', '避免：霓虹色', '白底正面']) expect(prompt).toContain(phrase)
    expect(storyAssets.get(asset.id).images).toMatchObject([{ isPrimary: true }])
  }
})

it('未结算就返回各项节点和任务，后台回执区分已关联图片与可重试状态', async () => {
  const { agent, scope, names, storyAssets, outcomes, draw, settle, tasks, create } = await setup()
  const assets = names.map(name => storyAssets.upsert(scope, { name, type: 'character' }, { author: 'person' }))
  outcomes.push('queued', 'queued')
  const submitted = await draw()
  const pending = [...tasks.values()]
  expect(pending).toHaveLength(2)
  expect(submitted.value).toMatchObject({ results: pending.map((task, i) => ({
    ref: names[i], status: 'queued', nodeId: task.origin.nodeId, taskId: task.id, jobId: task.id,
  })) })
  expect((await draw()).isError).toBe(true)
  expect(create).toHaveBeenCalledTimes(2)
  const [first, second] = pending
  settle(first!, 'succeeded')
  const image = storyAssets.get(assets[0]!.id).images[0]!
  const receipt = (task: GenTask) => agent.ctx.bail('hua/task/describe-result', tasks.get(task.id)!)
  const success = receipt(first!)
  expect(success?.summary).toContain(image.refKey)
  expect(success?.result).toMatchObject({ nodeId: first!.origin.nodeId, status: 'succeeded', imageRef: image.refKey })
  expect(tasks.get(second!.id)?.status).toBe('queued')
  settle(second!, 'failed')
  const variant = storyAssets.get(assets[1]!.id).variants[0]!.refKey
  const failure = receipt(second!)
  expect(failure?.summary).toContain('只提交失败项 ' + variant)
  expect(failure?.result).toMatchObject({ ref: variant, nodeId: second!.origin.nodeId, status: 'failed' })
  expect((await draw([variant])).value).toMatchObject({ results: [{ status: 'succeeded', ref: variant }] })
  expect(create).toHaveBeenCalledTimes(3)
})

it.each([false, true])('提交首项时停止，保留迟到的首张图且不再提交下一项，直接生成 %s', async direct => {
  const { ctx, agent, bindings, registration, scope, storyAssets, names, outcomes, create, tasks, settle, approval, draw } = await setup()
  ctx.huaPolicy.setDirect(agent.session, direct)
  const assets = names.map(name => storyAssets.upsert(scope, { name, type: 'character' }, { author: 'person' }))
  outcomes.push('queued', 'queued')
  const stop = new AbortController()
  ctx.on('hua/canvas/run-state', () => { if (tasks.size === 1) stop.abort() })
  const replay = (signal: AbortSignal) => executeModelToolFixture(ctx, {
    agent, name: 'generate_asset_images', callId: ToolCallId('stop-batch'), arguments: { refs: names }, signal,
  })
  await replay(stop.signal)
  expect(stop.signal.aborted).toBe(true)
  expect(approval).toHaveBeenCalledTimes(direct ? 0 : 1)
  expect(create).toHaveBeenCalledOnce()
  const [first] = tasks.values()
  settle(first!, 'succeeded')
  expect(storyAssets.get(assets[0]!.id).images).toHaveLength(1)
  expect(storyAssets.get(assets[1]!.id).images).toHaveLength(0)
  await registration.dispose()
  await ctx.plugin(bindings)
  const nodes = ctx.canvas.read(scope.id).nodes
  const quote = vi.spyOn(ctx.generation, 'quote')
  expect(await replay(new AbortController().signal)).toMatchObject({ isError: true })
  expect(create).toHaveBeenCalledOnce()
  expect(approval).toHaveBeenCalledTimes(direct ? 0 : 1)
  expect(quote).not.toHaveBeenCalled()
  expect(ctx.canvas.read(scope.id).nodes).toEqual(nodes)
  expect((await draw()).value).toMatchObject({ results: [{ ref: names[1], status: 'queued' }] })
  expect(create).toHaveBeenCalledTimes(2)
  expect(approval).toHaveBeenCalledTimes(direct ? 0 : 2)
})

it.each([false, true])('只补画失败项，保留已成功的任务与图片，直接生成 %s', async direct => {
  const { ctx, agent, scope, storyAssets, names, outcomes, draw, create } = await setup()
  ctx.huaPolicy.setDirect(agent.session, direct)
  const assets = names.map(name => storyAssets.upsert(scope, { name, type: 'character' }, { author: 'person' }))
  outcomes.push('succeeded', 'failed')
  expect((await draw()).value).toMatchObject({ results: [{ status: 'succeeded' }, { status: 'failed' }] })
  const first = storyAssets.get(assets[0]!.id).images
  expect((await draw()).value).toMatchObject({ results: [{ ref: names[1], status: 'succeeded' }] })
  expect(create).toHaveBeenCalledTimes(3)
  expect(ctx.canvas.read(scope.id).nodes).toHaveLength(3)
  expect(storyAssets.get(assets[0]!.id).images).toEqual(first)
  expect((await draw()).isError).toBe(true)
  expect(create).toHaveBeenCalledTimes(3)
})

it.each([false, true])('首项入队后第二项描述已变，需重新报价且只补画第二项，直接生成 %s', async direct => {
  const { ctx, agent, scope, storyAssets, names, create, tasks, draw } = await setup()
  ctx.huaPolicy.setDirect(agent.session, direct)
  const person = { author: 'person' } as const
  for (const name of names) storyAssets.upsert(scope, { name, type: 'character' }, person)
  const dispose = ctx.on('hua/canvas/run-state', () => {
    if (tasks.size === 1) {
      dispose()
      storyAssets.upsert(scope, { name: names[1]!, type: 'character', description: '改为短发' }, person)
    }
  })
  expect((await draw()).value).toMatchObject({ results: [
    { status: 'succeeded' }, { status: 'failed', detail: '未提交，请核对资产和生成参数后重新报价' },
  ] })
  expect(create).toHaveBeenCalledOnce()
  expect((await draw()).value).toMatchObject({ results: [{ ref: names[1], status: 'succeeded' }] })
  expect(create).toHaveBeenCalledTimes(2)
  expect(create.mock.calls[1]![0].draft.params?.prompt).toContain('改为短发')
})

it('拒绝批准或审批时修改资产不会放置节点或提交任务', async () => {
  const { ctx, scope, storyAssets, approval, draw, create } = await setup()
  const input = { name: '林雾', type: 'character' } as const
  storyAssets.upsert(scope, input, { author: 'person' })
  approval.mockResolvedValueOnce('rejected').mockImplementationOnce(async () => {
    storyAssets.upsert(scope, { ...input, description: '换装' }, { author: 'person' })
    return 'allowed-once'
  })
  expect((await draw(['林雾'])).isError).toBe(true)
  expect((await draw(['林雾'])).isError).toBe(true)
  expect(approval).toHaveBeenCalledTimes(2)
  expect(ctx.canvas.read(scope.id).nodes).toEqual([])
  expect(create).not.toHaveBeenCalled()
})

it('会话关闭期间任务重试成功，重开只关联一次，用户移除后不重复挂图', async () => {
  const { ctx, scope, agent, storyAssets, bindings, registration, draw, tasks, settle, outcomes, create } = await setup()
  const asset = storyAssets.upsert(scope, { name: '阿雨', type: 'character' }, { author: 'person' })
  outcomes.push('failed')
  await draw([asset.refKey])
  const [failed] = tasks.values()
  expect(failed?.status).toBe('failed')
  await registration.dispose()
  settle(failed!, 'succeeded')
  expect(storyAssets.get(asset.id).images).toEqual([])
  const reopened = ctx.plugin(bindings)
  await reopened
  const images = storyAssets.get(asset.id).images
  expect(images).toHaveLength(1)
  const receipt = () => agent.ctx.bail('hua/task/describe-result', tasks.get(failed!.id)!)
  expect(receipt()?.result.imageRef).toBe(images[0]!.refKey)
  storyAssets.removeImage(images[0]!.id)
  await reopened.dispose()
  await ctx.plugin(bindings)
  ctx.emit('hua/task/settled', tasks.get(failed!.id)!, 'running')
  expect(receipt()?.result.imageRef).toBeUndefined()
  expect(storyAssets.get(asset.id).images).toEqual([])
  expect(create).toHaveBeenCalledOnce()
})

it('显式重画替换主图并保留旧图，结果不确定时不再次扣费', async () => {
  const { scope, storyAssets, call, outcomes, create } = await setup()
  const asset = storyAssets.upsert(scope, { name: '渡口', type: 'scene' }, { author: 'person' })
  const primary = storyAssets.addImage(asset.defaultVariantId, newMediaObjectId())
  const redraw = () => call('generate_asset_images', { refs: [asset.refKey], regenerate: true })
  const redrawn = await redraw()
  const imageRef = storyAssets.get(asset.id).images[1]!.refKey
  expect(redrawn.value).toMatchObject({ results: [{ imageRef }] })
  expect((redrawn.value as { summary: string }).summary).toContain(imageRef)
  expect(storyAssets.get(asset.id).images).toMatchObject([{ id: primary.id, isPrimary: false }, { isPrimary: true }])
  expect((await call('adopt_asset_image', { ref: imageRef })).isError).toBe(false)
  expect(storyAssets.get(asset.id).images.find(image => image.isPrimary)?.refKey).toBe(imageRef)
  outcomes.push('unknown')
  expect((await redraw()).value).toMatchObject({ results: [{ status: 'unknown' }] })
  expect((await redraw()).isError).toBe(true)
  expect(create).toHaveBeenCalledTimes(2)
})

it.each([{}, { resultPolicy: 'primary' }])('普通补图只为缺图的造型报价并派发 %j', async options => {
  const { ctx, scope, storyAssets, call, create, names } = await setup()
  const [first, second] = names.map(name => storyAssets.upsert(scope, { name, type: 'character' }, { author: 'person' }))
  const original = storyAssets.addImage(first!.defaultVariantId, newMediaObjectId())
  const quote = vi.spyOn(ctx.generation, 'quote')
  const result = await call('generate_asset_images', { refs: [...names, second!.refKey], operation: 'create', ...options })
  expect(result.value).toMatchObject({ results: [{ ref: names[1], status: 'succeeded' }] })
  expect(quote).toHaveBeenCalled()
  for (const [task] of quote.mock.calls) expect(task.params.prompt).toContain(names[1])
  expect(create).toHaveBeenCalledOnce()
  expect(storyAssets.get(first!.id).images).toEqual([original])
})

it('修改前核对主图和模型能力，批准时换图不派发', async () => {
  const { ctx, scope, storyAssets, call, create, approval, getMedia } = await setup()
  const asset = storyAssets.upsert(scope, { name: '阿雪', type: 'character' }, { author: 'person' })
  const edit = () => call('generate_asset_images', { refs: [asset.refKey], operation: 'edit', request: '改成短发' })
  const quote = vi.spyOn(ctx.generation, 'quote')
  expect(JSON.stringify((await edit()).content)).toContain('没有主图')
  storyAssets.addImage(asset.defaultVariantId, newMediaObjectId())
  getMedia.mockReturnValueOnce(undefined)
  expect(JSON.stringify((await edit()).content)).toContain('原图不可用')
  const models = ctx.generation.listModels()
  vi.spyOn(ctx.generation, 'listModels').mockReturnValueOnce(models.map(model => ({
    ...model, capabilities: { ...model.capabilities, supportsReferenceImages: false },
  })))
  expect(JSON.stringify((await edit()).content)).toContain('支持参考图')
  expect(approval).not.toHaveBeenCalled()
  expect(quote).not.toHaveBeenCalled()
  approval.mockImplementationOnce(async () => {
    storyAssets.addImage(asset.defaultVariantId, newMediaObjectId(), { isPrimary: true })
    return 'allowed-once'
  })
  expect((await edit()).isError).toBe(true)
  expect(approval).toHaveBeenCalledOnce()
  expect(create).not.toHaveBeenCalled()
  expect(ctx.canvas.read(scope.id).nodes).toEqual([])
})

it('修改默认替换，候选可读、采用或放弃，附加图不动主图', async () => {
  const { ctx, agent, scope, storyAssets, call, create } = await setup()
  const asset = storyAssets.upsert(scope, { name: '小白', type: 'character' }, { author: 'person' })
  const refs = [asset.refKey]
  const old = storyAssets.addImage(asset.defaultVariantId, newMediaObjectId())
  const quote = vi.spyOn(ctx.generation, 'quote')
  await call('generate_asset_images', { refs, operation: 'edit', request: '改成短发' })
  const media = [{ mediaObjectId: old.mediaId, kind: 'image', role: 'reference' }]
  expect(quote).toHaveBeenCalled()
  for (const [task] of quote.mock.calls) expect(task.media).toEqual(media)
  expect(create.mock.calls[0]?.[0].draft.media).toEqual(media)
  expect(ctx.canvas.read(scope.id).nodes[0]?.data).toMatchObject({
    mediaSlots: { inputImages: [{ required: true, source: { type: 'media_object', mediaObjectId: old.mediaId } }] },
  })
  expect(storyAssets.get(asset.id).images).toMatchObject([{ id: old.id, isPrimary: false }, { isPrimary: true }])
  await call('generate_asset_images', { refs, resultPolicy: 'additional' })
  expect(storyAssets.get(asset.id).images.map(item => item.isPrimary)).toEqual([false, true, false])
  for (const action of ['remove_asset_image', 'adopt_asset_image']) {
    const result = await call('generate_asset_images', { refs, request: '多来几张看看', resultPolicy: 'candidate' })
    const candidate = storyAssets.get(asset.id).candidates![0]!
    expect(result.value).toMatchObject({ results: [{ imageRef: candidate.refKey }] })
    expect((await call('asset_read', { ref: candidate.refKey })).value).toMatchObject({
      asset: { images: [{ candidateReason: 'candidate', isPrimary: false }] },
    })
    expect((await call(action, { ref: candidate.refKey })).isError).toBe(false)
    expect(storyAssets.get(asset.id).candidates).toBeUndefined()
  }
  expect(storyAssets.get(asset.id).images.map(item => item.isPrimary)).toEqual([false, false, false, true])
  expect((await call('generate_asset_images', { refs, resultPolicy: 'bad' })).isError).toBe(true)
  const approvals = (await agent.session.readEvents()).filter(event => event.type === 'hua/approval')
  const target = approvals[0]?.data.targets?.nodes[0]
  expect(target?.name).toContain(old.refKey)
  expect(target).toMatchObject({ thumbnail: { mediaId: old.mediaId, video: false } })
  expect(approvals.map(event => event.data.targets?.nodes[0]?.name)).toContain('候选图 · 角色定妆照 · 小白')
  expect(create).toHaveBeenCalledTimes(4)
})

it('任务排队后手动选图，回执说明为什么转为候选', async () => {
  const { agent, scope, storyAssets, call, tasks, settle, outcomes } = await setup()
  const asset = storyAssets.upsert(scope, { name: '渡口', type: 'scene' }, { author: 'person' })
  outcomes.push('queued')
  await call('generate_asset_images', { refs: [asset.refKey] })
  const chosen = storyAssets.addImage(asset.defaultVariantId, newMediaObjectId())
  const [task] = tasks.values()
  settle(task!, 'succeeded')
  const result = agent.ctx.bail('hua/task/describe-result', tasks.get(task!.id)!)
  expect(result?.summary).toContain('提交后主图已变')
  expect(storyAssets.get(asset.id).images).toEqual([chosen])
})

it('待绑定、状态未知和下载失败的任务都能定位，普通失败才开放补图', async () => {
  const { ctx, scope, storyAssets, outcomes, tasks, draw, create } = await setup()
  const asset = storyAssets.upsert(scope, { name: '雨伞', type: 'prop' }, { author: 'person' })
  const variant = storyAssets.get(asset.id).variants[0]!
  outcomes.push('queued')
  await draw([asset.refKey])
  const task = [...tasks.values()][0]!
  for (const status of ['queued', 'running', 'unknown', 'succeeded', 'failed'] as const) {
    tasks.set(task.id, { ...task, status, ...(status === 'failed' && { errorCode: 'HUA_TASK_DOWNLOAD_FAILED' }) })
    expect(pendingImages(ctx, variant)).toMatchObject([{ taskId: task.id, status }])
    expect((await draw([asset.refKey])).isError).toBe(true)
  }
  expect(create).toHaveBeenCalledOnce()
  tasks.set(task.id, { ...task, status: 'failed' })
  expect(pendingImages(ctx, variant)).toEqual([])
  expect((await draw([asset.refKey])).isError).toBe(false)
})

async function visualFixture() {
  const host = await setup()
  const { ctx, documents, scope, storyAssets, call } = host
  const looks = ['林雾', '渡口', '雨伞', '婚戒'].map((name, i) => {
    const asset = storyAssets.upsert(scope, { name, type: i === 0 ? 'character' : i === 1 ? 'scene' : 'prop' }, { author: 'person' })
    return storyAssets.get(asset.id).variants[0]!
  })
  const doc = documents.create(scope, {
    kind: 'storyboard', title: '渡口', author: 'person',
    content: '#shot 1 [sh_aaaa]\nduration: 4s\n---\n@林雾 在 @渡口 打开 @雨伞\n#shot 2 [sh_bbbb]\nduration: 4s\n---\n@婚戒 特写',
  })
  const args = { documentId: doc.id, shotIds: ['sh_aaaa'], stage: 'video' }
  const check = (options: object = {}) => call('check_visual_inputs', { ...args, ...options })
  const ask = vi.fn(async ({ questions }: AskUserQuestionRequest) => ({
    answers: [{ id: questions[0]!.id, selected: ['仅本次忽略并继续'] }],
  }))
  await ctx.plugin(UserQuestionService)
  ctx.on('user-questions/request', request => ask(request))
  const record = (choice: Awaited<ReturnType<typeof check>>) => {
    const message = createToolResultMessage({ callId: ToolCallId('visuals'), content: choice.content, isError: false })
    host.agent.session.append('tool/result', { turn: 0, step: 0, message, meta: choice.meta! }, { surfaceOp: 'append' })
  }
  return { ...host, looks, refs: looks.map(item => item.refKey), doc, check, ask, record }
}

it('只对选中镜头的缺图提问，忽略仅适用于指定造型、阶段和当前目标', async () => {
  const { agent, ask, check, refs, approval, create, record } = await visualFixture()
  const first = await check({ askRefs: [refs[3]] })
  expect(first.value).toMatchObject({ missing: refs.slice(0, 3) })
  expect(ask).not.toHaveBeenCalled()
  const choice = await check({ askRefs: [refs[2], refs[3]] })
  expect(choice.value).toMatchObject({ choice: 'ignore', refs: [refs[2]] })
  const question = ask.mock.calls[0]![0].questions[0]!
  expect(question.question).toMatch(/雨伞.*第1镜.*视频/)
  expect(question.question).not.toMatch(/林雾|婚戒/)
  expect(question.detail).toContain('林雾')
  expect(question.detail).not.toContain('婚戒')
  expect(question.options?.map(option => option.label)).toEqual(['自己上传', '让 AI 补图', '仅本次忽略并继续'])
  record(choice)
  expect((await check({ askRefs: [refs[2]] })).value).toMatchObject({ missing: refs.slice(0, 2) })
  expect(ask).toHaveBeenCalledOnce()
  expect((await check({ stage: 'storyboard' })).value).toMatchObject({ missing: refs.slice(0, 3) })
  expect((await check({ shotIds: ['sh_aaaa', 'sh_bbbb'] })).value).toMatchObject({ missing: refs })
  agent.session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '重新做一版' }] }), { surfaceOp: 'append' })
  expect((await check()).value).toMatchObject({ missing: refs.slice(0, 3) })
  expect(approval).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

it.each(['running', 'succeeded'] as const)('答题期间其他造型从排队变为 %s，保留决定并返回最新图片和任务', async status => {
  const { ask, check, refs, record, draw, outcomes, tasks, settle } = await visualFixture()
  outcomes.push('queued')
  await draw([refs[0]!])
  const task = [...tasks.values()][0]!
  ask.mockImplementationOnce(async ({ questions }) => {
    settle(task, status)
    return { answers: [{ id: questions[0]!.id, selected: ['仅本次忽略并继续'] }] }
  })
  const askRefs = [refs[2]]
  const choice = await check({ shotIds: ['sh_aaaa', 'sh_bbbb'], askRefs })
  expect(choice.value).toMatchObject({ choice: 'ignore', refs: askRefs, missing: [refs[1], refs[3]] })
  const update = status === 'running' ? { tasks: [{ status }] } : { tasks: [], images: [{ isPrimary: true }] }
  const { inputs } = choice.meta as { inputs: { ref: string }[] }
  expect(inputs.find(item => item.ref === refs[0])).toMatchObject(update)
  record(choice)
  if (status === 'running') settle(task, 'succeeded')
  expect((await check({ shotIds: ['sh_bbbb', 'sh_aaaa'], askRefs })).value).toMatchObject({ missing: [refs[1], refs[3]] })
  expect(ask).toHaveBeenCalledOnce()
})

it('镜号换序不重复询问，目标内容改变后重新判断', async () => {
  const { ask, check, refs, record, documents, doc } = await visualFixture()
  const askRefs = [refs[2]]
  const shotIds = ['sh_aaaa', 'sh_bbbb']
  record(await check({ shotIds, askRefs }))
  const reversed = await check({ shotIds: shotIds.toReversed(), askRefs })
  expect(reversed.value).toMatchObject({ missing: [refs[0], refs[1], refs[3]] })
  expect(ask).toHaveBeenCalledOnce()
  documents.save(doc.id, documents.read(doc.id).content.replace('打开', '收起'), { author: 'person', expectedVersion: 1 })
  expect((await check({ shotIds })).value).toMatchObject({ missing: refs })
})

it('独立画布节点换序和重复传入都沿用本次忽略', async () => {
  const { ctx, scope, ask, call, refs, record } = await visualFixture()
  const { created } = ctx.canvas.apply(scope.id, ['雨伞', '婚戒'].map(title => ({
    op: 'add_node' as const, tempId: title, node: { nodeType: 'image_generation' as const, title, prompt: '@' + title },
  })), { author: 'person', clientId: 'test' })
  const args = { stage: 'storyboard', askRefs: [refs[2]] }
  const nodeIds = Object.values(created)
  record(await call('check_visual_inputs', { ...args, nodeIds }))
  const reversed = await call('check_visual_inputs', { ...args, nodeIds: [...nodeIds.toReversed(), nodeIds[0]] })
  expect(reversed.value).toMatchObject({ missing: [refs[3]] })
  expect(ask).toHaveBeenCalledOnce()
})

it.each(['任务', '候选', '描述', '用户消息'])('答题期间所问造型的%s变化时拒绝旧答复', async change => {
  const { ask, check, refs, agent, scope, storyAssets, outcomes, draw, call } = await visualFixture()
  const askRefs = [refs[0]!]
  ask.mockImplementationOnce(async ({ questions }) => {
    if (change === '任务') {
      outcomes.push('queued')
      await draw(askRefs)
    } else if (change === '候选') {
      await call('generate_asset_images', { refs: askRefs, resultPolicy: 'candidate' })
    } else if (change === '描述') {
      storyAssets.upsert(scope, { name: '林雾', type: 'character', description: '长发' }, { author: 'person' })
    } else {
      agent.session.append('user/message', createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '换个目标' }] }), { surfaceOp: 'append' })
    }
    return { answers: [{ id: questions[0]!.id, selected: ['仅本次忽略并继续'] }] }
  })
  expect(await check({ askRefs })).toMatchObject({ isError: true, error: { info: { code: 'INVALID_ARGS', name: 'ToolArgsError' } } })
})

it('上传两张原图只为剩余一项估价，正在生成和已绑定均不重复补图', async () => {
  const { ctx, call, draw, refs, check, ask, approval, create, outcomes, tasks, settle } = await visualFixture()
  const quote = vi.spyOn(ctx.generation, 'quote')
  const ids = [newMediaObjectId(), newMediaObjectId()]
  for (const [index, mediaId] of ids.entries()) {
    expect((await call('asset_attach_image', { ref: refs[index], mediaId, isPrimary: true })).isError).toBe(false)
  }
  expect(quote).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  ask.mockImplementationOnce(async ({ questions }) => ({ answers: [{ id: questions[0]!.id, selected: ['让 AI 补图'] }] }))
  const choice = await check({ askRefs: refs })
  expect(choice.value).toMatchObject({ choice: 'generate', refs: [refs[2]], missing: [refs[2]] })
  const { inputs } = choice.value as { inputs: { images: { mediaId: string; isPrimary: boolean }[] }[] }
  expect(inputs.slice(0, 2)).toMatchObject(ids.map(mediaId => ({ images: [{ mediaId, isPrimary: true }] })))
  outcomes.push('queued')
  expect((await draw(refs.slice(0, 3))).value).toMatchObject({ results: [{ ref: refs[2] }] })
  expect(approval).toHaveBeenCalledOnce()
  expect(quote.mock.calls.length).toBeGreaterThan(0)
  for (const [input] of quote.mock.calls) expect(input.params.prompt).toContain('雨伞')
  const task = [...tasks.values()][0]!
  const pending = await check({ askRefs: refs })
  expect(pending.value).toMatchObject({ missing: [] })
  expect(JSON.stringify(pending.content)).toContain(task.id)
  settle(task, 'succeeded')
  expect((await check({ askRefs: refs })).value).toMatchObject({ missing: [] })
  expect(ask).toHaveBeenCalledOnce()
  expect(create).toHaveBeenCalledOnce()
})

it('答题期间上传后不沿用旧答复，拒绝空范围、无效引用和歧义名称', async () => {
  const { ask, check, storyAssets, scope, looks, refs } = await visualFixture()
  for (const args of [{ shotIds: [] }, { shotIds: ['sh_dead'] }, { askRefs: [] }, { askRefs: ['bogus'] }, { documentId: '' }]) {
    expect((await check(args)).isError).toBe(true)
  }
  ask.mockImplementationOnce(async ({ questions }) => {
    storyAssets.addImage(looks[0]!.id, newMediaObjectId())
    return { answers: [{ id: questions[0]!.id, selected: ['让 AI 补图'] }] }
  })
  expect((await check({ askRefs: [refs[0]] })).isError).toBe(true)
  storyAssets.upsert(scope, { name: '林雾', type: 'prop' }, { author: 'person' })
  expect((await check({ askRefs: refs })).isError).toBe(true)
  expect(ask).toHaveBeenCalledOnce()
})

it('首帧和视频按各自提示词找造型，默认主图不掩盖雨衣缺图', async () => {
  const { ctx, check, call, scope, storyAssets, documents, doc, looks, refs } = await visualFixture()
  const asset = storyAssets.get(looks[0]!.assetId)
  storyAssets.addImage(asset.defaultVariantId, newMediaObjectId())
  await call('create_variant', { ref: asset.refKey, stateKey: 'rain', title: '雨衣' })
  const rain = storyAssets.get(asset.id).variants[1]!
  documents.save(doc.id, '#shot 1 [sh_aaaa]\nduration: 4s\n---\n@林雾 穿上雨衣\n--- keyframe ---\n@渡口',
    { author: 'person', expectedVersion: 1 })
  expect((await check({ stage: 'storyboard' })).value).toMatchObject({ missing: [refs[1]] })
  expect((await check()).value).toMatchObject({ missing: [rain.refKey, refs[1]] })
  const { created } = ctx.canvas.apply(scope.id, [{ op: 'add_node', tempId: 'still', node: {
    nodeType: 'image_generation', title: '雨夜', model: openAIImageSpec.key, prompt: '@' + rain.refKey,
  } }], { author: 'person', clientId: 'test' })
  const result = await call('check_visual_inputs', { stage: 'storyboard', nodeIds: [created.still] })
  expect(result.value).toMatchObject({ missing: [rain.refKey] })
  expect(JSON.stringify(result.content)).toContain('雨夜')
})

it('缺图引用经编译消失后，首帧和视频节点均要求按原分镜核对', async () => {
  const { ctx, scope, agent, call, ask, doc, storyAssets, looks, check, refs } = await visualFixture()
  expect(ctx.tools.get('check_visual_inputs', agent)?.description).toMatch(/createdBy=plan.*documentId.*shotIds.*nodeIds/)
  const asset = storyAssets.get(looks[0]!.assetId)
  const prompt = '@' + asset.refKey + ' 在渡口'
  const plan = compilePlanGraph({
    documentId: DocumentIdSchema.parse(doc.id),
    shots: [{ shotId: ShotIdSchema.parse('sh_aaaa'), ordinal: 1, title: '渡口', body: prompt, keyframe: { prompt } }],
    snapshot: { assets: [asset], voices: [], uploads: [] },
    video: { model: ModelKeySchema.parse('video'), params: {} },
    firstFrame: { model: openAIImageSpec.key, params: {} },
    capabilities: {
      maxReferenceImages: 2, maxReferenceAudio: 0, maxReferenceVideos: 0, maxKeyframeInputs: 1,
      referenceAudioRequiresVisualInput: false, defaultDurationSeconds: 5,
      durations: { text_to_video: [5], reference_images: [5], first_frame: [5] },
    },
    compilerVersion: '1', locale: 'zh-Hans',
  })
  if (!plan.ok) throw new Error(plan.code)
  expect(plan.graph.items[0]!.report.issues).toContainEqual(expect.objectContaining({ code: 'reference_without_image' }))
  if (!ctx.canvas.insertPlan) throw new Error('测试画布缺少分镜插入能力')
  ctx.canvas.insertPlan(scope.id, {
    scope, canvasId: scope.id, expectedFingerprint: ctx.canvas.fingerprint(scope.id), graph: plan.graph,
  }, { author: 'plan', planRunId: 'visuals' })
  const { nodes } = ctx.canvas.read(scope.id)
  for (const stage of ['storyboard', 'video']) {
    const kind = stage === 'storyboard' ? 'image_generation' : 'video_generation'
    const node = nodes.find(item => item.data.nodeType === kind)
    if (node?.data.nodeType !== kind) throw new Error(`画布缺少编译节点 ${kind}`)
    expect(node.data.prompt).not.toContain('@')
    const result = await call('check_visual_inputs', { stage, nodeIds: [node.id] })
    expect(result).toMatchObject({ isError: true, error: { info: { name: 'ToolArgsError', code: 'INVALID_ARGS' } } })
    expect(JSON.stringify(result.content)).toMatch(/documentId.*shotIds/)
    expect((await check({ stage })).value).toMatchObject({ missing: refs.slice(0, 3) })
  }
  expect(ask).not.toHaveBeenCalled()
})

it('直接生成也先遵循用户的上传选择，补图不额外审批', async () => {
  const { ctx, agent, ask, check, refs, draw, approval, create } = await visualFixture()
  ctx.huaPolicy.setDirect(agent.session, true)
  ask.mockImplementationOnce(async ({ questions }) => ({ answers: [{ id: questions[0]!.id, selected: ['自己上传'] }] }))
  expect((await check({ askRefs: [refs[0]] })).value).toMatchObject({ choice: 'upload', refs: [refs[0]] })
  expect(create).not.toHaveBeenCalled()
  expect((await draw([refs[1]!])).isError).toBe(false)
  expect(approval).not.toHaveBeenCalled()
  expect(create).toHaveBeenCalledOnce()
})

it('自由文本澄清不记为忽略，未采用的候选图仍需要用户选择', async () => {
  const { ask, check, refs, call, record } = await visualFixture()
  const args = { askRefs: [refs[1]] }
  await call('generate_asset_images', { refs: args.askRefs, resultPolicy: 'candidate' })
  ask.mockImplementationOnce(async ({ questions }) => ({
    answers: [{ id: questions[0]!.id, selected: [], custom: '忽略会怎样？' }],
  }))
  const answer = await check(args)
  expect(answer.value).toMatchObject({ choice: 'custom', custom: '忽略会怎样？', ignored: [] })
  expect(ask.mock.calls[0]![0].questions[0]!.detail).toContain('待选')
  record(answer)
  expect((await check(args)).value).toMatchObject({ choice: 'ignore', refs: args.askRefs })
  expect(ask).toHaveBeenCalledTimes(2)
})
