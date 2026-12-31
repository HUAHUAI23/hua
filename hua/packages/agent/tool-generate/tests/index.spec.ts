import { Context } from '@deepseek-ai/cordis'
import {
  MemorySessionDataService, mountAgentLoopTestDependencies, mountAgentLoopTestHarness, replaySessionFixture,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { JobId } from '@deepseek-ai/dsh-jobs'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as kit from '@hua/agent-kit'
import { CanvasError, type CanvasGenerationDefaults, type CanvasService } from '@hua/canvas'
import * as connectionPlugin from '@hua/connections'
import { FakeConnectionsService } from '@hua/connections'
import { GenTaskIdSchema, ModelKeySchema, type CanvasEdge, type CanvasNode, type GenTaskStatus } from '@hua/contracts'
import { openTestDatabase } from '@hua/db'
import { ReviewError, type ReviewSummary } from '@hua/media-review'
import * as flows from '@hua/flows'
import { taskApprovalDigest, type GenTask, type GenTasks } from '@hua/gen-tasks'
import * as usage from '@hua/usage'
import { AccountError } from '@hua/account'
import * as generation from '@hua/generation'
import { openAIImageSpec } from '@hua/generation-openai-images'
import { newCanvasId, newConnectionId, newEdgeId, newGenTaskId, newProjectId, newMediaObjectId, newNodeId, newSlotItemId } from '@hua/ids'
import { GOOGLE_GENAI_MODEL_SPECS } from '@hua/generation-google-genai'
import { VOLCENGINE_ARK_MODEL_SPECS, volcengineSeedreamProSpec, volcengineSeedance20Spec, volcengineSeedance25Spec } from '@hua/generation-volcengine-ark'
import { assert, describe, expect, it, onTestFinished, vi } from 'vitest'
import * as plugin from '../src/index.ts'

const sessionId = SessionId('session-image')
const serviceId = newConnectionId()
const callId = ToolCallId('image-1')
const canvasId = newCanvasId()
const nodeId = newNodeId()
const taskId = GenTaskIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b001')
const jobId = JobId('hua-generation-test')
const mediaId = newMediaObjectId()
const image = {
  nodeType: 'image_generation', title: '生图', model: openAIImageSpec.key, prompt: 'private prompt',
  params: { quality: 'high', size: '1536x1024' }, mediaSlots: {}, mediaView: { versions: [] },
} satisfies CanvasNode['data']
const video = {
  nodeType: 'video_generation', title: '视频生成', model: volcengineSeedance20Spec.key, prompt: 'private video prompt',
  params: { durationSeconds: 5, resolution: '720p' }, mediaSlots: {}, mediaView: { versions: [] },
} satisfies CanvasNode['data']

async function setup(status: GenTaskStatus = 'queued', kind: 'image' | 'video' = 'image', realConnections: boolean | 'vendors' = false) {
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { cleanup() }
  })
  ctx.provide('huaDb', database)
  const transact = vi.fn()
  ctx.provide('canvasYjs', { transact })
  const derive = vi.fn(async () => ({ bytes: Buffer.from('tail') }))
  const importStream = vi.fn(async () => ({ id: mediaId }))
  // Provide media services from a sibling plugin (matching real Host) so missing inject fails loud.
  await ctx.plugin({
    name: 'test-media-provider',
    apply(mediaCtx) {
      mediaCtx.provide('mediaDerive', { derive })
      mediaCtx.provide('mediaStore', { importStream, projectAccess: (_project: string, id: string) => id === mediaId })
    },
  })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(kit)
  const nodes: CanvasNode[] = [{
    id: nodeId, createdBy: 'person', frame: { position: { x: 0, y: 0 } }, data: kind === 'image' ? image : video,
  }]
  const generationDefaults: CanvasGenerationDefaults = { [kind]: { model: kind === 'image' ? image.model : video.model, params: {} } }
  const edges: CanvasEdge[] = []
  const canvasForSession = vi.fn<CanvasService['canvasForSession']>(() => canvasId)
  const canvases = [{ id: canvasId, title: '画布', projectId: newProjectId(), createdAt: 1, updatedAt: 1 }]
  ctx.provide('canvas', {
    canvasForSession, read: id => ({ id, seq: 1, nodes, edges, generationDefaults }),
    apply: vi.fn(), get: id => canvases.find(item => item.id === id) ?? { ...canvases[0]!, id }, manage: vi.fn(), create: vi.fn(), list: () => canvases, bindSession: vi.fn(),
    undo: vi.fn(), redo: vi.fn(), canUndoAgentCall: vi.fn(), undoAgentCall: vi.fn(), redoAgentCall: vi.fn(),
    fingerprint: vi.fn(), describeChanges: vi.fn(),
  } satisfies CanvasService)
  await ctx.plugin(generation)
  if (realConnections !== 'vendors') {
    ctx.generation.models.register(openAIImageSpec)
    ctx.generation.models.register(volcengineSeedance20Spec)
  }
  let submitted: GenTask | undefined
  const create = vi.fn<GenTasks['create']>(input => {
    const validated = ctx.generation.validate(input.draft)
    submitted = {
      ...input, ...(status === 'succeeded' && { serviceName: 'Backup' }), id: taskId, status, config: validated.config, model: validated.model,
      estimate: input.quote ?? ctx.generation.estimate(validated), statusVersion: 1, attempt: 0,
      createdAt: 1, updatedAt: 1, deadlineAt: 999, connectionId: 'private-connection',
      errorDetail: 'https://provider.invalid/private', providerTaskId: 'private-provider-id',
      resources: status === 'succeeded' ? [{ role: 'output', slot: 'image', ordinal: 0, mediaId }] : [],
    }
    return submitted
  })
  const attachJob = vi.fn<GenTasks['attachJob']>(() => jobId)
  const retry = vi.fn<GenTasks['retry']>()
  const cancel = vi.fn<GenTasks['cancel']>(async () => {
    if (submitted) submitted = { ...submitted, status: 'cancelled', updatedAt: 2 }
  })
  const resolveSource = vi.fn((): 'byok' | 'cloud' => 'byok')
  const unset = vi.fn(async () => {})
  if (realConnections) {
    const keys = new Map<string, string>()
    ctx.provide('credentials', {
      set: async (ref: string, value: string) => { keys.set(ref, value) }, unset,
      resolve: async (ref: string) => ({ source: 'keychain', value: keys.get(ref) }),
      describe: vi.fn(async () => ({ configured: true, writable: true, source: 'keychain', masked: '••••abcd' })),
    } as never)
    await ctx.plugin(connectionPlugin)
    if (realConnections === 'vendors') {
      await ctx.plugin(await import('@hua/generation-openai-images'))
      await ctx.plugin(await import('@hua/generation-google-genai'))
      await ctx.plugin(await import('@hua/generation-volcengine-ark'))
    }
  } else {
    const connections = new FakeConnectionsService()
    connections.resolveSource = resolveSource
    connections.preview = ({ source }) => ({ serviceId, connectionId: serviceId, source, upstream: source === 'cloud' ? 'hua-cloud' : 'River' })
    ctx.provide('connections', connections)
  }
  ctx.provide('genTasks', { create, attachJob, retry, cancel, get: () => submitted, list: () => submitted ? [submitted] : [] })
  await ctx.plugin(flows)
  const registration = ctx.plugin(plugin)
  await registration
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(sessionId)
  const approve = vi.fn<kit.HuaSpendPolicy['approve']>(async () => true)
  const removePolicy = ctx.provide('huaSpendPolicy', { approve })
  const controller = new AbortController()
  const invoke = (args: unknown = { nodeId }) => executeModelToolFixture(ctx, {
    name: 'generate_image', agent, callId, arguments: args, signal: controller.signal,
  })
  const invokeTool = (name: string, args: unknown) => executeModelToolFixture(ctx, {
    name, agent, callId, arguments: args, signal: controller.signal,
  })
  return { ctx, generationDefaults, agent, registration, canvases, transact, nodes, edges, derive, canvasForSession, create, attachJob, retry, cancel, approve, removePolicy, controller, invoke, invokeTool, resolveSource, unset }
}

it('numbers matching names and snapshots the selected thumbnail without retaining prompt text', async () => {
  const { ctx, nodes, canvases } = await setup()
  canvases.unshift({ ...canvases[0]!, id: newCanvasId(), createdAt: 0 })
  const second = newNodeId()
  nodes.push({ ...nodes[0]!, id: second, data: { ...image, mediaView: {
    selected: { taskId, index: 1 }, versions: [{ taskId, mediaIds: [newMediaObjectId(), mediaId] }],
  } } })
  const targets = kit.approvalTargets(ctx.canvas, ctx.canvas.read(canvasId), [{ id: second, draft: { model: image.model } }])
  nodes.pop()
  expect(targets).toEqual({
    canvasId, title: '画布', ordinal: 2,
    nodes: [{ name: '生图', ordinal: 2, nodeId: second, video: false, thumbnail: { mediaId, video: false } }],
  })
  expect(() => kit.approvalTargets(ctx.canvas, ctx.canvas.read(canvasId), [{ id: second, draft: { model: image.model } }])).toThrow('目标节点已删除')
})

describe.each(['image', 'video'] as const)('example vendor %s', kind => {
  it.each(['confirm', 'direct'] as const)('uses the selected inputs and %s spend policy even without a price', async mode => {
    const { ctx, generationDefaults, nodes, invokeTool, create, approve, removePolicy } = await setup('queued', kind, true)
    const example = await import(new URL('../../skills/model-plugin/template/index.js', import.meta.url).href) as {
      apply: (ctx: Context) => void
    }
    example.apply(ctx)
    removePolicy()
    ctx.provide('huaSpendPolicy', { generationMode: () => mode, approve })
    const model = ModelKeySchema.parse(kind === 'image' ? 'image/river/still' : 'video/river/motion')
    const slot = () => ({
      id: newSlotItemId(), order: 0, required: true, source: { type: 'media_object' as const, mediaObjectId: newMediaObjectId() },
    })
    const first = slot()
    const last = slot()
    nodes[0] = { ...nodes[0]!, data: kind === 'image'
      ? { ...image, model, params: {}, mediaSlots: { inputImages: [first] } }
      : { ...video, model, params: {}, mediaSlots: { firstFrame: [first], lastFrame: [last] } } }
    const connection = await invokeTool('create_connection', {
      kind, vendor: 'river', format: 'river-v1', upstream: 'River', baseUrl: 'http://127.0.0.1:9234/v1', models: [],
    })
    expect(connection.isError).toBe(false)
    expect(connection.value).toMatchObject({ next: '请用户在「设置 → 生成模型 → 我的连接」填写密钥，不要在对话中提供。' })
    expect((await invokeTool('list_models', { kind })).value).toContainEqual(expect.objectContaining({
      key: model, available: true, displayName: kind === 'image' ? 'Still · River' : 'Motion · River',
    }))
    generationDefaults[kind] = { model, params: {} }
    const result = await invokeTool(`generate_${kind}`, { nodeId })
    expect(result).toMatchObject({ isError: false, meta: { estimate: { currency: 'UNPRICED' } } })
    expect(approve).toHaveBeenCalledBefore(create)
    expect(approve.mock.calls[0]?.[1].direct).toBe(mode === 'direct' ? true : undefined)
    expect(create).toHaveBeenCalledOnce()
    const media = create.mock.calls[0]?.[0].draft.media
    expect(media?.map(input => [input.role, input.mediaObjectId])).toEqual(kind === 'image'
      ? [['reference', first.source.mediaObjectId]]
      : [['first_frame', first.source.mediaObjectId], ['last_frame', last.source.mediaObjectId]])
  })
})

