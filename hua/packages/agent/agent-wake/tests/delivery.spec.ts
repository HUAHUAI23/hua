import { Context } from '@deepseek-ai/cordis'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { TaskOriginSchema } from '@hua/contracts'
import { newMediaObjectId, newProjectId } from '@hua/ids'
import { createPersistentLocalTasks, type GenTask } from '@hua/gen-tasks'
import { createTestEnvironment } from '@hua/test-support'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Receipts } from '../../../generation/gen-tasks/src/receipts.ts'
import { model, origin } from '../../../generation/gen-tasks/tests/fixture.ts'
import * as wake from '../src/index.ts'
import { migrate, session, settle } from './fixture.ts'

async function fixture(status: 'running' | 'idle', config: { liveOnly?: boolean; live?: () => boolean } = {}) {
  const env = await createTestEnvironment()
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await env.cleanup()
  })
  migrate(env.database)
  const agent = {
    ctx, status, session: { readEvents: vi.fn(async () => []) },
    followup: vi.fn<(message: UserMessage) => void>(),
    inject: vi.fn<(message: UserMessage) => void>(),
  }
  const flush = vi.fn(async () => true)
  const resolveAgent = vi.fn(async () => ({ agent }))
  ctx.provide('jobs', { events: { subscribe: vi.fn() } })
  ctx.provide('agents', { list: () => [], get: () => config.live?.() === false ? undefined : agent, withoutInitiator: (run: () => Promise<void>) => run() })
  ctx.provide('sessions', { flush })
  ctx.provide('sessionController', { resolveAgent })
  const mediaId = newMediaObjectId()
  const tasks = new Map<string, GenTask>()
  ctx.provide('genTasks', {
    get: (id: string) => tasks.get(id),
    deliveryReceipts: (leaseMs: number) => new Receipts(env.database, leaseMs),
  })
  const local = createPersistentLocalTasks({ database: env.database, events: ctx, startJob: () => { throw new Error('unexpected Job') } })
  ctx.provide('localTasks', local)
  ctx.effect(() => () => { local.dispose() }, 'test.local-tasks')
  await ctx.plugin(wake, wake.Config({ liveOnly: config.liveOnly ?? false }))
  function publish(status: 'unknown' | 'succeeded', serviceName?: string) {
    const notice = settle(env.database, status)
    const task: GenTask = {
      id: notice.taskId, statusVersion: notice.statusVersion, status, ...(serviceName && { serviceName }),
      origin: TaskOriginSchema.parse({ ...origin, initiator: { author: 'agent', sessionId: session, callId: 'call' } }),
      resources: status === 'succeeded' ? [{ role: 'output', mediaId, slot: 'default', ordinal: 0 }] : [],
      source: 'byok', attempt: 1, deadlineAt: 10, createdAt: 1, updatedAt: 2,
      estimate: { currency: 'USD', amount: 1, metrics: {} },
      model, draft: { model }, config: {}, idempotencyKey: notice.taskId,
    }
    tasks.set(notice.taskId, task)
    ctx.emit('hua/task/settled', task)
    return notice
  }
  const states = () => env.database.read(db => db.all('SELECT state FROM gen_task_deliveries').map(row => row.state))
  return { agent, flush, resolveAgent, publish, states, mediaId, local, ctx, database: env.database }
}

it.each(['succeeded', 'unknown'] as const)('labels only confirmed single successes (%s)', async (status) => {
  const { agent, publish, states } = await fixture('idle')
  publish(status)
  await vi.waitFor(() => { expect(states()).toEqual(['delivered']) })
  const { source } = agent.followup.mock.calls[0]![0]
  if (source.kind !== 'hua-task-notice') throw new Error('Missing task notice source')
  expect(source.completed).toBe(status === 'succeeded' ? 'image' : undefined)
})

it.each(['idle', 'running'] as const)('combines same-session receipts for a %s agent', async status => {
  const { agent, resolveAgent, publish, states, mediaId } = await fixture(status)
  const notices = [publish('unknown'), publish('succeeded')]
  await vi.waitFor(() => { expect(states()).toEqual(['delivered', 'delivered']) })
  expect(resolveAgent).toHaveBeenCalledExactlyOnceWith(session)
  const send = status === 'idle' ? agent.followup : agent.inject
  expect(send).toHaveBeenCalledOnce()
  expect(status === 'idle' ? agent.inject : agent.followup).not.toHaveBeenCalled()
  const message = send.mock.calls[0]![0]
  if (message.source.kind !== 'hua-task-notice') throw new Error('Missing task notice source')
  expect(message.source.notices).toHaveLength(2)
  expect(message.source.notices).toEqual(expect.arrayContaining(notices))
  const body = JSON.stringify(message.content)
  expect(body).toContain('未决')
  expect(body).toContain(mediaId)
  for (const { taskId } of notices) expect(body).not.toContain(taskId)
  expect(body).not.toContain('statusVersion')
})

