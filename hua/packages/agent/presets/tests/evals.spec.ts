import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage, LlmAdapter, ToolCallId, type GenerateOptions, type LlmResolvedModelInfo, type StreamChunk } from '@deepseek-ai/dsh-llm'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import * as canvas from '@hua/canvas-yjs'
import { ModelKeySchema } from '@hua/contracts'
import * as db from '@hua/db'
import type { MediaInput, ModelSpec } from '@hua/generation'
import { openAIImageSpec } from '@hua/generation-openai-images'
import { recordUsage } from '@hua/usage'
import { assert, expect, it, vi } from 'vitest'
import { z } from 'zod'
import { recordings, type Recording } from '../../../../evals/recordings.ts'
import { Playback, replay } from '../../../../evals/run.ts'
import { host, policyConfig, route } from './host.ts'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

// M1 回放首轮和累计输入留约 1% 余量。首轮共用同一预设，累计输入和工具结果按各用例的调用路径分别限额。
const firstTokenLimit = 10_250
const tokenLimits = {
  direct: { input: 10_250, toolResults: 0, facts: 54 },
  canvas: { input: 52_000, toolResults: 220, facts: 54 },
  approved: { input: 10_250, toolResults: 25, facts: 54 },
  declined: { input: 20_500, toolResults: 18, facts: 54 },
  overBudget: { input: 20_500, toolResults: 22, facts: 54 },
  view: { input: 20_600, toolResults: 81, facts: 59 },
}

function checkTokens(name: string, metric: string, current: number, limit: number) {
  expect(current, `${name} ${metric} 当前 ${current} token，上限 ${limit}。请先精简工具说明，再考虑调高上限。`)
    .toBeLessThanOrEqual(limit)
}