it('keeps the saved 2K frame during image pricing and submission after changing only the model', async () => {
  const { ctx, nodes, generationDefaults, invoke, create, approve } = await setup()
  const target = GOOGLE_GENAI_MODEL_SPECS.find(spec => spec.key.includes('imagen-4'))!
  ctx.generation.models.register(target)
  ctx.generation.models.register(volcengineSeedreamProSpec)
  generationDefaults.image = { model: volcengineSeedreamProSpec.key, params: { size: '2816x1584' } }
  nodes[0] = { ...nodes[0]!, data: { ...image, model: target.key, params: {} } }
  const quote = vi.spyOn(ctx.generation, 'quote')
  expect((await invoke({ nodeId, userOverride: true })).isError).toBe(false)
  expect(approve).toHaveBeenCalledOnce()
  const params = { imageSize: '2K', aspectRatio: '16:9' }
  expect(quote.mock.calls[0]?.[0].params).toMatchObject(params)
  expect(create.mock.calls[0]?.[0].draft.params).toMatchObject(params)
})

it('quotes automatic edit timing for both Seedance variants with a reference video', async () => {
  for (const model of VOLCENGINE_ARK_MODEL_SPECS.filter(spec => spec.key.includes('seedance-2-5'))) {
    const { ctx, nodes, generationDefaults, invokeTool, approve, create } = await setup('queued', 'video')
    ctx.generation.models.register(model)
    generationDefaults.video = { model: model.key, params: {} }
    const params = { omniReferenceTaskType: 'edit', durationSeconds: -1 }
    nodes[0] = { ...nodes[0]!, data: { ...video, model: model.key, params, mediaSlots: { referenceVideos: [{
      id: newSlotItemId(), order: 0, required: true, source: { type: 'media_object', mediaObjectId: mediaId },
    }] } } }
    const result = await invokeTool('generate_video', { nodeId })
    expect(result.error).toBeUndefined()
    expect(approve).toHaveBeenCalledOnce()
    expect(create.mock.calls[0]?.[0].draft.params).toMatchObject(params)
  }
})

it('stores automatic manual timing without offering it as a shot length', async () => {
  const { ctx, invokeTool } = await setup()
  const { key: model } = volcengineSeedance25Spec
  ctx.generation.models.register(volcengineSeedance25Spec)
  ctx.connections.upsert({
    id: newConnectionId(), kind: 'video', source: 'byok', upstream: 'volcengine-ark', format: 'volcengine-ark',
    baseUrl: 'https://byok.invalid', secretRef: 'test-ref', models: [model],
    weight: 1, enabled: true, health: 'healthy', healthScore: 1,
  })
  const input = { kind: 'video', model }
  const result = await invokeTool('canvas_get_defaults', { kind: 'video' })
  assert(typeof result.value === 'string')
  expect(JSON.parse(result.value)).toMatchObject({
    options: [{ model, seconds: Array.from({ length: 27 }, (_, index) => index + 4) }],
  })
  expect((await invokeTool('canvas_set_default', input)).isError).toBe(false)
  expect((await invokeTool('canvas_set_default', { ...input, params: { durationSeconds: 31 } })).isError).toBe(true)
})

it('presents connected options, validates and saves a chosen frame or clears only its kind', async () => {
  const { ctx, invokeTool, create, approve } = await manualTasks()
  const apply = vi.spyOn(ctx.canvas, 'apply')
  const options = await invokeTool('canvas_get_defaults', { kind: 'image' })
  expect(options.value).toContain(image.model)
  expect(options.value).toContain('1536x1024')
  expect(options.value).toContain('1024x1024')
  const input = { kind: 'image', model: image.model, params: image.params }
  for (const invalid of [{ model: 'offline' }, { params: { size: 'invalid' } }, { params: { prompt: 'x' } }]) {
    expect((await invokeTool('canvas_set_default', { ...input, ...invalid })).isError).toBe(true)
  }
  expect(apply).not.toHaveBeenCalled()
  expect((await invokeTool('canvas_set_default', input)).isError).toBe(false)
  expect(apply.mock.calls[0]).toMatchObject([canvasId, [{ kind: 'image', choice: { model: image.model, params: image.params } }], { author: 'agent' }])
  expect((await invokeTool('canvas_set_default', { kind: 'image', clear: true })).isError).toBe(false)
  expect(apply).toHaveBeenLastCalledWith(canvasId, [{ op: 'set_generation_default', kind: 'image', choice: null }], expect.anything())
  expect(create).not.toHaveBeenCalled()
  expect(approve).not.toHaveBeenCalled()
})

it.each(['image', 'video'] as const)('keeps an explicit %s model without setting a canvas default', async kind => {
  const { generationDefaults, invokeTool, create, approve } = await setup('queued', kind)
  delete generationDefaults.image
  delete generationDefaults.video
  const input = kind === 'image' ? image : video
  const result = await invokeTool('generate_' + kind, { nodeId })
  expect(result.isError).toBe(false)
  expect(approve).toHaveBeenCalledOnce()
  expect(create).toHaveBeenCalledOnce()
  expect(create.mock.calls[0]?.[0].draft).toMatchObject({ model: input.model, params: input.params })
  expect(generationDefaults[kind]).toBeUndefined()
})

it.each(['direct', 'confirm'] as const)('requires a first choice before %s approval and resolves an unconfigured node without editing it', async mode => {
  const { ctx, nodes, generationDefaults, invoke, approve, create, removePolicy } = await setup()
  removePolicy()
  ctx.provide('huaSpendPolicy', { approve, generationMode: () => mode })
  delete generationDefaults.image
  const { model, ...draft } = image
  nodes[0] = { ...nodes[0]!, data: { ...draft, params: { quality: 'high' } } }
  expect((await invoke()).error?.message).toContain('canvas_set_default')
  expect(approve).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  generationDefaults.image = { model, params: { size: '1536x1024' } }
  expect((await invoke()).isError).toBe(false)
  expect(create).toHaveBeenCalledOnce()
  expect(create.mock.calls[0]?.[0].draft).toMatchObject({ model, params: image.params })
  expect(nodes[0]?.data).not.toHaveProperty('model')
})

describe.each(['image', 'video'] as const)('确认 %s 服务', kind => {
  it('确认后服务变化必须重新申请，不创建任务', async () => {
    const { ctx, approve, invokeTool, create } = await setup('queued', kind)
    approve.mockImplementation(async () => {
      vi.spyOn(ctx.connections, 'preview').mockReturnValue({ serviceId, connectionId: serviceId, source: 'byok', upstream: 'Delta' })
      return true
    })
    expect((await invokeTool(`generate_${kind}`, { nodeId })).isError).toBe(true)
    expect(create).not.toHaveBeenCalled()
  })

  it('指定服务只用于本次，空标识拒绝提交', async () => {
    const { ctx, invokeTool, create } = await setup('queued', kind)
    const preview = vi.spyOn(ctx.connections, 'preview')
    expect((await invokeTool(`generate_${kind}`, { nodeId, serviceId: '' })).isError).toBe(true)
    expect(create).not.toHaveBeenCalled()
    expect((await invokeTool(`generate_${kind}`, { nodeId, serviceId })).isError).toBe(false)
    expect(preview.mock.calls[0]?.[0].selectedServiceId).toBe(serviceId)
    expect(create.mock.calls[0]?.[0].selectedServiceId).toBe(serviceId)
  })

  it('同步结果和同一调用重放都返回换用后的服务', async () => {
    const { invokeTool, create } = await setup('succeeded', kind)
    for (let i = 0; i < 2; i++) {
      const response = await invokeTool(`generate_${kind}`, { nodeId })
      expect(JSON.stringify(response.content)).toContain('服务：Backup')
    }
    expect(create).toHaveBeenCalledOnce()
  })

  it('直接生成不锁定服务', async () => {
    const { ctx, invokeTool, create, removePolicy } = await setup('queued', kind)
    removePolicy()
    ctx.provide('huaSpendPolicy', { approve: async () => true, generationMode: () => 'direct' })
    expect((await invokeTool(`generate_${kind}`, { nodeId })).isError).toBe(false)
    expect(create.mock.calls[0]?.[0].selectedServiceId).toBeUndefined()
  })
})

