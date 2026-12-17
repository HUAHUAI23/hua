import { Context } from '@deepseek-ai/cordis'
import {
  MemorySessionDataService, mountAgentLoopTestDependencies, mountAgentLoopTestHarness, replaySessionFixture,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { JobId } from '@deepseek-ai/dsh-jobs'
import { createToolResultMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SESSION_FORMAT_VERSION, SessionId, SessionLogOffset } from '@deepseek-ai/dsh-session'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as kit from '@hua/agent-kit'
import type { CanvasService } from '@hua/canvas'
import { GenTaskIdSchema, type CanvasNode, type GenTaskStatus } from '@hua/contracts'
import { openTestDatabase } from '@hua/db'
import * as flows from '@hua/flows'
import type { GenTask, GenTasks } from '@hua/gen-tasks'
import * as generation from '@hua/generation'
import { openAIImageSpec } from '@hua/generation-openai-images'
import { newCanvasId, newMediaObjectId, newNodeId } from '@hua/ids'
import { volcengineSeedance20Spec } from '@hua/model-catalog'
import { assert, describe, expect, it, onTestFinished, vi } from 'vitest'
import * as plugin from '../src/index.ts'

const sessionId = SessionId('session-image')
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

async function setup(status: GenTaskStatus = 'queued', kind: 'image' | 'video' = 'image') {
  const ctx = new Context()
  const { database, cleanup } = openTestDatabase()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { cleanup() }
  })
  ctx.provide('huaDb', database)
  ctx.provide('canvasYjs', { transact: vi.fn() })
  ctx.provide('mediaDerive', { derive: vi.fn() })
  ctx.provide('mediaStore', { importStream: vi.fn() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(kit)
  const nodes: CanvasNode[] = [{
    id: nodeId, createdBy: 'person', frame: { position: { x: 0, y: 0 } }, data: kind === 'image' ? image : video,
  }]
  const canvasForSession = vi.fn<CanvasService['canvasForSession']>(() => canvasId)
  ctx.provide('canvas', {
    canvasForSession, read: id => ({ id, seq: 1, nodes, edges: [] }),
    apply: vi.fn(), get: vi.fn(), create: vi.fn(), list: vi.fn(), bindSession: vi.fn(),
    canUndoAgentCall: vi.fn(), undoAgentCall: vi.fn(), fingerprint: vi.fn(), describeChanges: vi.fn(),
  } satisfies CanvasService)
  await ctx.plugin(generation)
  ctx.generation.models.register(openAIImageSpec)
  ctx.generation.models.register(volcengineSeedance20Spec)
  let submitted: GenTask | undefined
  const create = vi.fn<GenTasks['create']>(input => {
    const validated = ctx.generation.validate(input.draft)
    submitted = {
      ...input, id: taskId, status, config: validated.config, model: validated.model,
      estimate: ctx.generation.estimate(validated), statusVersion: 1, attempt: 0,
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
  ctx.provide('connections', { resolveSource } as never)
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
  return { ctx, agent, registration, nodes, canvasForSession, create, attachJob, retry, cancel, approve, removePolicy, controller, invoke, invokeTool, resolveSource }
}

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
    ['unbound', 'HUA_CANVAS_NOT_BOUND'],
    ['missing', 'HUA_CANVAS_NODE_NOT_FOUND'],
    ['text', 'HUA_GEN_UNSUPPORTED'],
    ['prompt', 'HUA_GEN_INVALID_CONFIG'],
    ['quality', 'HUA_GEN_INVALID_CONFIG'],
    ['source unavailable', 'HUA_GEN_CONNECTION_MISSING'],
  ])('rejects %s before pricing or requesting approval', async (scenario, code) => {
    const { ctx, nodes, canvasForSession, invoke, approve, create, resolveSource } = await setup()
    const estimate = vi.spyOn(ctx.generation, 'estimate')
    const node = nodes[0]!
    if (scenario === 'unbound') canvasForSession.mockReturnValue(undefined)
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

  it('reuses the task for a repeated Agent call without another billable run', async () => {
    const { ctx, invoke, create } = await setup()
    const run = vi.spyOn(ctx.flows, 'run')
    expect(await invoke()).toMatchObject({ value: { taskId } })
    expect(await invoke()).toMatchObject({ value: { taskId } })
    expect(run).toHaveBeenCalledOnce()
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
    const { ctx, agent, invoke, create, attachJob, approve, retry } = await setup(status)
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

describe('Agent video generation tasks', () => {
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
    const result = await invokeTool('task_status', { taskId })
    expect(result).toMatchObject({
      isError: false,
      value: { taskId, status: 'succeeded', mediaIds: [mediaId], model: openAIImageSpec.key },
    })
    expect(JSON.stringify(result)).not.toContain('private-provider-id')
    expect(JSON.stringify(result)).not.toContain('private-connection')
    expect(JSON.stringify(result)).not.toContain('provider.invalid')
  })

  it('cancels an owned task only through the explicit cancel tool and returns its new state', async () => {
    const { invoke, invokeTool, cancel } = await setup()
    await invoke()
    const result = await invokeTool('task_cancel', { taskId })
    expect(cancel).toHaveBeenCalledExactlyOnceWith(taskId)
    expect(result).toMatchObject({ isError: false, value: { taskId, status: 'cancelled' } })
  })
})
