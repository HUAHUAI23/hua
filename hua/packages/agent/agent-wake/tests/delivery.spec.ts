import { Context } from '@deepseek-ai/cordis'
import type { UserMessage } from '@deepseek-ai/dsh-llm'
import { TaskOriginSchema } from '@hua/contracts'
import { newMediaObjectId } from '@hua/ids'
import type { GenTask } from '@hua/gen-tasks'
import { createTestEnvironment } from '@hua/test-support'
import { expect, it, onTestFinished, vi } from 'vitest'
import { Receipts } from '../../../generation/gen-tasks/src/receipts.ts'
import { model, origin } from '../../../generation/gen-tasks/tests/fixture.ts'
import * as wake from '../src/index.ts'
import { migrate, session, settle } from './fixture.ts'

async function fixture(status: 'running' | 'idle') {
  const env = await createTestEnvironment()
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    await env.cleanup()
  })
  migrate(env.database)
  const agent = {
    status, session: { readEvents: vi.fn(async () => []) },
    followup: vi.fn<(message: UserMessage) => void>(),
    inject: vi.fn<(message: UserMessage) => void>(),
  }
  const flush = vi.fn(async () => true)
  const resolveAgent = vi.fn(async () => ({ agent }))
  ctx.provide('jobs', { events: { subscribe: vi.fn() } })
  ctx.provide('agents', { list: () => [], get: () => agent, withoutInitiator: (run: () => Promise<void>) => run() })
  ctx.provide('sessions', { flush })
  ctx.provide('sessionController', { resolveAgent })
  const mediaId = newMediaObjectId()
  const tasks = new Map<string, GenTask>()
  ctx.provide('genTasks', {
    get: (id: string) => tasks.get(id),
    deliveryReceipts: (leaseMs: number) => new Receipts(env.database, leaseMs),
  })
  await ctx.plugin(wake)
  function publish(status: 'unknown' | 'succeeded') {
    const notice = settle(env.database, status)
    const task: GenTask = {
      id: notice.taskId, statusVersion: notice.statusVersion, status,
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
  return { agent, flush, resolveAgent, publish, states, mediaId }
}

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

it.each(['false', 'throw'])('keeps an unconfirmed flush (%s) unknown', async outcome => {
  const { agent, flush, publish, states } = await fixture('idle')
  if (outcome === 'throw') flush.mockRejectedValueOnce(new Error('flush failed'))
  else flush.mockResolvedValueOnce(false)
  publish('unknown')
  await vi.waitFor(() => { expect(states()).toEqual(['unknown']) })
  expect(agent.followup).toHaveBeenCalledOnce()
})