describe('generate_image', () => {
  it('uses the canvas draft and ModelSpec price for exactly one approved task and ends the turn', async () => {
    const { ctx, agent, registration, canvasForSession, approve, create, attachJob, invoke, resolveSource } = await setup()
    expect(ctx.huaTools.get('generate_image', agent)).toMatchObject({
      sideEffect: 'spend', kind: 'job', requires: ['canvas', 'image-generation-node'], produces: ['gen-task', 'image'],
    })
    const draft = ctx.generation.fromCanvasNode(canvasId, nodeId)
    const estimate = ctx.generation.estimate(ctx.generation.validate(draft))
    const result = await invoke()
    expect(canvasForSession).toHaveBeenCalledWith(sessionId)
    expect(resolveSource).toHaveBeenCalledTimes(3)
    expect(resolveSource).toHaveBeenCalledWith('image', String(openAIImageSpec.key))
    expect(approve).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ callId }), estimate)
    expect(approve).toHaveBeenCalledBefore(create)
    expect(create).toHaveBeenCalledExactlyOnceWith({
      approvalDigest: taskApprovalDigest(draft, ctx.generation.validate(draft), estimate, 'byok', serviceId),
      selectedServiceId: serviceId,
      draft, idempotencyKey: `${ctx.flows.nodeState(canvasId, nodeId)?.runId}:${nodeId}`, source: 'byok',
      origin: { kind: 'canvas_node', canvasId, nodeId, initiator: { author: 'agent', sessionId, callId } },
    })
    expect(attachJob).toHaveBeenCalledExactlyOnceWith(taskId, sessionId)
    expect(result).toEqual({
      isError: false, concludesTurn: true,
      value: { taskId, jobId, status: 'queued', summary: '已提交后台生图任务。' },
      content: [{ type: 'text', text: `${taskId} [queued] 已提交后台生图任务。` }],
      meta: {
        schema: 'hua.generate-image.v1', version: 1, taskId, jobId, canvasId, nodeId, status: 'queued',
        modelName: openAIImageSpec.displayName, estimate: { currency: 'USD', amount: 0.25 }, mediaIds: [],
      },
    })
    await registration.dispose()
    expect(ctx.huaTools.get('generate_image', agent)).toBeUndefined()
  })

  it.each([
    ['missing', 'HUA_CANVAS_NODE_NOT_FOUND'],
    ['text', 'HUA_GEN_UNSUPPORTED'],
    ['prompt', 'HUA_GEN_INVALID_CONFIG'],
    ['quality', 'HUA_GEN_INVALID_CONFIG'],
    ['source unavailable', 'HUA_GEN_CONNECTION_MISSING'],
  ])('rejects %s before pricing or requesting approval', async (scenario, code) => {
    const { ctx, nodes, invoke, approve, create, resolveSource } = await setup()
    const estimate = vi.spyOn(ctx.generation, 'estimate')
    const node = nodes[0]!
    if (scenario === 'missing') nodes.pop()
    if (scenario === 'text') nodes[0] = { ...node, data: { nodeType: 'text', title: '标题', text: '文字' } }
    if (scenario === 'prompt') nodes[0] = { ...node, data: { ...image, prompt: ' ' } }
    if (scenario === 'quality') nodes[0] = { ...node, data: { ...image, params: { quality: 'invalid' } } }
    if (scenario === 'source unavailable') resolveSource.mockImplementation(() => { throw new generation.GenerationError('No connection', 'HUA_GEN_CONNECTION_MISSING') })
    expect(await invoke()).toMatchObject({ isError: true, error: { info: { code } } })
    expect(estimate).not.toHaveBeenCalled()
    expect(approve).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it.each([{}, { nodeId: 'invalid' }, { nodeId, source: 'cloud' }])('accepts only a node ID (%j)', async args => {
    const { invoke, approve, create } = await setup()
    expect(await invoke(args)).toMatchObject({ error: { info: { code: 'INVALID_ARGS' } } })
    expect(approve).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it.each(['missing', 'refused', 'unavailable', 'budget', 'estimate', 'cancelled', 'changed node', 'changed cost', 'changed source'])(
    'submits nothing when approval cannot authorize the task (%s)', async scenario => {
      const { ctx, nodes, approve, removePolicy, controller, invoke, create, attachJob, resolveSource } = await setup()
      if (scenario === 'missing') removePolicy()
      if (scenario === 'refused') approve.mockResolvedValue(false)
      if (scenario === 'unavailable') approve.mockRejectedValue(new Error('private policy detail'))
      if (scenario === 'budget') ctx.on('tools/pre-execute', async (_exec, next) => {
        await next()
        return { kind: 'deny' as const, reason: 'Budget exceeded', info: { name: 'PolicyError', code: 'HUA_POLICY_BUDGET_EXCEEDED' } }
      })
      if (scenario === 'estimate') vi.spyOn(ctx.generation, 'estimate').mockImplementation(() => { throw new Error('private estimate detail') })
      if (scenario === 'cancelled') approve.mockImplementation(async () => { controller.abort(); return true })
      if (scenario === 'changed node') approve.mockImplementation(async () => {
        nodes[0] = { ...nodes[0]!, data: { ...image, prompt: 'different' } }
        return true
      })
      if (scenario === 'changed cost') approve.mockImplementation(async () => {
        vi.spyOn(ctx.generation, 'estimate').mockReturnValue({ currency: 'USD', amount: 10, metrics: {} })
        return true
      })
      if (scenario === 'changed source') approve.mockImplementation(async () => {
        resolveSource.mockReturnValue('cloud')
        return true
      })
      const result = await invoke()
      expect(result.isError).toBe(true)
      expect(JSON.stringify(result)).not.toContain('private')
      if (scenario === 'budget') expect(result.error?.info?.code).toBe('HUA_POLICY_BUDGET_EXCEEDED')
      if (scenario === 'cancelled') expect(result.error?.info?.code).toBe('ABORTED_BEFORE_DISPATCH')
      expect(create).not.toHaveBeenCalled()
      expect(attachJob).not.toHaveBeenCalled()
    },
  )

  it('blocks a source switch in the flow after the tool has already rechecked approval', async () => {
    const { ctx, invoke, resolveSource, create, attachJob } = await setup()
    vi.spyOn(ctx.genTasks, 'list').mockReturnValueOnce([]).mockImplementationOnce(() => {
      resolveSource.mockReturnValue('cloud')
      return []
    })
    expect(await invoke()).toMatchObject({ error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } } })
    expect(ctx.flows.nodeState(canvasId, nodeId)).toBeUndefined()
    expect(create).not.toHaveBeenCalled()
    expect(attachJob).not.toHaveBeenCalled()
  })

  it.each(['image', 'video'] as const)('reuses the task for a repeated Agent call without another billable run or approval (%s)', async kind => {
    const { ctx, invokeTool, create, approve } = await setup('queued', kind)
    const invoke = () => invokeTool(`generate_${kind}`, { nodeId })
    const run = vi.spyOn(ctx.flows, 'run')
    expect(await invoke()).toMatchObject({ value: { taskId } })
    expect(await invoke()).toMatchObject({ value: { taskId } })
    expect(run).toHaveBeenCalledOnce()
    expect(approve).toHaveBeenCalledOnce()
    expect(create).toHaveBeenCalledOnce()
  })

  it('reports the persisted task when job attachment fails without resubmitting', async () => {
    const { invoke, create, attachJob, retry } = await setup()
    attachJob.mockImplementation(() => { throw new Error('private provider detail') })
    const result = await invoke()
    expect(result.error?.message).toContain(taskId)
    expect(JSON.stringify(result)).not.toContain('private')
    expect(create).toHaveBeenCalledOnce()
    expect(retry).not.toHaveBeenCalled()
  })

  it.each(['unknown', 'succeeded'] as const)('replays the recorded %s result without creating or retrying a task', async status => {
    const { ctx, agent, invoke, invokeTool, create, attachJob, approve, retry } = await setup(status)
    const result = await invoke()
    assert.isFalse(result.isError)
    assert.isDefined(result.meta)
    expect(result.meta).toMatchObject({ status, mediaIds: status === 'succeeded' ? [mediaId] : [] })
    if (status === 'unknown') expect(result.content).toMatchInlineSnapshot(`
      [
        {
          "text": "018f2f4e-7a50-7cc0-8a12-0d8d4ef0b001 [unknown] 无法确认厂商是否已受理，请用户在任务界面核实，切勿自动重试。",
          "type": "text",
        },
      ]
    `)
    const message = createToolResultMessage({ callId, content: result.content, isError: false })
    agent.session.append('tool/result', { turn: 0, step: 0, message, meta: result.meta }, { surfaceOp: 'append' })
    const checked = await invokeTool('check_task', { taskId: jobId })
    expect(checked).toMatchObject({
      isError: false, value: { taskId, status, resultIds: status === 'succeeded' ? [mediaId] : [] },
    })
    if (status === 'unknown') expect(JSON.stringify(checked.content)).toContain('勿重新提交')
    const events = structuredClone(await agent.session.readEvents())
    const fixture = ctx.isolate('sessionData')
    await fixture.plugin(MemorySessionDataService)
    const restored = replaySessionFixture(fixture, {
      id: sessionId, events, eventState: 'detached', inheritedEventCount: SessionLogOffset(0),
      header: { id: sessionId, version: SESSION_FORMAT_VERSION, createdAt: 1, cwd: '/test', isSeeded: false },
    })
    expect(restored.deriveMessages()).toContainEqual(message)
    const event = (await restored.readEvents()).find(entry => entry.type === 'tool/result')
    expect(event?.data.meta).toEqual(result.meta)
    expect(approve).toHaveBeenCalledOnce()
    expect(create).toHaveBeenCalledOnce()
    expect(attachJob).toHaveBeenCalledOnce()
    expect(retry).not.toHaveBeenCalled()
  })
})

async function continuation() {
  const fixture = await setup('queued', 'video')
  const source = newNodeId()
  const videoId = newMediaObjectId()
  fixture.nodes.push({
    ...fixture.nodes[0]!, id: source,
    data: { ...video, mediaView: { versions: [{ taskId, mediaIds: [videoId] }] } },
  })
  fixture.edges.push({ kind: 'continuation', id: newEdgeId(), source, target: nodeId })
  return { ...fixture, videoId }
}