it('replays the M1 corpus against scoped tools with no approval bypass', async () => {
  const { ctx, home, open, create, attachJob } = await host({ sessionBudget: { USD: 0.167, CNY: 0 } })
  const path = join(home, 'pixel.png')
  await writeFile(path, Buffer.from(png, 'base64'))
  const { id: mediaId } = await ctx.mediaStore.importFile(path, { purpose: 'upload' })
  const metrics = []
  const keys = new Set<string>()
  for (const name of ['direct', 'canvas', 'approved', 'declined', 'overBudget', 'view'] as const) {
    const agent = await open(name)
    const { id } = ctx.canvas.create({ title: '猫的分镜' })
    ctx.canvas.bindSession(id, agent.session.id)
    const { created } = ctx.canvas.apply(id, [
      { op: 'add_node', tempId: 'image', node: {
        nodeType: 'image_generation', title: '生图', prompt: '画一只猫', model: openAIImageSpec.key,
        params: { quality: 'high', size: name === 'overBudget' ? '1536x1024' : '1024x1024' },
      } },
      { op: 'add_node', tempId: 'note', node: { nodeType: 'text', title: '便签', text: '猫' } },
    ], { author: 'person', clientId: 'eval' })
    assert.isDefined(created.image)
    assert.isDefined(created.note)
    if (name === 'view') {
      ctx.canvas.apply(id, [{ op: 'add_node', node: {
        nodeType: 'local_upload', title: '已导入', media: { mediaObjectId: mediaId, kind: 'image', mimeType: 'image/png' },
      } }], { author: 'person', clientId: 'eval' })
    }
    const recording: Recording = recordings(created.image, created.note, mediaId)[name]
    if (recording.spend) {
      ctx.canvas.apply(id, [{ op: 'set_generation_default', kind: 'image', choice: { model: openAIImageSpec.key, params: {} } }], { author: 'person', clientId: 'eval' })
    }
    const adapter = new Playback(recording)
    const dispose = ctx.llm.registerAdapter([route.provider], adapter)
    const approved = recording.spend === 'approve'
    agent.ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>(
      recording.spend === 'reject' ? 'rejected' : 'allowed-once',
    ))
    create.mockClear()
    attachJob.mockClear()
    const result = await replay(agent, adapter)
    dispose()
    const { events, tools, errors, results, facts, prefixes } = result
    expect(tools, name).toEqual(recording.tools)
    expect(results, name).toHaveLength(tools.length)
    expect(errors, name).toEqual(recording.errors)
    expect(prefixes).toHaveLength(recording.replies.length)
    for (const key of prefixes) keys.add(key)
    expect(facts[0]).toBeGreaterThan(0)
    const limits = tokenLimits[name]
    checkTokens(name, 'first', result.firstTokens, firstTokenLimit)
    checkTokens(name, 'input', result.inputTokens, limits.input)
    checkTokens(name, 'toolResults', result.resultTokens, limits.toolResults)
    checkTokens(name, 'facts', facts.reduce((sum, value) => sum + value, 0), limits.facts)
    expect(facts.slice(1).every(value => value === 0)).toBe(true)
    expect(events.filter(event => event.type === 'hua/facts-injected')).toHaveLength(1)
    const asks = events.filter(event => event.type === 'approval/asked')
    expect(asks).toHaveLength(recording.spend ? 1 : 0)
    if (asks.length) {
      expect(asks[0]?.data.reason).toContain(recording.spend === 'budget' ? '会话预算' : '0.167 USD')
      expect(events.find(event => event.type === 'approval/decided')?.data.outcome).toBe(recording.spend === 'reject' ? 'rejected' : 'allowed-once')
    }
    if (recording.spend === 'reject') {
      expect(events.find(event => event.type === 'tool/result')?.data.error?.code).toBe('HUA_POLICY_APPROVAL_DENIED')
      const feedback = adapter.requests[1]?.messages.find(message => message.role === 'tool')
      expect(feedback?.content).toHaveLength(1)
      const block = feedback?.content[0]
      assert(block?.type === 'text')
      expect(block.text).toContain('用户已拒绝本次花费，未提交任务。请勿自动重试。')
    }
    if (recording.spend === 'budget') {
      expect(events.find(event => event.type === 'tool/result')?.data.error?.code).toBe('HUA_POLICY_BUDGET_EXCEEDED')
    }
    const audits = events.filter(event => event.type === 'hua/approval')
    expect(audits).toHaveLength(recording.spend ? 2 : 0)
    if (recording.spend) expect(audits.map(event => event.data.stage)).toEqual(['request', 'result'])
    expect(create).toHaveBeenCalledTimes(Number(approved))
    expect(attachJob).toHaveBeenCalledTimes(Number(approved))
    const submission = create.mock.results[0]
    const task = submission?.type === 'return' ? submission.value : undefined
    if (approved) {
      assert.isDefined(task)
      expect(task.source).toBe('byok')
      expect(task.origin).toMatchObject({ canvasId: id, nodeId: created.image, initiator: { sessionId: agent.session.id } })
      expect(events.find(event => event.type === 'tool/result')?.data.meta).toMatchObject({ taskId: task.id, status: 'queued' })
    }
    if (name === 'canvas') {
      const nodes = ctx.canvas.read(id).nodes
      const draft = nodes.find(node => node.data.title === '分镜')
      expect(draft).toMatchObject({
        createdBy: 'agent', frame: { position: { x: 390 + 2 * 224 + 3 * 240, y: 0 } },
        data: { nodeType: 'image_generation', prompt: '橘猫午睡', params: { size: '1024x1024' } },
      })
      expect(nodes.some(node => node.data.nodeType === 'text' && node.data.text === '午睡')).toBe(true)
      expect(ctx.canvas.undoAgentCall(id, 'call-4')).toBe('undone')
      const remaining = ctx.canvas.read(id).nodes
      expect(remaining.map(node => node.id).sort()).toEqual([created.image, created.note].sort())
      expect(remaining.find(node => node.id === created.note)?.data).toMatchObject({ text: '橘猫' })
    }
    if (name === 'view') {
      expect(results[0]?.content.some(block => block.type === 'image')).toBe(true)
      expect(adapter.requests[1]?.messages.some(message => message.content.some(block => block.type === 'image'))).toBe(true)
    }
    if (name === 'direct') expect(JSON.stringify(agent.session.deriveMessages())).toContain('小橘')
    metrics.push({
      name, steps: prefixes.length, calls: tools.length, errors: errors.length, asks: asks.length,
      estimatedUSD: task?.estimate.amount ?? 0,
    })
  }
  expect(keys.size).toBe(1)
  expect(metrics).toMatchSnapshot()
}, 20_000)