it.each(['unknown', 'succeeded'] as const)('reports the actual service for a %s background task', async status => {
  const { agent, publish, states } = await fixture('idle')
  const notice = publish(status, 'Backup')
  await vi.waitFor(() => { expect(states()).toEqual(['delivered']) })
  const message = agent.followup.mock.calls[0]![0]
  expect(message.source).toMatchObject({ notices: [{ ...notice, result: { serviceName: 'Backup' } }] })
  expect(JSON.stringify(message.content)).toContain('服务：Backup')
})

it('delivers tool results with their own receipt and keeps unclaimed notices generic', async () => {
  const { agent, publish, states } = await fixture('idle')
  const result = { ref: 'char_lin', imageRef: 'img_abc', status: 'succeeded' }
  agent.ctx.on('hua/task/describe-result', task => task.status === 'succeeded'
    ? { summary: '林花已关联 img_abc', result } : undefined)
  const success = publish('succeeded', 'River')
  const unknown = publish('unknown')
  await vi.waitFor(() => { expect(states()).toEqual(['delivered', 'delivered']) })
  const message = agent.followup.mock.calls[0]![0]
  if (message.source.kind !== 'hua-task-notice') throw new Error('Missing task notice source')
  expect(message.source.notices).toEqual(expect.arrayContaining([{ ...success, result: { ...result, serviceName: 'River' } }, unknown]))
  expect(JSON.stringify(message.content)).toContain('林花已关联 img_abc')
  expect(JSON.stringify(message.content)).toContain('未决')
})

it.each(['false', 'throw'])('keeps an unconfirmed flush (%s) unknown', async outcome => {
  const { agent, flush, publish, states } = await fixture('idle')
  if (outcome === 'throw') flush.mockRejectedValueOnce(new Error('flush failed'))
  else flush.mockResolvedValueOnce(false)
  publish('unknown')
  await vi.waitFor(() => { expect(states()).toEqual(['unknown']) })
  expect(agent.followup).toHaveBeenCalledOnce()
})

it('liveOnly 只投递给已打开的会话，其余收据留给下一个 Host', async () => {
  let live = false
  const { resolveAgent, publish, states } = await fixture('idle', { liveOnly: true, live: () => live })
  publish('succeeded')
  // 通知在微任务和定时扫描中处理，等一个宏任务确认没有投递。
  await new Promise(resolve => { setTimeout(resolve, 50) })
  expect(resolveAgent).not.toHaveBeenCalled()
  expect(states()).toEqual(['pending'])
  live = true
  publish('unknown')
  await vi.waitFor(() => { expect(states()).toEqual(['delivered', 'delivered']) })
  expect(resolveAgent).toHaveBeenCalledExactlyOnceWith(session)
})

it('同一会话合并生成与合成终态，过滤成片的内部信息', async () => {
  const { ctx, local, database, agent, publish, states } = await fixture('running')
  const projectId = newProjectId()
  const initiator = TaskOriginSchema.parse({ ...origin, initiator: { author: 'agent', sessionId: session, callId: 'compose' } }).initiator
  ctx.effect(() => local.registerExecutor('compose', {
    run: async () => ({ status: 'failed', error: { code: 'HUA_COMPOSE_TIMEOUT', stage: 'mux' } }),
  }))
  const { taskId } = local.enqueue({ kind: 'compose', projectId, initiator, inputDigest: 'private', idempotencyKey: 'private' }, () => {})
  const done = local.run(projectId, taskId)
  const generation = publish('succeeded')
  const { statusVersion } = await done
  await vi.waitFor(() => {
    expect(states()).toEqual(['delivered'])
    expect(database.read(db => db.get('SELECT state FROM local_task_deliveries')?.state)).toBe('delivered')
  })
  expect(agent.inject).toHaveBeenCalledOnce()
  const message = agent.inject.mock.calls[0]![0]
  expect(message.source).toEqual({
    kind: 'hua-task-notice', notices: [generation, { kind: 'compose', projectId, taskId, statusVersion }],
  })
  const text = JSON.stringify(message.content)
  expect(text).toContain('HUA_COMPOSE_TIMEOUT')
  expect(text).toContain('mux')
  expect(text).not.toContain('private')
  expect(text).not.toContain(taskId)
})