describe('Agent video generation tasks', () => {
  it('binds a continuation before attaching the job and returns while generation is queued', async () => {
    const { ctx, agent, approve, invokeTool, create, attachJob, derive, videoId, controller } = await continuation()
    approve.mockImplementation(async exec => {
      const tool = ctx.huaTools.get('generate_video', agent)
      assert(tool?.sideEffect === 'spend')
      expect(await tool.approvalDetails(exec.arguments, exec)).toMatchObject({
        targets: { nodes: [{ nodeId, thumbnail: { mediaId, video: false } }] },
      })
      return true
    })
    const bound = vi.fn()
    ctx.on('hua/canvas/run-state', view => {
      if (view.nodes.some(node => node.genTaskId === taskId)) bound()
    })
    const result = await invokeTool('generate_video', { nodeId })
    expect(result).toMatchObject({
      isError: false, concludesTurn: true, value: { taskId, jobId, status: 'queued' },
      meta: { schema: 'hua.generate-video.v1', taskId, jobId, canvasId, nodeId, estimate: { currency: 'CNY', amount: 2.5 } },
    })
    expect(derive).toHaveBeenCalledWith(videoId, { kind: 'tail_frame' }, controller.signal)
    expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      draft: { model: video.model, params: { ...video.params, prompt: video.prompt },
        media: [{ kind: 'image', role: 'first_frame', mediaObjectId: mediaId }] },
      source: 'byok',
    }))
    expect(bound).toHaveBeenCalledBefore(attachJob)
    expect(attachJob).toHaveBeenCalledExactlyOnceWith(taskId, sessionId)
  })

  it('keeps the quoted video on the original canvas after selection changes', async () => {
    const { ctx, agent, invokeTool, approve, create } = await continuation()
    const other = newCanvasId()
    approve.mockImplementation(() => {
      ctx.canvasSelection.select(ctx.canvas, agent.session, other, 'open')
      return Promise.resolve(true)
    })
    expect(await invokeTool('generate_video', { nodeId })).toMatchObject({ isError: false, meta: { canvasId } })
    expect(ctx.canvasSelection.current(ctx.canvas, agent.session)).toBe(other)
    expect(create).toHaveBeenCalledOnce()
  })

  it('does not submit to a replacement when the quoted canvas disappears', async () => {
    const { ctx, agent, invokeTool, approve, create } = await continuation()
    const other = newCanvasId()
    approve.mockImplementation(() => {
      ctx.canvasSelection.select(ctx.canvas, agent.session, other, 'open')
      vi.spyOn(ctx.canvas, 'get').mockImplementationOnce(() => {
        throw new CanvasError('Canvas not found', 'HUA_CANVAS_NOT_FOUND')
      })
      return Promise.resolve(true)
    })
    const result = await invokeTool('generate_video', { nodeId })
    assert(result.isError)
    expect(result.error.message).toContain('list_canvases')
    expect(create).not.toHaveBeenCalled()
  })

  it.each(['duration', 'source', 'video', 'price', 'cancel'])(
    'does not submit when %s changes during final continuation preparation', async change => {
      const { ctx, invokeTool, approve, create, attachJob, nodes, controller, derive, resolveSource } = await continuation()
      approve.mockImplementation(async () => {
        derive.mockImplementationOnce(async () => {
          await Promise.resolve()
          if (change === 'duration') nodes[0] = { ...nodes[0]!, data: { ...video, params: { ...video.params, durationSeconds: 10 } } }
          if (change === 'source') resolveSource.mockReturnValue('cloud')
          if (change === 'video') nodes[1] = {
            ...nodes[1]!, data: { ...video, mediaView: { versions: [{ taskId, mediaIds: [newMediaObjectId()] }] } },
          }
          if (change === 'price') vi.spyOn(ctx.generation, 'estimate').mockReturnValue({ currency: 'CNY', amount: 5, metrics: {} })
          if (change === 'cancel') controller.abort()
          return { bytes: Buffer.from('tail') }
        })
        return true
      })
      const result = await invokeTool('generate_video', { nodeId })
      expect(approve).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ callId }), expect.objectContaining({ currency: 'CNY', amount: 2.5 }))
      expect(result.isError).toBe(true)
      if (change !== 'cancel') expect(result.error?.info?.code).toBe('HUA_SPEND_NOT_APPROVED')
      expect(ctx.flows.nodeState(canvasId, nodeId)).toBeUndefined()
      expect(create).not.toHaveBeenCalled()
      expect(attachJob).not.toHaveBeenCalled()
    },
  )

  it('checks pricing again at flow submission after the last asynchronous quote', async () => {
    const { ctx, invokeTool, create, attachJob } = await continuation()
    vi.spyOn(ctx.genTasks, 'list').mockReturnValueOnce([]).mockImplementationOnce(() => {
      vi.spyOn(ctx.generation, 'estimate').mockReturnValue({ currency: 'CNY', amount: 5, metrics: {} })
      return []
    })
    const result = await invokeTool('generate_video', { nodeId })
    expect(result.error?.info?.code).toBe('HUA_SPEND_NOT_APPROVED')
    expect(ctx.flows.nodeState(canvasId, nodeId)).toBeUndefined()
    expect(create).not.toHaveBeenCalled()
    expect(attachJob).not.toHaveBeenCalled()
  })

  it('explains local reference video rejection before requesting approval', async () => {
    vi.stubEnv('HUA_MODEL_MODE', 'real')
    onTestFinished(() => { vi.unstubAllEnvs() })
    const { nodes, approve, create, invokeTool } = await setup('queued', 'video')
    nodes[0] = { ...nodes[0]!, data: { ...video, mediaSlots: { referenceVideos: [{
      id: newSlotItemId(), order: 0, required: true, source: { type: 'media_object', mediaObjectId: mediaId },
    }] } } }
    const result = await invokeTool('generate_video', { nodeId })
    expect(result.error?.message).toContain('公网 HTTPS')
    expect(approve).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })

  it('estimates, approves, runs and attaches an asynchronous video task with safe metadata', async () => {
    const { ctx, agent, approve, create, attachJob, invokeTool, resolveSource } = await setup('queued', 'video')
    const result = await invokeTool('generate_video', { nodeId })
    const validated = ctx.generation.validate({
      model: volcengineSeedance20Spec.key, params: { prompt: 'private video prompt', durationSeconds: 5, resolution: '720p' },
    })
    const estimate = ctx.generation.estimate(validated)
    expect(ctx.huaTools.get('generate_video', agent)).toMatchObject({ sideEffect: 'spend', kind: 'job' })
    expect(approve).toHaveBeenCalledOnce()
    expect(approve).toHaveBeenCalledWith(expect.objectContaining({ callId }), estimate)
    expect(approve).toHaveBeenCalledBefore(create)
    expect(create).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({
      draft: { model: volcengineSeedance20Spec.key, params: { prompt: 'private video prompt', durationSeconds: 5, resolution: '720p' }, media: [] },
      source: 'byok',
    }))
    expect(resolveSource).toHaveBeenCalledWith('video', String(volcengineSeedance20Spec.key))
    expect(attachJob).toHaveBeenCalledExactlyOnceWith(taskId, sessionId)
    expect(result).toMatchObject({
      isError: false, concludesTurn: true,
      value: { taskId, jobId, status: 'queued', summary: '已提交后台视频生成任务。' },
      meta: { schema: 'hua.generate-video.v1', taskId, jobId, canvasId, nodeId, status: 'queued' },
    })
    expect(JSON.stringify(result)).not.toContain('private video prompt')
  })

  it('does not create a task when approval is refused', async () => {
    const { approve, create, invokeTool } = await setup('queued', 'video')
    approve.mockResolvedValue(false)
    expect(await invokeTool('generate_video', { nodeId })).toMatchObject({ isError: true })
    expect(create).not.toHaveBeenCalled()
  })

  it('returns an owned task summary with media IDs while omitting provider details', async () => {
    const { invoke, invokeTool } = await setup('succeeded')
    await invoke()
    const result = await invokeTool('check_task', { taskId })
    expect(result).toMatchObject({
      isError: false,
      value: { taskId, status: 'succeeded', resultIds: [mediaId], model: openAIImageSpec.key },
    })
    expect(JSON.stringify(result)).not.toContain('private-provider-id')
    expect(JSON.stringify(result)).not.toContain('private-connection')
    expect(JSON.stringify(result)).not.toContain('provider.invalid')
  })

  it('cancels an owned task only through the explicit cancel tool and returns its new state', async () => {
    const { invoke, invokeTool, cancel } = await setup()
    await invoke()
    const result = await invokeTool('cancel_task', { taskId })
    expect(cancel).toHaveBeenCalledExactlyOnceWith(taskId)
    expect(result).toMatchObject({ isError: false, value: { taskId, status: 'cancelled', cost: { amount: 0, unknownSpend: false } } })
    expect(await invokeTool('check_task', { taskId })).toMatchObject({
      value: { status: 'cancelled', cost: { amount: 0, unknownSpend: false } },
    })
  })
})

describe.each(['image', 'video'] as const)('cloud %s generation', kind => {
  const tool = `generate_${kind}`
  async function cloud() {
    const fixture = await setup('queued', kind)
    const { ctx, resolveSource } = fixture
    resolveSource.mockReturnValue('cloud')
    const terms = { accountId: 'account-1', environment: 'https://api.example.test', priceVersion: '3' }
    const state = { amount: 25, validMs: 60_000 }
    const quoter = vi.fn<generation.CloudQuoter>(async ({ metrics, spec }) => ({
      currency: 'HUA_CREDIT', amount: state.amount, metrics, ...(spec && { spec }), cloud: { ...terms, expiresAt: Date.now() + state.validMs },
    }))
    ctx.generation.registerCloudQuoter(quoter)
    return { ...fixture, terms, state, quoter }
  }

  it('prices the submitted specification and hands the approved quote to the task', async () => {
    const { ctx, agent, approve, create, invokeTool, quoter } = await cloud()
    let details: unknown
    approve.mockImplementation(async exec => {
      const definition = ctx.huaTools.get(tool, agent)
      assert(definition?.sideEffect === 'spend')
      details = await definition.approvalDetails(exec.arguments, exec)
      return true
    })
    expect(await invokeTool(tool, { nodeId })).toMatchObject({ isError: false, meta: { estimate: { amount: 25, currency: 'HUA_CREDIT' } } })
    const spec = kind === 'image' ? { size: '1536x1024', quality: 'high' } : { resolution: '720p' }
    expect(quoter.mock.calls[0]?.[0]).toMatchObject({ kind, spec })
    expect(details).toMatchObject({
      target: nodeId, quotaSource: 'cloud', spec,
      targets: { canvasId, title: '画布', nodes: [{ nodeId, name: kind === 'image' ? image.title : video.title, video: kind === 'video' }] },
    })
    expect(details).not.toHaveProperty('spec.service')
    expect(JSON.stringify(quoter.mock.calls)).not.toContain('private')
    expect(create).toHaveBeenCalledOnce()
    const input = create.mock.calls[0]![0]
    expect(input).toMatchObject({ source: 'cloud', quote: { amount: 25, spec, cloud: { accountId: 'account-1', priceVersion: '3' } } })
    if (kind === 'image') {
      expect(input.approvalDigest).toBe(taskApprovalDigest(input.draft, ctx.generation.validate(input.draft), input.quote!, 'cloud', serviceId))
    }
  })

  it.each([25, 24])('refreshes after five minutes at %i credits and keeps the approved ceiling', async amount => {
    const { approve, create, invokeTool, state } = await cloud()
    const later = Date.now() + 300_000
    approve.mockImplementation(async () => {
      state.amount = amount
      const now = vi.spyOn(Date, 'now').mockReturnValue(later)
      onTestFinished(() => { now.mockRestore() })
      return true
    })
    expect(await invokeTool(tool, { nodeId })).toMatchObject({ isError: false })
    expect(approve).toHaveBeenCalledOnce()
    expect(create).toHaveBeenCalledOnce()
    expect(create.mock.calls[0]?.[0].quote?.amount).toBe(25)
    if (amount === 25) expect(create.mock.calls[0]?.[0].quote?.cloud?.expiresAt).toBe(later + state.validMs)
  })

  it.each(['account', 'price version', 'amount'])('submits nothing after the %s changes', async change => {
    const { approve, create, invokeTool, terms, state } = await cloud()
    approve.mockImplementation(async () => {
      if (change === 'account') terms.accountId = 'account-2'
      if (change === 'price version') terms.priceVersion = '4'
      if (change === 'amount') state.amount = 26
      return true
    })
    expect(await invokeTool(tool, { nodeId })).toMatchObject({ error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } } })
    expect(create).not.toHaveBeenCalled()
  })

  it('tells the Agent how to recover from a failed quote without asking for approval', async () => {
    const { approve, create, invokeTool, quoter } = await cloud()
    quoter.mockRejectedValue(new generation.CloudQuoteError('HUA_PRICING_MISSING', '请更换规格后重新估价。'))
    const result = await invokeTool(tool, { nodeId })
    expect(result).toMatchObject({ isError: true, error: { info: { code: 'HUA_PRICING_MISSING' } } })
    expect(JSON.stringify(result)).toContain('请更换规格后重新估价。')
    expect(approve).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  })
})

async function manualTasks(status: GenTaskStatus = 'failed') {
  const env = await setup()
  const { ctx } = env
  ctx.connections.upsert({
    id: newConnectionId(), kind: 'image', source: 'byok', upstream: 'openai', format: 'openai-compatible',
    baseUrl: 'https://byok.invalid', secretRef: 'test-ref', models: [image.model],
    weight: 1, enabled: true, health: 'healthy', healthScore: 1,
  })
  const draft = ctx.generation.fromCanvasNode(canvasId, nodeId)
  const validated = ctx.generation.validate(draft)
  const task: GenTask = {
    id: taskId, status, draft, model: validated.model, config: validated.config,
    origin: { kind: 'canvas_node', canvasId, nodeId, initiator: { author: 'person' } },
    idempotencyKey: 'private-key', source: 'byok', estimate: ctx.generation.estimate(validated),
    attempt: 1, statusVersion: 2, createdAt: 2, updatedAt: 3, deadlineAt: 999, resources: [],
    errorDetail: 'private-url', ...(status === 'failed' && { errorCode: 'HUA_TASK_PROVIDER_FAILED' }),
  }
  const tasks = new Map([[taskId, task]])
  vi.spyOn(ctx.genTasks, 'list').mockImplementation(filter => filter?.acceptedCall ? [] : [...tasks.values()])
  vi.spyOn(ctx.genTasks, 'get').mockImplementation(id => tasks.get(id))
  env.cancel.mockImplementation(async id => { tasks.set(id, { ...task, id, status: 'cancelled' }) })
  return { ...env, task, tasks }
}