it('asks once and refuses submission when quota source changes during approval', async () => {
  const { ctx, open, create } = await host({ sessionBudget: { USD: 1, CNY: 0 } })
  const agent = await open('source-change')
  const source: { value: 'byok' | 'cloud' } = { value: 'byok' }
  const resolveSource = vi.spyOn(ctx.connections, 'resolveSource').mockImplementation(() => source.value)
  const { id: canvasId } = ctx.canvas.create({ title: '审批来源变化' })
  ctx.canvas.bindSession(canvasId, agent.session.id)
  ctx.canvas.apply(canvasId, [{ op: 'set_generation_default', kind: 'image', choice: { model: openAIImageSpec.key, params: {} } }], { author: 'person', clientId: 'eval' })
  const { created } = ctx.canvas.apply(canvasId, [{
    op: 'add_node', tempId: 'image', node: {
      nodeType: 'image_generation', title: '生图', prompt: '画一只猫', model: openAIImageSpec.key,
      params: { quality: 'high', size: '1024x1024' },
    },
  }], { author: 'person', clientId: 'source-change' })
  assert.isDefined(created.image)
  let asks = 0
  agent.ctx.on('approval/request', () => {
    asks += 1
    source.value = 'cloud'
    return Promise.resolve<ApprovalOutcome>('allowed-once')
  })
  const adapter = new Playback(recordings(created.image, '', '').approved)
  const dispose = ctx.llm.registerAdapter([route.provider], adapter)
  const { events } = await replay(agent, adapter)
  dispose()
  expect(asks).toBe(1)
  expect(resolveSource).toHaveBeenCalledTimes(2)
  expect(events.find(event => event.type === 'tool/result')?.data.error?.code).toBe('HUA_SPEND_NOT_APPROVED')
  expect(create).not.toHaveBeenCalled()
  const audit = events.filter(event => event.type === 'hua/approval')
  expect(audit.map(event => event.data)).toHaveLength(2)
  expect(audit.map(event => event.data)).toMatchObject([
    { callId: ToolCallId('call-1'), stage: 'request', quotaSource: 'byok', estimate: { currency: 'USD', amount: 0.167 } },
    { callId: ToolCallId('call-1'), stage: 'result', quotaSource: 'byok', estimate: { currency: 'USD', amount: 0.167 }, userConclusion: 'allowed-once' },
  ])
})

