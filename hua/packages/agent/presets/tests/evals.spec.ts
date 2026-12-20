import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import * as canvas from '@hua/canvas-yjs'
import * as db from '@hua/db'
import { openAIImageSpec } from '@hua/generation-openai-images'
import { recordUsage } from '@hua/usage'
import { assert, expect, it, vi } from 'vitest'
import { recordings, type Recording } from '../../../../evals/recordings.ts'
import { Playback, replay } from '../../../../evals/run.ts'
import { host, policyConfig, route } from './host.ts'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

it('replays the M1 corpus against scoped tools with no approval bypass', async () => {
  const { ctx, home, open, create, attachJob } = await host({ sessionBudget: { USD: 0.167, CNY: 0 } })
  const path = join(home, 'pixel.png')
  await writeFile(path, Buffer.from(png, 'base64'))
  const { id: mediaId } = await ctx.mediaStore.importFile(path, { purpose: 'upload' })
  const baseline = new Playback({ prompt: '给橘猫起个名字。', replies: ['叫它小橘吧。'], tools: [], errors: [] })
  const stop = ctx.llm.registerAdapter([route.provider], baseline)
  const before = await replay(await open('baseline', 'standard'), baseline)
  stop()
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
    const recording: Recording = recordings(created.image, created.note, mediaId)[name]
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
    expect(facts[0]).toBeLessThanOrEqual(300)
    expect(facts.slice(1).every(value => value === 0)).toBe(true)
    expect(events.filter(event => event.type === 'hua/facts-injected')).toHaveLength(1)
    const asks = events.filter(event => event.type === 'approval/asked')
    expect(asks).toHaveLength(approved || recording.spend === 'reject' ? 1 : 0)
    if (asks.length) {
      expect(asks[0]?.data.reason).toContain('0.167 USD')
      expect(events.find(event => event.type === 'approval/decided')?.data.outcome).toBe(approved ? 'allowed-once' : 'rejected')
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
      first: result.firstTokens, input: result.inputTokens, toolResults: result.resultTokens, facts,
      estimatedUSD: task?.estimate.amount ?? 0,
    })
  }
  expect(keys.size).toBe(1)
  expect(keys.has(before.prefixes[0]!)).toBe(false)
  expect({
    standard: { key: before.prefixes[0], first: before.firstTokens },
    general: { key: [...keys][0], metrics },
  }).toMatchSnapshot()
}, 20_000)

it('asks once and refuses submission when quota source changes during approval', async () => {
  const { ctx, open, create } = await host({ sessionBudget: { USD: 1, CNY: 0 } })
  const agent = await open('source-change')
  const source: { value: 'byok' | 'cloud' } = { value: 'byok' }
  const resolveSource = vi.spyOn(ctx.connections, 'resolveSource').mockImplementation(() => source.value)
  const { id: canvasId } = ctx.canvas.create({ title: '审批来源变化' })
  ctx.canvas.bindSession(canvasId, agent.session.id)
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
  expect(policyConfig).toMatchObject({ sessionBudget: { USD: 1, CNY: 10 } })
  const { ctx, open, create } = await host()
  const agent = await open('budget-change')
  const { id: canvasId } = ctx.canvas.create({ title: '审批期间入账' })
  ctx.canvas.bindSession(canvasId, agent.session.id)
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