it.each([
  ['queued', '尚未发送'],
  ['submitting', '暂时无法取消'],
  ['running', '取消只能停止本地跟踪'],
  ['cancelled', '本地已停止跟踪'],
] as const)('reports safe actions for a %s task after disabling the plugin', async (status, hint) => {
  const { task, tasks, invokeTool } = await manualTasks(status)
  const paused = status !== 'cancelled'
  tasks.set(taskId, paused ? { ...task, modelDisplay: { revision: 1, unavailable: true } } : { ...task, errorCode: 'HUA_TASK_CANCELLED' })
  const expected: Record<string, unknown> = { taskId, status, ...(paused && { modelUnavailable: true }), summary: expect.stringContaining(hint) }
  const checked = await invokeTool('check_task', { taskId })
  expect(checked).toMatchObject({ value: expected })
  expect(await invokeTool('list_tasks', {})).toMatchObject({ value: { items: [expected] } })
  expect(JSON.stringify(checked.value)).not.toContain('private')
  if (status !== 'queued') expect(JSON.stringify(checked.value)).toContain('计费')
})

it.each([['running', '继续查询'], ['downloading', '继续下载']] as const)(
  'keeps the cloud task when the model is disabled while %s', async (status, hint) => {
    const { task, tasks, invokeTool } = await manualTasks(status)
    tasks.set(taskId, { ...task, source: 'cloud', modelDisplay: { revision: 1, unavailable: true } })
    const expected: Record<string, unknown> = { taskId, status, modelUnavailable: true, summary: expect.stringContaining(hint) }
    expect(await invokeTool('check_task', { taskId })).toMatchObject({ value: expected })
    expect(await invokeTool('list_tasks', {})).toMatchObject({ value: { items: [expected] } })
  },
)

it.each(['image', 'video'] as const)('distinguishes a removed %s model from a missing connection before spending', async kind => {
  const { ctx, nodes, invokeTool, approve, create, retry } = await setup('queued', kind, true)
  const data = kind === 'image' ? image : video
  const draft = { model: data.model, params: { ...data.params, prompt: data.prompt } }
  const validated = ctx.generation.validate(draft)
  const task: GenTask = {
    id: taskId, status: 'failed', draft, model: validated.model, config: validated.config,
    origin: { kind: 'canvas_node', canvasId, nodeId, initiator: { author: 'person' } },
    idempotencyKey: 'previous', source: 'byok', estimate: ctx.generation.estimate(validated),
    attempt: 0, statusVersion: 2, createdAt: 2, updatedAt: 3, deadlineAt: 999, resources: [],
  }
  const get = vi.spyOn(ctx.genTasks, 'get').mockReturnValue(task)
  const source = vi.spyOn(ctx.connections, 'resolveSource')
  const estimate = vi.spyOn(ctx.generation, 'estimate')
  const quote = vi.spyOn(ctx.generation, 'quote')
  for (const removed of [false, true]) {
    if (removed) {
      const gone = ModelKeySchema.parse(`${kind}/river/gone`)
      nodes[0] = { ...nodes[0]!, data: { ...data, model: gone } }
      get.mockReturnValue({ ...task, model: gone, draft: { ...draft, model: gone } })
    }
    const code = removed ? 'HUA_GEN_MODEL_NOT_FOUND' : 'HUA_GEN_CONNECTION_MISSING'
    for (const result of [await invokeTool(`generate_${kind}`, { nodeId }), await invokeTool('retry_task', { taskId })]) {
      expect(result).toMatchObject({ isError: true, error: { info: { code } } })
      expect(result.error?.message).toContain(removed ? '重新启用插件' : '检查连接')
    }
  }
  expect(source).toHaveBeenCalledOnce()
  expect(estimate).not.toHaveBeenCalled()
  expect(quote).not.toHaveBeenCalled()
  expect(approve).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  expect(retry).not.toHaveBeenCalled()
})

it('pages manual failures and discloses saved prompts only for the selected node', async () => {
  const { invokeTool, task, tasks, canvases, cancel, canvasForSession } = await manualTasks()
  const sibling = newCanvasId()
  canvases.push({ ...canvases[0]!, id: sibling })
  const projectTask = newGenTaskId()
  tasks.set(projectTask, { ...task, id: projectTask, origin: { ...task.origin, canvasId: sibling } })
  const older = newGenTaskId()
  tasks.set(older, { ...task, id: older, createdAt: 1 })
  const outside = newGenTaskId()
  tasks.set(outside, { ...task, id: outside, origin: { ...task.origin, canvasId: newCanvasId() } })
  const foreign = newGenTaskId()
  tasks.set(foreign, { ...task, id: foreign, origin: {
    ...task.origin, initiator: { author: 'agent', sessionId: SessionId('other'), callId },
  } })
  const first = await invokeTool('list_tasks', { limit: 1, status: 'failed' })
  expect(first).toMatchObject({ value: { items: [{ taskId, author: 'person', errorCode: task.errorCode }], nextCursor: taskId } })
  expect(JSON.stringify(first)).not.toContain('private')
  expect(await invokeTool('list_tasks', { cursor: taskId })).toMatchObject({ value: { items: [{ taskId: older }] } })
  const project = await invokeTool('list_tasks', { scope: 'project' })
  expect(JSON.stringify(project.value)).toContain(projectTask)
  expect(await invokeTool('list_tasks', { cursor: outside })).toMatchObject({ isError: true })
  expect(await invokeTool('list_tasks', { limit: 0 })).toMatchObject({ isError: true })
  const history = await invokeTool('list_node_attempts', { nodeId })
  expect(history).toMatchObject({ value: { items: [
    { taskId, createdAt: 2, prompt: 'private prompt', status: 'failed' }, { taskId: older },
  ] } })
  expect(JSON.stringify(history)).not.toContain('private-url')
  expect(await invokeTool('check_task', { taskId: projectTask })).toMatchObject({ value: { taskId: projectTask } })
  for (const id of [outside, foreign]) {
    expect(await invokeTool('cancel_task', { taskId: id })).toMatchObject({ error: { info: { code: 'HUA_TASK_NOT_FOUND' } } })
  }
  canvasForSession.mockReturnValue(undefined)
  expect(await invokeTool('list_tasks', {})).toMatchObject({ isError: true })
  expect(await invokeTool('cancel_task', { taskId })).toMatchObject({ isError: true })
  expect(cancel).not.toHaveBeenCalled()
})

it('reports the latest state after cancelling a manual generation', async () => {
  const { invokeTool, cancel } = await manualTasks('running')
  expect(await invokeTool('cancel_task', { taskId })).toMatchObject({
    value: { taskId, status: 'cancelled', cost: { unknownSpend: true } }, meta: { schema: 'hua.task.v1' },
  })
  expect(cancel).toHaveBeenCalledExactlyOnceWith(taskId)
})