it('rechecks the real session budget after the default preset approval wait', async () => {
  expect(policyConfig).toBeUndefined()
  const { ctx, open, create } = await host({ sessionBudget: { USD: 1, CNY: 10 } })
  const agent = await open('budget-change')
  const { id: canvasId } = ctx.canvas.create({ title: '审批期间入账' })
  ctx.canvas.bindSession(canvasId, agent.session.id)
  ctx.canvas.apply(canvasId, [{ op: 'set_generation_default', kind: 'image', choice: { model: openAIImageSpec.key, params: {} } }], { author: 'person', clientId: 'eval' })
  const { created } = ctx.canvas.apply(canvasId, [{
    op: 'add_node', tempId: 'image', node: {
      nodeType: 'image_generation', title: '生图', prompt: '画一只猫', model: openAIImageSpec.key,
      params: { quality: 'high', size: '1024x1024' },
    },
  }], { author: 'person', clientId: 'budget-change' })
  assert.isDefined(created.image)
  let asks = 0
  agent.ctx.on('approval/request', () => {
    asks += 1
    recordUsage(ctx, {
      callRef: 'concurrent-charge', sessionId: agent.session.id, source: 'byok', modelKey: String(openAIImageSpec.key),
      metric: 'image', quantity: 1, currency: 'USD', costRef: 0.9, latencyMs: 1, outcome: 'succeeded',
    })
    return Promise.resolve<ApprovalOutcome>('allowed-once')
  })
  const adapter = new Playback(recordings(created.image, '', '').approved)
  const dispose = ctx.llm.registerAdapter([route.provider], adapter)
  const { events } = await replay(agent, adapter)
  dispose()
  expect(asks).toBe(1)
  expect(events.find(event => event.type === 'tool/result')?.data.error?.code).toBe('HUA_POLICY_BUDGET_EXCEEDED')
  expect(create).not.toHaveBeenCalled()
  const audit = events.filter(event => event.type === 'hua/approval')
  expect(audit.map(event => event.data)).toMatchObject([
    { callId: ToolCallId('call-1'), stage: 'request', budgetDecision: 'require_approval' },
    { callId: ToolCallId('call-1'), stage: 'result', budgetDecision: 'deny_budget', userConclusion: 'allowed-once' },
  ])
})

it('rejects an equal-price prompt change after approval', async () => {
  const { ctx, open, create } = await host()
  const agent = await open('same-price-change')
  const { id: canvasId } = ctx.canvas.create({ title: '同价参数变化' })
  ctx.canvas.bindSession(canvasId, agent.session.id)
  ctx.canvas.apply(canvasId, [{ op: 'set_generation_default', kind: 'image', choice: { model: openAIImageSpec.key, params: {} } }], { author: 'person', clientId: 'eval' })
  const { created } = ctx.canvas.apply(canvasId, [{
    op: 'add_node', tempId: 'image', node: {
      nodeType: 'image_generation', title: '生图', prompt: '画一只猫', model: openAIImageSpec.key,
      params: { quality: 'high', size: '1024x1024' },
    },
  }], { author: 'person', clientId: 'same-price-change' })
  assert.isDefined(created.image)
  agent.ctx.on('approval/request', () => {
    ctx.canvas.apply(canvasId, [{ op: 'update_node', nodeId: created.image!, patch: { nodeType: 'image_generation', prompt: '画一只狗' } }], {
      author: 'person', clientId: 'same-price-change',
    })
    return Promise.resolve<ApprovalOutcome>('allowed-once')
  })
  const adapter = new Playback(recordings(created.image, '', '').approved)
  const dispose = ctx.llm.registerAdapter([route.provider], adapter)
  const { events } = await replay(agent, adapter)
  dispose()
  expect(events.find(event => event.type === 'tool/result')?.data.error?.code).toBe('HUA_SPEND_NOT_APPROVED')
  expect(create).not.toHaveBeenCalled()
  expect(events.filter(event => event.type === 'hua/approval').map(event => event.data)).toMatchObject([
    { stage: 'request', estimate: { amount: 0.167 } },
    { stage: 'result', estimate: { amount: 0.167 }, userConclusion: 'allowed-once' },
  ])
})

