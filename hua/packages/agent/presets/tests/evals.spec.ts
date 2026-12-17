import { writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { openAIImageSpec } from '@hua/generation-openai-images'
import { assert, expect, it } from 'vitest'
import { recordings, type Recording } from '../../../../evals/recordings.ts'
import { Playback, replay } from '../../../../evals/run.ts'
import { host, route } from './host.ts'

const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII='

it('replays the M1 corpus against scoped tools with no approval bypass', async () => {
  const { ctx, home, open, create, attachJob } = await host()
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
        params: { quality: 'high', size: '1536x1024' },
      } },
      { op: 'add_node', tempId: 'note', node: { nodeType: 'text', title: '便签', text: '猫' } },
    ], { author: 'person', clientId: 'eval' })
    assert.isDefined(created.image)
    assert.isDefined(created.note)
    const recording: Recording = recordings(created.image, created.note, mediaId)[name]
    const adapter = new Playback(recording)
    const dispose = ctx.llm.registerAdapter([route.provider], adapter)
    const approved = recording.spend === 'approve'
    agent.ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>(approved ? 'allowed-once' : 'rejected'))
    if (recording.spend === 'budget') {
      agent.ctx.on('tools/pre-execute', async (_exec, next) => {
        await next()
        return { kind: 'deny' as const, reason: 'Budget exceeded', info: { name: 'PolicyError', code: 'HUA_POLICY_BUDGET_EXCEEDED' } }
      })
    }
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
      expect(asks[0]?.data.reason).toContain('USD 0.25')
      expect(events.find(event => event.type === 'approval/decided')?.data.outcome).toBe(approved ? 'allowed-once' : 'rejected')
    }
    if (recording.spend === 'budget') {
      expect(events.find(event => event.type === 'tool/result')?.data.error?.code).toBe('HUA_POLICY_BUDGET_EXCEEDED')
    }
    expect(create).toHaveBeenCalledTimes(Number(approved))
    expect(attachJob).toHaveBeenCalledTimes(Number(approved))
    const submission = create.mock.results[0]
    const task = submission?.type === 'return' ? submission.value : undefined
    if (approved) {
      assert.isDefined(task)
      expect(task.origin).toMatchObject({ canvasId: id, nodeId: created.image, initiator: { sessionId: agent.session.id } })
      expect(events.find(event => event.type === 'tool/result')?.data.meta).toMatchObject({ taskId: task.id, status: 'queued' })
    }
    if (name === 'canvas') {
      expect(ctx.canvas.read(id).nodes.map(node => node.data)).toEqual(expect.arrayContaining([
        expect.objectContaining({ text: '橘猫' }), expect.objectContaining({ text: '午睡' }),
      ]))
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