it('resumes only the original download and refuses an expired result or a stale run', async () => {
  const { ctx, invokeTool, task, tasks, retry, approve, create } = await manualTasks()
  const runId = flows.newFlowRunId()
  vi.spyOn(ctx.flows, 'nodeState').mockReturnValue({
    nodeId, runId, genTaskId: taskId, status: 'failed', errorCode: 'HUA_FLOW_TASK_FAILED', createdAt: 1, updatedAt: 3,
  })
  tasks.set(taskId, { ...task, errorCode: 'HUA_TASK_DOWNLOAD_FAILED' })
  retry.mockReturnValue({ ...task, status: 'downloading' })
  expect(await invokeTool('retry_download', { taskId, runId: flows.newFlowRunId() })).toMatchObject({ isError: true })
  expect(await invokeTool('retry_download', { taskId, runId })).toMatchObject({
    value: { taskId, runId, nodeId, status: 'downloading' },
  })
  tasks.set(taskId, { ...task, errorCode: 'HUA_TASK_RESULT_EXPIRED' })
  expect(await invokeTool('retry_download', { taskId })).toMatchObject({ error: { info: { code: 'HUA_TASK_RESULT_EXPIRED' } } })
  expect(retry).toHaveBeenCalledExactlyOnceWith(taskId, { downloadOnly: true })
  expect(approve).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

it('writes only the missing version for the latest failed run without starting another attempt', async () => {
  const { ctx, invokeTool, task, tasks, retry, approve, create, nodes, transact } = await manualTasks('succeeded')
  const runId = flows.newFlowRunId()
  const state = {
    nodeId, runId, genTaskId: taskId, status: 'failed', errorCode: 'HUA_FLOW_STORAGE_FAILED', createdAt: 1, updatedAt: 3,
  } as const
  const latest = vi.spyOn(ctx.flows, 'nodeState').mockReturnValue(state)
  const second = newMediaObjectId()
  tasks.set(taskId, { ...task, resources: [
    { role: 'output', ordinal: 1, slot: 'image', mediaId: second },
    { role: 'input', ordinal: 0, slot: 'image', mediaId: newMediaObjectId() },
    { role: 'output', ordinal: 0, slot: 'image', mediaId },
  ] })
  const version = { taskId, mediaIds: [mediaId, second] }
  const saved = { ...nodes[0]!, data: { ...image, mediaView: { versions: [version] } } }
  const save = () => invokeTool('retry_save', { taskId, runId })
  expect(await save()).toMatchObject({ value: { taskId, runId, nodeId, status: 'succeeded' } })
  nodes[0] = saved
  expect(await save()).toMatchObject({ isError: false })
  latest.mockReturnValue({ ...state, genTaskId: newGenTaskId() })
  expect(await save()).toMatchObject({ isError: true })
  expect(transact).toHaveBeenCalledExactlyOnceWith(canvasId, { author: 'plan', planRunId: runId }, [
    { kind: 'write_node', node: saved },
  ])
  expect(retry).not.toHaveBeenCalled()
  expect(approve).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

it.each(['direct', 'confirm'] as const)('quotes the original failure without approving or retrying the edited node in %s mode', async mode => {
  const { ctx, nodes, task, tasks, invokeTool, approve, retry, resolveSource, removePolicy } = await manualTasks()
  removePolicy()
  ctx.provide('huaSpendPolicy', { approve, generationMode: () => mode })
  tasks.set(taskId, { ...task, providerFailureConfirmed: true })
  nodes[0] = { ...nodes[0]!, data: { ...image, params: { size: '1024x1024', quality: 'low' } } }
  resolveSource.mockReturnValue('cloud')
  const result = await invokeTool('estimate_retry', { taskId })
  assert(typeof result.value === 'string')
  expect(JSON.parse(result.value)).toMatchObject({ count: 1, source: 'byok',
    items: [{ resolution: '1536x1024', ratio: '3:2' }], estimate: { amount: task.estimate.amount, currency: 'USD' } })
  expect(result.value).not.toContain('private')
  tasks.set(taskId, { ...task, status: 'unknown' })
  expect((await invokeTool('estimate_retry', { taskId })).isError).toBe(true)
  expect(approve).not.toHaveBeenCalled()
  expect(retry).not.toHaveBeenCalled()
})

it.each([true, false])('uses only the failed video draft for a retry preview with original frame = %s', async hasFrame => {
  const { ctx, agent, task, tasks, nodes, approve, invokeTool, retry } = await manualTasks()
  ctx.connections.upsert({
    id: newConnectionId(), kind: 'video', source: 'byok', upstream: 'volcengine-ark', format: 'volcengine-ark',
    baseUrl: 'https://byok.invalid', secretRef: 'test-ref', models: [video.model],
    weight: 1, enabled: true, health: 'healthy', healthScore: 1,
  })
  const draft = {
    model: video.model, params: { ...video.params, prompt: video.prompt },
    media: hasFrame ? [{ kind: 'image', role: 'first_frame', mediaObjectId: mediaId } as const] : [],
  }
  const validated = ctx.generation.validate(draft)
  tasks.set(taskId, { ...task, draft, model: video.model, config: validated.config,
    estimate: ctx.generation.estimate(validated), providerFailureConfirmed: true })
  nodes[0] = { ...nodes[0]!, data: { ...video, mediaSlots: { firstFrame: [{
    id: newSlotItemId(), order: 0, required: true, source: { type: 'media_object', mediaObjectId: newMediaObjectId() },
  }] } } }
  let targets: kit.ApprovalTargets | undefined
  approve.mockImplementation(async exec => {
    const tool = ctx.huaTools.get('retry_task', agent)
    assert(tool?.sideEffect === 'spend')
    targets = (await tool.approvalDetails(exec.arguments, exec)).targets
    return false
  })
  await invokeTool('retry_task', { taskId })
  expect(approve).toHaveBeenCalledOnce()
  expect(targets?.nodes[0]).toMatchObject({ nodeId, name: video.title, video: true, settings: { model: volcengineSeedance20Spec.displayName, resolution: '720p', duration: 5 },
    ...(hasFrame && { thumbnail: { mediaId, video: false } }) })
  expect(retry).not.toHaveBeenCalled()
})

it('prices the persisted manual draft and retries a provider-confirmed failure only after approval', async () => {
  const { ctx, agent, task, tasks, invokeTool, approve, retry, create, nodes } = await manualTasks()
  approve.mockImplementation(async exec => {
    const tool = ctx.huaTools.get('retry_task', agent)
    assert(tool?.sideEffect === 'spend')
    expect(await tool.approvalDetails(exec.arguments, exec)).toMatchObject({
      target: taskId, targets: { canvasId, title: '画布', nodes: [{ nodeId, name: '生图' }] },
    })
    return true
  })
  tasks.set(taskId, { ...task, providerTaskId: 'remote', providerFailureConfirmed: true, errorCode: 'HUA_GEN_PROVIDER_FAILED' })
  nodes[0] = { ...nodes[0]!, data: { ...image, prompt: 'later edits' } }
  retry.mockReturnValue({ ...task, status: 'queued', statusVersion: 3 })
  const result = await invokeTool('retry_task', { taskId })
  expect(result).toMatchObject({ concludesTurn: true, value: { taskId, status: 'queued', statusVersion: 3 } })
  expect(approve).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ name: 'retry_task' }), task.estimate)
  expect(retry).toHaveBeenCalledExactlyOnceWith(taskId, { approval: {
    initiator: { author: 'agent', sessionId, callId }, estimate: task.estimate,
    digest: taskApprovalDigest(task.draft, ctx.generation.validate(task.draft), task.estimate, task.source),
  } })
  expect(create).not.toHaveBeenCalled()
  expect(JSON.stringify(result)).not.toContain('private')
})

it.each([true, false])('requires a failure receipt before quoting an older attempt with provider ID present = %s', async hasId => {
  const { ctx, task, tasks, invokeTool, approve, retry } = await manualTasks()
  tasks.set(taskId, { ...task, ...(hasId && { providerTaskId: 'remote' }), errorCode: 'HUA_GEN_PROVIDER_FAILED' })
  const estimate = vi.spyOn(ctx.generation, 'estimate')
  expect(await invokeTool('retry_task', { taskId })).toMatchObject({ isError: true })
  expect(estimate).not.toHaveBeenCalled()
  expect(approve).not.toHaveBeenCalled()
  expect(retry).not.toHaveBeenCalled()
})

it.each(['denied', 'changed', 'unbound', 'unconfirmed'] as const)('prevents retry when approval is %s', async reason => {
  const { task, invokeTool, approve, retry, tasks, canvasForSession } = await manualTasks()
  tasks.set(taskId, { ...task, providerFailureConfirmed: true })
  approve.mockImplementation(async () => {
    if (reason === 'changed') tasks.set(taskId, { ...task, providerFailureConfirmed: true, statusVersion: 4 })
    if (reason === 'unbound') canvasForSession.mockReturnValue(undefined)
    if (reason === 'unconfirmed') tasks.set(taskId, { ...task, providerTaskId: 'remote' })
    return reason !== 'denied'
  })
  expect(await invokeTool('retry_task', { taskId })).toMatchObject({ isError: true })
  expect(approve).toHaveBeenCalledOnce()
  expect(retry).not.toHaveBeenCalled()
})

it.each(['unknown', 'download', 'expired', 'reconciling', 'succeeded'] as const)('does not requeue a %s result for generation', async reason => {
  const { task, tasks, invokeTool, approve, retry } = await manualTasks()
  tasks.set(taskId, {
    ...task, status: reason === 'unknown' || reason === 'succeeded' ? reason : 'failed', reconciling: reason === 'reconciling',
    errorCode: reason === 'download' ? 'HUA_TASK_DOWNLOAD_FAILED' : reason === 'expired' ? 'HUA_TASK_RESULT_EXPIRED' : 'HUA_GEN_PROVIDER_FAILED',
  })
  expect(await invokeTool('retry_task', { taskId })).toMatchObject({ isError: true })
  if (reason === 'unknown') {
    expect(await invokeTool('retry_download', { taskId })).toMatchObject({ isError: true })
    expect(await invokeTool('retry_task', { taskId, confirmUnknown: true })).toMatchObject({ isError: true })
  }
  expect(approve).not.toHaveBeenCalled()
  expect(retry).not.toHaveBeenCalled()
})

it('lists the same public parameters and selectable routes as the Host without exposing connection settings', async () => {
  const { ctx, invokeTool, approve, create } = await setup()
  ctx.connections.selector.register({
    id: newConnectionId(), kind: 'image', source: 'byok', upstream: 'private-relay', format: 'openai-compatible',
    baseUrl: 'https://private.invalid', secretRef: 'private-ref', models: [image.model],
    weight: 1, enabled: true, health: 'healthy', healthScore: 1,
  })
  vi.spyOn(ctx.llm, 'listProviders').mockReturnValue([{ id: 'local', name: '对话' }])
  const chat = { provider: 'local', id: 'chat', name: '对话' }
  vi.spyOn(ctx.llm, 'listModels').mockResolvedValue([chat])
  vi.spyOn(ctx.llm, 'resolveModelInfo').mockResolvedValue({ ...chat, context: { contextWindow: 4096 } })
  const result = await invokeTool('list_models', {})
  expect(result).toMatchObject({ isError: false, value: [
    { kind: 'llm', key: 'chat', available: true, params: { contextWindow: 4096 } },
    {
      kind: 'image', key: image.model, source: 'byok', available: true, capabilities: openAIImageSpec.capabilities,
      params: { properties: { quality: { default: 'medium' } } },
    },
    { kind: 'video', key: video.model, available: false },
  ] })
  expect(result.value).toHaveProperty('[2].params')
  expect(JSON.stringify(result)).not.toContain('private')
  ctx.connections.setSourceFor('image', 'cloud')
  expect(await invokeTool('list_models', { kind: 'image' })).toMatchObject({ value: [{ key: image.model, available: false }] })
  expect(approve).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

it('lists the cloud service without its internal connection format', async () => {
  const { ctx, invokeTool } = await setup('queued', 'image', true)
  ctx.connections.registerCloudConnection({
    kind: 'image', gatewayBaseUrl: 'https://gw.example.test', models: [image.model],
  })
  const result = await invokeTool('list_connections', { kind: 'image' })
  expect(result.value).toMatchObject([{ source: 'cloud', upstream: '云端 AI' }])
  expect(JSON.stringify(result)).not.toContain('hua-cloud')
})

it('selects only the requested source and leaves the generation policy in control', async () => {
  const { ctx, invokeTool, invoke, approve, create } = await setup()
  expect((await invokeTool('select_model_source', { kind: 'image', source: 'invalid' })).isError).toBe(true)
  for (const kind of ['image', 'video', 'llm', 'audio'] as const) {
    const selection = { kind, source: 'cloud' }
    expect(ctx.connections.sourceFor(kind)).toBe('byok')
    expect(await invokeTool('select_model_source', selection)).toMatchObject({ isError: false, value: selection })
    expect(ctx.connections.sourceFor(kind)).toBe('cloud')
    expect(await invokeTool('read_model_source', { kind })).toMatchObject({ value: selection })
  }
  expect(await invokeTool('select_model_source', { kind: 'image', source: 'byok' })).toMatchObject({ value: { source: 'byok' } })
  expect(approve).not.toHaveBeenCalled()
  approve.mockResolvedValue(false)
  expect((await invoke()).isError).toBe(true)
  expect(approve).toHaveBeenCalledOnce()
  expect(create).not.toHaveBeenCalled()
})

async function settingsHost() {
  const host = await setup('queued', 'image', 'vendors')
  const remote: unknown = host.ctx.get('connectionsRemote')
  assert(remote instanceof connectionPlugin.ConnectionsRemoteController)
  return { ...host, remote }
}

const config = {
  kind: 'image', upstream: '官方图片', format: 'volcengine-ark', vendor: 'volcengine',
  models: [], baseUrl: 'https://private.invalid/v1', weight: 3,
} as const

it('validates the other capability before creating or updating either connection', async () => {
  const { invokeTool, remote } = await settingsHost()
  const companion = { kind: 'video', format: config.format, models: [] }
  const invalid = [
    { ...companion, secret: 'private' }, { ...companion, kind: 'image' },
    { ...companion, weight: 0 }, { kind: 'video', format: config.format }, null,
  ]
  for (const value of invalid) {
    expect((await invokeTool('create_connection', { ...config, companion: value })).isError).toBe(true)
  }
  expect(await remote.list()).toEqual([])
  await invokeTool('create_connection', { ...config, companion })
  const [image] = await remote.list('image')
  assert(image?.serviceId)
  expect(await remote.list('video')).toMatchObject([{ serviceId: image.serviceId, credentialConfigured: false }])
  const before = await remote.list()
  for (const value of invalid) {
    expect((await invokeTool('update_connection', { id: image.id, enabled: false, companion: value })).isError).toBe(true)
  }
  expect(await remote.list()).toEqual(before)
  await invokeTool('update_connection', { id: image.id, companion: { ...companion, weight: 7, enabled: false } })
  expect(await remote.list('video')).toMatchObject([{
    serviceId: image.serviceId, credentialConfigured: false, weight: 7, enabled: false,
  }])
})

it('uses settings for vendor discovery, creation and partial edits without accepting credentials', async () => {
  const { invokeTool, remote } = await settingsHost()
  expect((await invokeTool('list_vendors', {})).value).toEqual(remote.vendors())
  for (const extra of [{ secret: 'private' }, { source: 'cloud' }, { id: newConnectionId() }]) {
    expect((await invokeTool('create_connection', { ...config, ...extra })).isError).toBe(true)
  }
  expect(await remote.list()).toEqual([])
  const created = await invokeTool('create_connection', config)
  const [view] = await remote.list('image')
  assert(view)
  const masked = { ...view, baseUrl: 'https://••••' }
  expect(created.value).toMatchObject(masked)
  expect(created.value).toMatchObject({ next: '请用户在「设置 → 生成模型 → 我的连接」填写密钥，不要在对话中提供。' })
  expect(JSON.stringify(created)).not.toContain('private.invalid')
  expect((await invokeTool('list_connections', { kind: 'image' })).value).toEqual([masked])
  const changed = await invokeTool('update_connection', { id: view.id, enabled: false })
  expect(changed.value).toMatchObject({ ...masked, enabled: false })
  expect(changed.value).toMatchObject({ next: '请用户在「设置 → 生成模型 → 我的连接」填写密钥，不要在对话中提供。' })
  expect((await invokeTool('update_connection', { id: newConnectionId(), enabled: true })).isError).toBe(true)
  expect(await remote.list()).toEqual([{ ...view, enabled: false }])
  const endpoints = { imageGeneration: '/relay/{model}' }
  expect((await invokeTool('update_connection', { id: view.id, endpoints })).value).toMatchObject({ endpoints })
  expect((await invokeTool('update_connection', { id: view.id, weight: 7 })).value).toMatchObject({ endpoints })
  expect((await invokeTool('update_connection', { id: view.id, endpoints: {} })).value).not.toHaveProperty('endpoints')
})

it.each([['volcengine', 'volcengine-ark'], ['google', 'google-genai']])('rejects nested %s query tokens on creation and update', async (vendor, format) => {
  const { invokeTool, remote } = await settingsHost()
  const video = { ...config, vendor, format, kind: 'video' }
  const endpoints = { videoCreate: '/submit', videoQuery: '/foo/{i{model}d}/{id}' }
  expect((await invokeTool('create_connection', { ...video, endpoints })).isError).toBe(true)
  expect(await remote.list()).toEqual([])
  const valid = { ...endpoints, videoQuery: '/foo/{model}/{id}' }
  expect((await invokeTool('create_connection', { ...video, endpoints: valid })).value).toMatchObject({ endpoints: valid })
  const [view] = await remote.list()
  assert(view)
  expect((await invokeTool('update_connection', { id: view.id, endpoints })).isError).toBe(true)
  expect(await remote.list()).toMatchObject([{ endpoints: valid }])
})

it('directs chat credentials to assistant models and rejects insecure generation addresses', async () => {
  const { invokeTool, remote } = await settingsHost()
  const chat = await invokeTool('create_connection', {
    ...config, kind: 'llm', vendor: 'compatible', format: 'openai-compatible', models: ['custom'], enabled: false,
  })
  expect(chat.value).toMatchObject({ next: '请用户在「设置 → 助手模型 → 我的连接」填写密钥，不要在对话中提供。' })
  const insecure = 'http://river.invalid/v1'
  expect((await invokeTool('create_connection', { ...config, baseUrl: insecure })).isError).toBe(true)
  const saved = await remote.upsert({ ...config, models: [], source: 'byok' })
  const changed = await invokeTool('update_connection', { id: saved.id, baseUrl: insecure })
  expect(changed.isError).toBe(true)
  expect(await remote.list('image')).toEqual([saved])
})

it.each(['403', 'offline'])('keeps both keys out of settings and assistant diagnostics on %s', async failure => {
  const { invokeTool, remote } = await settingsHost()
  vi.stubEnv('HUA_MODEL_MODE', 'real')
  const network = vi.fn(async () => {
    if (failure === 'offline') throw new Error('offline')
    return new Response(null, { status: 403 })
  })
  vi.stubGlobal('fetch', network)
  onTestFinished(() => {
    vi.unstubAllGlobals()
    vi.unstubAllEnvs()
  })
  const input = { ...config, models: [], source: 'byok' as const }
  const baseUrl = 'https://relay.invalid/prefix'
  const { id } = await remote.upsert({ ...input, baseUrl, secret: 'private-key' })
  const result = failure === '403' ? { status: 403, outcome: 'auth' } : { outcome: 'unreachable' }
  for (const key of ['private', 'replacement']) {
    if (key === 'replacement') await remote.upsert({ ...input, id, baseUrl, secret: 'replacement-key', endpoints: {} })
    const part = key + '%2dkey'
    const refused = await invokeTool('update_connection', { id, endpoints: { imageGeneration: '/' + part } })
    const prefix = await invokeTool('update_connection', { id, baseUrl: baseUrl + '/' + part })
    for (const error of [refused, prefix]) {
      expect(error.isError).toBe(true)
      expect(JSON.stringify(error)).toContain('请勿将密钥写入连接地址或接口路径')
    }
    const settings = await remote.test(id)
    const probe = await invokeTool('test_connection', { id })
    for (const value of [settings, probe.value]) expect(value).toMatchObject({ ...result, path: '/prefix/models' })
    const endpoints = { imageGeneration: '/proxy/%2f/{model}' }
    const updated = await invokeTool('update_connection', { id, endpoints })
    expect(updated.value).toMatchObject({ baseUrl: 'https://••••', endpoints })
    const list = await invokeTool('list_connections', {})
    expect(list.value).toMatchObject([{ id, endpoints }])
    expect(decodeURIComponent(JSON.stringify([refused, prefix, settings, probe, updated, list]))).not.toMatch(/private-key|replacement-key/)
  }
})

it('keeps keys in settings, rejects origin changes and removes the saved credential with the connection', async () => {
  const { invokeTool, remote, unset, ctx } = await settingsHost()
  const { id } = await remote.upsert({ ...config, models: [], source: 'byok', secret: 'private-key' })
  expect((await invokeTool('update_connection', { id, secret: 'replacement' })).isError).toBe(true)
  const denied = await invokeTool('update_connection', { id, baseUrl: 'https://other.invalid' })
  expect(denied.isError).toBe(true)
  expect(JSON.stringify(denied)).toContain('我的连接')
  expect(ctx.connections.list()[0]?.baseUrl).toBe(config.baseUrl)
  const endpoints = { imageGeneration: '/draw/{model}' }
  const refused = await invokeTool('update_connection', { id, endpoints: { imageGeneration: '/private-key/draw' } })
  expect(refused.isError).toBe(true)
  expect(JSON.stringify(refused)).not.toContain('private-key')
  expect((await invokeTool('list_connections', {})).value).not.toHaveProperty('0.endpoints')
  const updated = await invokeTool('update_connection', { id, weight: 2, endpoints })
  expect(updated.value).toMatchObject({ endpoints })
  expect(updated.value).toMatchObject({ id, weight: 2, credentialConfigured: true })
  const list = await invokeTool('list_connections', {})
  expect(JSON.stringify([updated, list, denied])).not.toMatch(/abcd|private|secretRef|maskedSecret|HUA_CONNECTION_/)
  vi.spyOn(ctx.connections, 'test').mockResolvedValue({
    ok: false, outcome: 'auth', status: 401, latencyMs: 12, message: 'private upstream text',
  })
  const probe = await invokeTool('test_connection', { id })
  expect(probe.value).toEqual({ id, ok: false, outcome: 'auth', status: 401, latencyMs: 12 })
  expect(JSON.stringify(probe)).not.toContain('private')
  vi.mocked(ctx.connections.test).mockRejectedValue(new Error('private upstream failure'))
  const failed = await invokeTool('test_connection', { id })
  expect(failed.isError).toBe(true)
  expect(JSON.stringify(failed)).not.toContain('private')
  expect((await invokeTool('remove_connection', { id })).value).toEqual({ id })
  expect(unset).toHaveBeenCalledOnce()
  expect(await remote.list()).toEqual([])
})

it('keeps Host cloud routes read-only', async () => {
  const { invokeTool, ctx, remote } = await settingsHost()
  const id = newConnectionId()
  ctx.connections.registerCloudConnection({ id, kind: 'image', gatewayBaseUrl: 'https://gateway.invalid', models: [image.model] })
  const before = await remote.list()
  expect((await invokeTool('update_connection', { id, enabled: false })).isError).toBe(true)
  expect((await invokeTool('remove_connection', { id })).isError).toBe(true)
  expect(await remote.list()).toEqual(before)
})

it('distinguishes missing, free and built-in prices and only changes local overrides', async () => {
  const { invokeTool, remote, ctx } = await settingsHost()
  const cloudSource = ctx.connections.sourceFor('llm')
  const custom = { provider: 'local', model: 'custom' }
  const builtin = { provider: 'openai', model: 'gpt-4o' }
  const unit = '每百万 token'
  expect((await invokeTool('read_model_price', custom)).value).toEqual({
    ...remote.getModelPrice(custom.provider, custom.model), unit, source: 'missing',
  })
  for (const key of [custom, builtin]) {
    const args = { ...key, currency: 'CNY', input: 0, output: 2, cacheWrite: 1 }
    expect((await invokeTool('save_model_price', { ...args, output: -1 })).isError).toBe(true)
    const saved = await invokeTool('save_model_price', args)
    expect(saved.value).toEqual({ ...remote.getModelPrice(key.provider, key.model), unit, source: 'user' })
    expect(saved.value).toMatchObject({ effective: { currency: 'CNY', input: 0, output: 2, cacheRead: 0, cacheWrite: 1 } })
    expect((await invokeTool('list_model_prices', {})).value).toEqual(
      (await remote.listChatModelPrices()).map(view => ({ ...view, source: view.effective?.source ?? 'missing', unit })),
    )
    const removed = await invokeTool('remove_model_price', key)
    expect(removed.value).toMatchObject(key === custom ? { source: 'missing' } : { source: 'builtin', effective: { currency: 'USD' } })
  }
  expect(ctx.connections.listModelPrices()).toEqual([])
  expect(ctx.connections.sourceFor('llm')).toBe(cloudSource)
})

describe('用量与账号只读工具', () => {
  it('按模型和半开时间区间返回与设置页面相同的分币种参考费用', async () => {
    const { ctx, invokeTool } = await setup()
    await ctx.plugin(usage)
    for (const [createdAt, modelKey] of [[10, 'chat'], [11, 'other'], [12, 'chat']] as const) {
      usage.recordUsage(ctx, {
        callRef: String(createdAt), modelKey, createdAt, source: 'byok', metric: 'token', quantity: 3,
        costRef: 0.25, currency: 'USD', latencyMs: 1, outcome: 'succeeded',
      })
    }
    const args = { from: 10, to: 12, modelKey: 'chat', source: 'byok' } as const
    const expected = ctx.huaUsage.breakdown(args)
    expect(expected.byokCostRef).toEqual([{ currency: 'USD', costRef: 0.25 }])
    expect(await invokeTool('read_usage', args)).toMatchObject({ isError: false, value: expected })
    expect(await invokeTool('read_usage', { from: 12, to: 10 })).toMatchObject({ isError: true })
  })

  async function billing() {
    const fixture = await setup()
    const account = {
      phase: 'signed-in', user: { displayName: 'private-name', id: 'private-user' }, accountId: 'private-account',
      login: { userCode: 'private-code', verifyUrl: 'private-url' }, error: null,
    }
    const balance = { available: '9007199254740993', held: '1', total: '9007199254740994', usedThisMonth: '37', asOf: 20 }
    const view = { state: 'valid', plan: 'pro', offline: false, error: null, balanceStale: false, balance, expiresAt: 100 }
    const membership = { tier: 'pro', startsAt: 5, endsAt: 500, nextGrantAt: 250, addons: [] }
    const items = [{ productId: 'pro', priceMinor: '1999', currency: 'CNY' }]
    const offers = vi.fn(async () => ({ membership, items }))
    const refresh = vi.fn(async () => view)
    const transactions = vi.fn(async () => ({ items: [{ delta: '-37', balanceAfter: balance.available }], nextCursor: 'next' }))
    const orders = vi.fn(async () => ({
      items: [{
        orderId: '01950000-0000-7000-8000-000000000001', productId: 'pro', amountMinor: '1999', currency: 'CNY',
        status: 'paid', paymentStatus: 'paid', grantStatus: 'granted', expiresAt: 40, checkoutUrl: 'private-url',
      }], nextCursor: null,
    }))
    fixture.ctx.provide('huaAccount', { state: () => account })
    fixture.ctx.provide('huaEntitlements', { state: () => view, refresh, offers, transactions, orders })
    return { ...fixture, account, view, membership, items, offers, refresh, transactions, orders }
  }

  it('未登录仍能查询公开价格，账号与商品结果不包含身份、授权信息或私人会员周期', async () => {
    const { account, invokeTool, items, refresh, transactions } = await billing()
    account.phase = 'signed-out'
    const result = await invokeTool('read_account', {})
    expect(result).toMatchObject({ isError: false, value: { phase: 'signed-out' } })
    expect(JSON.stringify(result)).not.toContain('private-')
    expect((await invokeTool('list_plans', {})).value).toEqual({ items })
    expect(await invokeTool('read_balance', { refresh: true })).toMatchObject({ value: { balance: null, stale: true } })
    expect(refresh).not.toHaveBeenCalled()
    transactions.mockRejectedValueOnce(new AccountError('HUA_ACCOUNT_NOT_SIGNED_IN', 'private-account'))
    const failure = await invokeTool('list_transactions', {})
    expect(failure).toMatchObject({ isError: true, error: { info: { code: 'HUA_ACCOUNT_NOT_SIGNED_IN' } } })
    expect(JSON.stringify(failure)).not.toContain('private-account')
  })

  it('把会员周期与凭证有效期分开，离线过期时只显示标有同步时间的缓存', async () => {
    const { account, view, membership, invokeTool, offers, refresh } = await billing()
    expect(await invokeTool('read_membership', { refresh: true })).toMatchObject({
      value: { membership, cacheExpiresAt: 100, stale: false },
    })
    expect(refresh).toHaveBeenCalledOnce()
    expect(await invokeTool('read_balance', {})).toMatchObject({ value: { balance: view.balance, stale: false } })
    view.balanceStale = true
    expect(await invokeTool('read_balance', { refresh: true })).toMatchObject({ value: { balance: view.balance, stale: true } })
    account.phase = 'offline'
    view.state = 'expired'
    expect(await invokeTool('read_membership', {})).toMatchObject({
      value: { state: 'expired', offline: true, membership: null, stale: true },
    })
    expect(offers).toHaveBeenCalledOnce()
    expect(await invokeTool('read_balance', {})).toMatchObject({ value: { balance: view.balance, stale: true, offline: true } })
  })

  it('查询会员周期期间切换账号时丢弃旧账号结果', async () => {
    const { account, invokeTool, offers, membership, items } = await billing()
    offers.mockImplementationOnce(() => {
      account.accountId = 'other-account'
      return Promise.resolve({ membership, items })
    })
    expect(await invokeTool('read_membership', {})).toMatchObject({
      isError: true, error: { info: { code: 'HUA_ACCOUNT_NOT_SIGNED_IN' } },
    })
  })

  it('传递账变与订单分页条件，保留整数金额和状态，排除支付链接', async () => {
    const { invokeTool, orders, transactions, approve } = await billing()
    const args = { from: 1, to: 20, model: 'chat', type: 'settle', cursor: 'page2', limit: 2 }
    expect(await invokeTool('list_transactions', args)).toMatchObject({
      value: { items: [{ delta: '-37', balanceAfter: '9007199254740993' }], nextCursor: 'next' },
    })
    expect(transactions).toHaveBeenCalledWith(args, expect.any(AbortSignal))
    const filter = { status: 'paid', cursor: 'page2', limit: 1 }
    const result = await invokeTool('list_orders', filter)
    expect(orders).toHaveBeenCalledWith(filter, expect.any(AbortSignal))
    expect(result).toMatchObject({ value: { items: [{ amountMinor: '1999', currency: 'CNY', status: 'paid', grantStatus: 'granted' }], nextCursor: null } })
    expect(JSON.stringify(result)).not.toContain('private-url')
    expect(await invokeTool('list_orders', { limit: 101 })).toMatchObject({ isError: true })
    expect(await invokeTool('list_transactions', { from: 3, to: 3 })).toMatchObject({ isError: true })
    expect(approve).not.toHaveBeenCalled()
  })
})

it.each(['auth_failed', 'permission_denied'] as const)('returns separate deletion confirmations after %s', async failure => {
  const { ctx, invokeTool } = await setup()
  const item: ReviewSummary = {
    id: 'review', mediaId, provider: 'Studio', accounts: [], tasks: [], state: 'ready', failure: null,
    canRetry: false, canDelete: true, cleanupAt: 1, deletionRefusal: null, cleanupPaused: false, remoteDeletion: true,
  }
  const remove = vi.fn(async () => {}).mockImplementationOnce(async () => {
    item.state = 'deleting'
    item.failure = item.deletionRefusal = failure
    item.cleanupPaused = true
    throw new ReviewError(failure)
  })
  ctx.provide('mediaReview', { registrations: () => [item], remove })
  await vi.waitFor(() => { expect(ctx.huaTools.get('delete_media_review')).toBeDefined() })
  async function request(confirmation?: string) {
    const result = await invokeTool('delete_media_review', { id: item.id, ...(confirmation ? { confirmation } : {}) })
    assert(typeof result.value === 'string')
    return JSON.parse(result.value) as { confirmation: string; localConfirmation: string; summary: string; deleted: boolean }
  }
  const initial = await request()
  const refused = await request(initial.confirmation)
  expect(refused).toMatchObject({ deleted: false, item: { deletionRefusal: failure, cleanupPaused: true } })
  expect(refused.summary).toContain('厂商拒绝删除')
  expect(refused.summary).toContain('厂商处的副本仍在')
  expect(refused.localConfirmation).toBeTruthy()
  expect(refused.confirmation).not.toBe(refused.localConfirmation)
  expect(await request(initial.confirmation)).toEqual(refused)
  expect(remove).toHaveBeenCalledExactlyOnceWith(item.id, true)
  const remote = failure === 'permission_denied'
  expect((await request(remote ? refused.confirmation : refused.localConfirmation)).deleted).toBe(true)
  expect(remove).toHaveBeenLastCalledWith(item.id, remote)
})

it('scopes registration tools to readable media and invalidates confirmation after a change', async () => {
  const { ctx, invokeTool, create } = await setup()
  const item = {
    id: 'review', mediaId, provider: 'Studio', accounts: [], tasks: [], state: 'failed', failure: 'upload_timeout',
    canRetry: true, canDelete: true, cleanupAt: 1, deletionRefusal: null, cleanupPaused: false, remoteDeletion: true as boolean,
  } satisfies import('@hua/media-review').ReviewSummary
  const outside = { ...item, id: 'other', mediaId: newMediaObjectId() }
  const remove = vi.fn(async () => {})
  const retry = vi.fn(() => 'retry')
  ctx.provide('mediaReview', { registrations: () => [item, outside], retry, remove, imageStatus: () => 'missing' })
  await vi.waitFor(() => { expect(ctx.huaTools.get('list_media_reviews')).toBeDefined() })
  const apply = vi.spyOn(ctx.canvas, 'apply')
  const result = await invokeTool('list_media_reviews', {})
  assert(typeof result.value === 'string')
  expect(JSON.parse(result.value)).toEqual([{ ...item, inUse: false }])
  expect((await invokeTool('retry_media_review', { id: 'other' })).isError).toBe(true)
  expect((await invokeTool('delete_media_review', { id: 'other' })).isError).toBe(true)
  expect((await invokeTool('retry_media_review', { id: item.id })).isError).toBe(false)
  expect(retry).toHaveBeenCalledExactlyOnceWith(item.id)
  expect(create).not.toHaveBeenCalled()
  const preview = await invokeTool('delete_media_review', { id: item.id })
  assert(typeof preview.value === 'string')
  const { confirmation } = JSON.parse(preview.value) as { confirmation: string }
  expect(confirmation).toBeTruthy()
  item.remoteDeletion = false
  const stale = await invokeTool('delete_media_review', { id: item.id, confirmation })
  expect(remove).not.toHaveBeenCalled()
  assert(typeof stale.value === 'string')
  const next = JSON.parse(stale.value) as { confirmation: string }
  expect(stale.value).toContain('需要到厂商控制台删除')
  expect(next.confirmation).not.toBe(confirmation)
  await invokeTool('delete_media_review', { id: item.id, confirmation: next.confirmation })
  expect(remove).toHaveBeenCalledExactlyOnceWith(item.id, false)
  expect((await invokeTool('canvas_set_real_person_mode', { enabled: true })).isError).toBe(true)
  expect((await invokeTool('canvas_set_real_person_mode', { enabled: false })).isError).toBe(false)
  expect(apply).toHaveBeenCalledWith(canvasId, [{ op: 'set_real_person_mode', enabled: false }], expect.objectContaining({ author: 'agent' }))
})

it('edits a single generation model split through update_connection without rewriting either service', async () => {
  const { invokeTool, remote } = await settingsHost()
  await invokeTool('create_connection', config)
  await invokeTool('create_connection', config)
  const [a, b] = await remote.list('image')
  assert(a?.modelShares && b)
  const model = Object.keys(a.modelShares)[0]!
  const modelShare = { model, percent: 30 }
  expect((await invokeTool('update_connection', { id: a.id, modelShare: { model, percent: 0 } })).isError).toBe(true)
  expect((await invokeTool('update_connection', { id: b.id, enabled: false, modelShare })).isError).toBe(true)
  expect((await invokeTool('update_connection', { id: b.id, modelShare })).value).toEqual({ id: b.id, ...modelShare })
  expect((await invokeTool('list_connections', { kind: 'image' })).value).toMatchObject([
    { id: a.id, modelShares: { [model]: 70 } }, { id: b.id, enabled: true, modelShares: { [model]: 30 } },
  ])
  await invokeTool('update_connection', { id: a.id, modelShare: { model, percent: 100 } })
  await invokeTool('remove_connection', { id: a.id })
  expect((await invokeTool('list_connections', { kind: 'image' })).value).toMatchObject([
    { id: b.id, modelShares: { [model]: 100 } },
  ])
})