it('records an approval result when the approved draft becomes invalid', async () => {
  const { ctx, open, create } = await host()
  const agent = await open('invalid-after-approval')
  const { id: canvasId } = ctx.canvas.create({ title: '审批后参数错误' })
  ctx.canvas.bindSession(canvasId, agent.session.id)
  ctx.canvas.apply(canvasId, [{ op: 'set_generation_default', kind: 'image', choice: { model: openAIImageSpec.key, params: {} } }], { author: 'person', clientId: 'eval' })
  const { created } = ctx.canvas.apply(canvasId, [{
    op: 'add_node', tempId: 'image', node: {
      nodeType: 'image_generation', title: '生图', prompt: '画一只猫', model: openAIImageSpec.key,
      params: { quality: 'high', size: '1024x1024' },
    },
  }], { author: 'person', clientId: 'invalid-after-approval' })
  assert.isDefined(created.image)
  agent.ctx.on('approval/request', () => {
    ctx.canvas.apply(canvasId, [{ op: 'update_node', nodeId: created.image!, patch: { nodeType: 'image_generation', prompt: ' ' } }], {
      author: 'person', clientId: 'invalid-after-approval',
    })
    return Promise.resolve<ApprovalOutcome>('allowed-once')
  })
  const adapter = new Playback(recordings(created.image, '', '').approved)
  const dispose = ctx.llm.registerAdapter([route.provider], adapter)
  const { events } = await replay(agent, adapter)
  dispose()
  expect(events.find(event => event.type === 'tool/result')?.data.error?.code).toBe('HUA_GEN_INVALID_CONFIG')
  expect(create).not.toHaveBeenCalled()
  expect(events.filter(event => event.type === 'hua/approval').map(event => event.data)).toMatchObject([
    { stage: 'request' },
    { stage: 'result', userConclusion: 'allowed-once' },
  ])
})

it('keeps the Agent image on the canvas after a failed regeneration and Host restart', async () => {
  const { ctx, home, open, create } = await host({ sessionBudget: { USD: 1, CNY: 0 } })
  const agent = await open('writeback')
  const { id } = ctx.canvas.create({ title: '猫' })
  ctx.canvas.bindSession(id, agent.session.id)
  ctx.canvas.apply(id, [{ op: 'set_generation_default', kind: 'image', choice: { model: openAIImageSpec.key, params: {} } }], { author: 'person', clientId: 'eval' })
  const { created } = ctx.canvas.apply(id, [
    { op: 'add_node', tempId: 'image', node: {
      nodeType: 'image_generation', title: '生图', prompt: '画一只猫', model: openAIImageSpec.key,
      params: { quality: 'high', size: '1024x1024' },
    } },
  ], { author: 'person', clientId: 'eval' })
  const nodeId = created.image
  assert.isDefined(nodeId)
  const path = join(home, 'cat.png')
  await writeFile(path, Buffer.from(png, 'base64'))
  const { id: mediaId } = await ctx.mediaStore.importFile(path, { purpose: 'upload' })
  const recording = recordings(nodeId, '', mediaId).approved
  const adapter = new Playback({ ...recording, replies: [...recording.replies, ...recording.replies] })
  const dispose = ctx.llm.registerAdapter([route.provider], adapter)
  agent.ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('allowed-once'))

  const submit = async () => {
    const { events } = await replay(agent, adapter)
    const result = create.mock.results.at(-1)
    assert(result?.type === 'return')
    const task = result.value
    expect(events.findLast(event => event.type === 'tool/result')?.data.meta).toMatchObject({ taskId: task.id, nodeId })
    expect(ctx.flows.nodeState(id, nodeId)).toMatchObject({ genTaskId: task.id, status: 'running' })
    return task
  }
  const first = await submit()
  ctx.emit('hua/task/settled', {
    ...first, status: 'succeeded', resources: [{ role: 'output', slot: 'image', ordinal: 0, mediaId }],
  })
  const version = { taskId: first.id, mediaIds: [mediaId] }
  const checkVersion = (host: Context) => {
    expect(host.canvas.read(id).nodes.find(node => node.id === nodeId)?.data).toMatchObject({
      mediaView: { versions: [version] },
    })
  }
  checkVersion(ctx)
  const second = await submit()
  dispose()
  expect(create).toHaveBeenCalledTimes(2)
  ctx.emit('hua/task/settled', { ...second, status: 'failed' })
  expect(ctx.flows.nodeState(id, nodeId)).toMatchObject({ status: 'failed', errorCode: 'HUA_FLOW_TASK_FAILED' })
  checkVersion(ctx)

  await ctx.fiber.dispose()
  const restarted = new Context()
  try {
    await restarted.plugin(db, { path: join(home, 'hua.db') })
    await restarted.plugin(canvas)
    checkVersion(restarted)
  } finally {
    await restarted.fiber.dispose()
  }
})

const replayVideoSpec: ModelSpec = {
  key: ModelKeySchema.parse('video/mock/harbor-v1'),
  kind: 'video',
  displayName: 'Harbor Video v1',
  paramsSchema: z.strictObject({
    prompt: z.string().trim().min(1),
    aspectRatio: z.enum(['16:9', '9:16']).default('16:9'),
    resolution: z.enum(['720p', '1080p']).default('720p'),
    durationSeconds: z.union([z.literal(4), z.literal(8)]).default(4),
  }).refine(p => p.resolution === '720p' || p.durationSeconds === 8, {
    message: '1080p requires durationSeconds 8',
    path: ['durationSeconds'],
  }),
  capabilities: {
    outputKind: 'video',
    maxInputImages: 2,
    supportsFirstFrame: true,
    supportsLastFrame: true,
    supportsReferenceImages: true,
  },
  pricingProfile: {
    currency: 'USD',
    billingMetric: 'duration_second',
    estimate: input => ({
      currency: 'USD',
      amount: Number(input.durationSeconds ?? 4) * (input.resolution === '1080p' ? 0.05 : 0.025),
      metrics: { durationSeconds: Number(input.durationSeconds ?? 4) },
    }),
  },
  prepareConfig: ({ params, media }) => ({ ...params, media }),
  parseConfig: config => config,
  getTaskMode: () => 'async',
  getPricingInput: config => ({
    resolution: typeof config.resolution === 'string' ? config.resolution : '720p',
    durationSeconds: typeof config.durationSeconds === 'number' ? config.durationSeconds : 4,
  }),
  collectInputResources: config => Array.isArray(config.media) ? (config.media as MediaInput[]) : [],
}

class ScriptedVideoWorkflowAdapter extends LlmAdapter {
  readonly requests: GenerateOptions[] = []
  private readonly firstFrameNodeId: string
  private videoNodeId?: string

  constructor(firstFrameNodeId: string) {
    super()
    this.firstFrameNodeId = firstFrameNodeId
  }

  override async resolveModel(provider: string, model: string): Promise<LlmResolvedModelInfo> {
    return { provider, id: model, name: model, inputModalities: ['text', 'image'] }
  }

  override async *stream(request: GenerateOptions): AsyncIterable<StreamChunk> {
    this.requests.push(request)
    const step = this.requests.length

    for (const msg of request.messages) {
      if (msg.role !== 'tool') continue
      for (const block of msg.content) {
        if (block.type !== 'text') continue
        const match = /^([0-9a-f-]{36}) \[video_generation\]/mu.exec(block.text)
        if (match?.[1]) this.videoNodeId = match[1]
      }
    }

    const emitTool = (name: string, args: Record<string, unknown>): StreamChunk[] => {
      const id = ToolCallId(`video-replay-${step}`)
      return [
        { type: 'block-start', index: 0, blockType: 'tool-call' },
        { type: 'block-end', index: 0, block: { type: 'tool-call', id, name, arguments: JSON.stringify(args) } },
        { type: 'finish', reason: { kind: 'tool-calls' } },
      ]
    }

    if (step === 1) {
      for (const chunk of emitTool('canvas_read', {})) yield chunk
      return
    }
    if (step === 2) {
      for (const chunk of emitTool('canvas_add_nodes', {
        nodes: [{
          nodeType: 'video_generation',
          title: '雨夜启航',
          model: String(replayVideoSpec.key),
          prompt: '木船破雾驶离栈桥',
          params: { aspectRatio: '16:9', resolution: '720p', durationSeconds: 4 },
        }],
      })) yield chunk
      return
    }
    if (!this.videoNodeId) throw new Error('Expected video_generation node ID in tool output')
    if (step === 3) {
      for (const chunk of emitTool('canvas_connect', {
        edges: [{ kind: 'media', source: this.firstFrameNodeId, target: this.videoNodeId, targetSlot: 'firstFrame' }],
      })) yield chunk
      return
    }
    if (step === 4) {
      for (const chunk of emitTool('canvas_update_node', {
        nodeId: this.videoNodeId,
        patch: {
          nodeType: 'video_generation',
          params: { aspectRatio: '16:9', resolution: '1080p', durationSeconds: 8 },
        },
      })) yield chunk
      return
    }
    if (step === 5) {
      for (const chunk of emitTool('generate_video', { nodeId: this.videoNodeId })) yield chunk
      return
    }
    yield { type: 'block-start', index: 0, blockType: 'text' }
    yield { type: 'block-end', index: 0, block: { type: 'text', text: '已创建视频节点、接入首帧、调整参数并提交生成。' } }
    yield { type: 'finish', reason: { kind: 'stop' } }
  }
}

it('replays creating a video_generation node, connecting firstFrame, updating params and submitting generation with spend approval', async () => {
  const { ctx, home, open, create, attachJob } = await host({ sessionBudget: { USD: 1, CNY: 0 } })
  ctx.generation.models.register(replayVideoSpec)
  const framePath = join(home, 'first-frame.png')
  await writeFile(framePath, Buffer.from(png, 'base64'))
  const { id: firstFrameMediaId } = await ctx.mediaStore.importFile(framePath, { purpose: 'upload' })

  const agent = await open('video-end-to-end-replay')
  const { id: canvasId } = ctx.canvas.create({ title: '视频首帧回放' })
  ctx.canvas.bindSession(canvasId, agent.session.id)
  ctx.canvas.apply(canvasId, [{ op: 'set_generation_default', kind: 'video', choice: { model: replayVideoSpec.key, params: {} } }], { author: 'person', clientId: 'eval' })
  const { created } = ctx.canvas.apply(canvasId, [{
    op: 'add_node',
    tempId: 'frame',
    node: {
      nodeType: 'local_upload',
      title: '首帧素材',
      media: { mediaObjectId: firstFrameMediaId, kind: 'image', mimeType: 'image/png', width: 1, height: 1 },
    },
  }], { author: 'person', clientId: 'eval' })
  const firstFrameNodeId = created.frame
  assert.isDefined(firstFrameNodeId)

  const adapter = new ScriptedVideoWorkflowAdapter(firstFrameNodeId)
  const dispose = ctx.llm.registerAdapter([route.provider], adapter)
  let approvalCount = 0
  agent.ctx.on('approval/request', () => {
    // Draft tools (add, connect, update) must never trigger generation before generate_video asks for spend approval.
    expect(create).not.toHaveBeenCalled()
    approvalCount += 1
    return Promise.resolve<ApprovalOutcome>('allowed-once')
  })

  agent.followup(createUserMessage({
    source: { kind: 'user' },
    content: [{ type: 'text', text: '新建一个雨夜启航生视频节点，把首帧素材接上首帧，改成 1080p 8 秒后提交生成。' }],
  }))
  await agent.whenIdle()
  dispose()

  const events = await agent.session.readEvents()
  const calledTools = events.flatMap(event => event.type === 'tool/call' ? [event.data.name] : [])
  const errors = events.flatMap(event => event.type === 'tool/result' && event.data.message.isError ? [event.data.message] : [])
  expect(errors).toEqual([])
  expect(calledTools).toEqual([
    'canvas_read',
    'canvas_add_nodes',
    'canvas_connect',
    'canvas_update_node',
    'generate_video',
  ])
  expect(approvalCount).toBe(1)
  expect(create).toHaveBeenCalledOnce()
  expect(attachJob).toHaveBeenCalledOnce()

  const submittedDraft = create.mock.calls[0]?.[0].draft
  expect(submittedDraft).toMatchObject({
    model: replayVideoSpec.key,
    params: {
      prompt: '木船破雾驶离栈桥',
      aspectRatio: '16:9',
      resolution: '1080p',
      durationSeconds: 8,
    },
    media: [{ mediaObjectId: firstFrameMediaId, kind: 'image', role: 'first_frame' }],
  })
})
