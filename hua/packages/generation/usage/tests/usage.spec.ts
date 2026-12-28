import { Context } from '@deepseek-ai/cordis'
import { createUnpublishedSession, MemorySessionDataService } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createAssistantMessage, type TokenUsage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { openTestDatabase } from '@hua/db'
import type { GenerationCallFinishedEvent } from '@hua/gen-tasks'
import { newConnectionId, newGenTaskId } from '@hua/ids'
import { expect, it, onTestFinished } from 'vitest'
import * as plugin from '../src/index.ts'
import { USAGE_MIGRATIONS } from '../src/schema.ts'

it('records unpriced generation once without a zero charge or synthetic currency', async () => {
  const fixture = openTestDatabase()
  onTestFinished(() => { fixture.cleanup() })
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', fixture.database)
  await ctx.plugin(plugin)
  const taskId = newGenTaskId()
  const event: GenerationCallFinishedEvent = {
    taskId, callRef: `generation:${taskId}:1:charge`, operation: 'poll', connectionId: newConnectionId(),
    source: 'byok', modelKey: 'video/river/motion', currency: 'UNPRICED', costRef: 0,
    metric: 'duration_second', quantity: 4, latencyMs: 1, outcome: 'succeeded', createdAt: 200,
  }
  plugin.recordUsage(ctx, event)
  plugin.recordUsage(ctx, event)
  expect(fixture.database.read(db => db.all('SELECT quantity,cost_ref,currency FROM usage_records')))
    .toEqual([{ quantity: 4, cost_ref: null, currency: null }])
})

it('persists provider calls idempotently and summarizes a session over a time range', async () => {
  const fixture = openTestDatabase()
  onTestFinished(() => { fixture.cleanup() })
  fixture.database.registerMigrations('usage', [USAGE_MIGRATIONS[0]!])()
  fixture.database.transaction(db => db.run(`INSERT INTO usage_records
    (id,call_ref,source,model_key,metric,quantity,latency_ms,outcome,created_at)
    VALUES ('legacy','legacy-call','byok','provider/legacy','token',4,10,'succeeded',90)`))
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', fixture.database)
  await ctx.plugin(plugin)
  const event: GenerationCallFinishedEvent = {
    callRef: 'gen:session-a:1', operation: 'start', sessionId: SessionId('session-a'),
    taskId: newGenTaskId(), connectionId: newConnectionId(),
    source: 'byok', modelKey: 'provider/model', currency: 'USD', metric: 'token',
    quantity: 25, latencyMs: 140, outcome: 'succeeded', createdAt: 100,
  }
  ctx.emit('hua/generation/call-finished', event)
  ctx.emit('hua/generation/call-finished', event)
  plugin.recordUsage(ctx, { ...event, callRef: 'gen:session-a:2', metric: 'call', quantity: 1 })
  plugin.recordUsage(ctx, { ...event, callRef: 'gen:session-a:3', currency: 'CNY', quantity: 2 })
  expect(ctx.huaUsage.summary({ sessionId: SessionId('session-a'), from: 100, to: 101 })).toEqual({
    groups: [
      { currency: 'CNY', metric: 'token', calls: 1, quantity: 2, costRef: 0, byModel: [{ modelKey: 'provider/model', calls: 1, quantity: 2, costRef: 0 }] },
      { currency: 'USD', metric: 'call', calls: 1, quantity: 1, costRef: 0, byModel: [{ modelKey: 'provider/model', calls: 1, quantity: 1, costRef: 0 }] },
      { currency: 'USD', metric: 'token', calls: 1, quantity: 25, costRef: 0, byModel: [{ modelKey: 'provider/model', calls: 1, quantity: 25, costRef: 0 }] },
    ],
  })
  expect(fixture.database.read(db => db.get('SELECT source, model_key, currency, operation, latency_ms, outcome FROM usage_records WHERE call_ref = ?', [event.callRef])))
    .toEqual({ source: 'byok', model_key: 'provider/model', currency: 'USD', operation: 'start', latency_ms: 140, outcome: 'succeeded' })
  expect(ctx.huaUsage.summary({ from: 90, to: 91 }).groups).toEqual([
    { metric: 'token', calls: 1, quantity: 4, costRef: 0, byModel: [{ modelKey: 'provider/legacy', calls: 1, quantity: 4, costRef: 0 }] },
  ])
})

it('按会话和生成任务合计参考费用，保留部分入账与零元回执的区别', async () => {
  const fixture = openTestDatabase()
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose(); fixture.cleanup() })
  ctx.provide('huaDb', fixture.database)
  await ctx.plugin(plugin)
  const sessionId = SessionId('owner')
  const first = newGenTaskId()
  const second = newGenTaskId()
  const charge = {
    operation: 'poll', source: 'cloud', modelKey: 'video', metric: 'call', quantity: 1,
    currency: 'CNY', costRef: 3, sessionId, latencyMs: 10, outcome: 'succeeded',
  } as const
  plugin.recordUsage(ctx, { ...charge, callRef: 'first', taskId: first })
  expect(ctx.huaUsage.generationCharges(SessionId('other'), [first])).toEqual({ unknownSpend: true })
  expect(ctx.huaUsage.generationCharges(sessionId, [first, second])).toEqual({ amount: 3, currency: 'CNY', unknownSpend: true })
  plugin.recordUsage(ctx, { ...charge, callRef: 'second', taskId: second, costRef: 0 })
  expect(ctx.huaUsage.generationCharges(sessionId, [second])).toEqual({ amount: 0, currency: 'CNY', unknownSpend: false })
  expect(ctx.huaUsage.generationCharges(sessionId, [first, second, first])).toEqual({ amount: 3, currency: 'CNY', unknownSpend: false })
  plugin.recordUsage(ctx, { ...charge, callRef: 'retry', taskId: second, currency: 'USD' })
  expect(ctx.huaUsage.generationCharges(sessionId, [first, second])).toEqual({ unknownSpend: true })
})

it('counts cached tokens once per settled LLM attempt and includes failed attempts before a retry', async () => {
  const fixture = openTestDatabase()
  const ctx = new Context()
  onTestFinished(() => { fixture.cleanup() })
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', fixture.database)
  await ctx.plugin(MemorySessionDataService)
  await ctx.plugin(plugin)
  const session = await createUnpublishedSession(ctx, { id: SessionId('session-llm') })
  const route = { provider: 'cloud/example', model: 'reasoner' }
  session.append('turn/start', { turn: 1 })
  session.append('step/start', { turn: 1, step: 1 })
  session.append('request/context', route)
  const usage: TokenUsage = { inputTokens: 10, outputTokens: 5, cacheReadTokens: 30, cacheWriteTokens: 4, reasoningTokens: 2 }
  const failure = session.append('assistant/attempt', {
    turn: 1, step: 1, stream: [
      { type: 'chunk', time: 100, chunk: { type: 'usage', usage: { ...usage, cacheReadTokens: 1 } } },
      { type: 'chunk', time: 110, chunk: { type: 'usage', usage } },
      { type: 'chunk', time: 120, chunk: { type: 'finish', reason: { kind: 'error', failure: { code: 'OVERLOADED', message: 'Try again' } } } },
    ],
  })
  ctx.emit('session/event', session, failure)
  ctx.emit('session/event', session, failure)
  expect(ctx.huaUsage.summary({ sessionId: session.id }).groups).toMatchObject([{ metric: 'token', calls: 1, quantity: 49 }])

  const success = session.append('assistant/message', {
    turn: 1, step: 1, message: createAssistantMessage({ source: route, content: [] }), usage,
    stream: [{ type: 'chunk', time: 130, chunk: { type: 'usage', usage } }],
  }, { surfaceOp: 'append' })
  ctx.emit('session/event', session, success)
  ctx.emit('session/event', session, success)

  session.append('step/end', { turn: 1, step: 1 })
  session.append('step/start', { turn: 1, step: 2 })
  const exactUsage = session.append('assistant/message', {
    turn: 1, step: 2, message: createAssistantMessage({ source: route, content: [] }),
    stream: [{ type: 'chunk', time: 150, chunk: { type: 'usage', usage: { inputTokens: 1, outputTokens: 2, totalTokens: 9 } } }],
  }, { surfaceOp: 'append' })
  ctx.emit('session/event', session, exactUsage)
  expect(ctx.huaUsage.summary({ sessionId: session.id }).groups).toEqual([
    { metric: 'token', calls: 3, quantity: 107, costRef: 0, byModel: [{ modelKey: 'cloud/example/reasoner', calls: 3, quantity: 107, costRef: 0 }] },
  ])
  expect(fixture.database.read(db => db.all('SELECT source, outcome, quantity FROM usage_records ORDER BY outcome, quantity DESC'))).toEqual([
    { source: 'cloud', outcome: 'failed', quantity: 49 },
    { source: 'cloud', outcome: 'succeeded', quantity: 49 },
    { source: 'cloud', outcome: 'succeeded', quantity: 9 },
  ])
})

it('returns breakdown totals by source, model, outcome, and BYOK reference cost', async () => {
  const fixture = openTestDatabase()
  const ctx = new Context()
  onTestFinished(() => { fixture.cleanup() })
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', fixture.database)
  await ctx.plugin(plugin)

  plugin.recordUsage(ctx, {
    callRef: 'b:1', source: 'byok', modelKey: 'image/openai/gpt-image-1',
    currency: 'USD', metric: 'image', quantity: 2, costRef: 0.08,
    latencyMs: 320, outcome: 'succeeded', createdAt: 1000,
  })
  plugin.recordUsage(ctx, {
    callRef: 'b:2', source: 'byok', modelKey: 'image/openai/gpt-image-1',
    currency: 'USD', metric: 'image', quantity: 1, costRef: 0.04,
    latencyMs: 410, outcome: 'failed', createdAt: 1100,
  })
  plugin.recordUsage(ctx, {
    callRef: 'b:3', source: 'byok', modelKey: 'video/volcengine/seedance-1-pro',
    currency: 'CNY', metric: 'duration_second', quantity: 5, costRef: 1.5,
    latencyMs: 800, outcome: 'cancelled', createdAt: 1200,
  })
  plugin.recordUsage(ctx, {
    callRef: 'b:4', source: 'cloud', modelKey: 'image/openai/gpt-image-1',
    currency: 'USD', metric: 'image', quantity: 1, costRef: 0.05,
    latencyMs: 250, outcome: 'succeeded', createdAt: 1300,
  })

  expect(ctx.huaUsage.breakdown({ from: 1000, to: 1400 })).toEqual({
    totals: { calls: 4, succeeded: 2, failed: 1, cancelled: 1, unknown: 0 },
    bySource: [
      { source: 'byok', calls: 3, succeeded: 1, failed: 1, cancelled: 1, unknown: 0 },
      { source: 'cloud', calls: 1, succeeded: 1, failed: 0, cancelled: 0, unknown: 0 },
    ],
    byokCostRef: [
      { currency: 'CNY', costRef: 1.5 },
      { currency: 'USD', costRef: 0.12 },
    ],
    rows: [
      {
        modelKey: 'image/openai/gpt-image-1', source: 'byok', metric: 'image', currency: 'USD',
        calls: 2, succeeded: 1, failed: 1, cancelled: 0, unknown: 0, quantity: 3, costRef: 0.12,
      },
      {
        modelKey: 'image/openai/gpt-image-1', source: 'cloud', metric: 'image', currency: 'USD',
        calls: 1, succeeded: 1, failed: 0, cancelled: 0, unknown: 0, quantity: 1, costRef: 0.05,
      },
      {
        modelKey: 'video/volcengine/seedance-1-pro', source: 'byok', metric: 'duration_second', currency: 'CNY',
        calls: 1, succeeded: 0, failed: 0, cancelled: 1, unknown: 0, quantity: 5, costRef: 1.5,
      },
    ],
  })

  expect(ctx.huaUsage.breakdown({ from: 1000, to: 1400, source: 'cloud' })).toEqual({
    totals: { calls: 1, succeeded: 1, failed: 0, cancelled: 0, unknown: 0 },
    bySource: [{ source: 'cloud', calls: 1, succeeded: 1, failed: 0, cancelled: 0, unknown: 0 }],
    byokCostRef: [],
    rows: [{
      modelKey: 'image/openai/gpt-image-1', source: 'cloud', metric: 'image', currency: 'USD',
      calls: 1, succeeded: 1, failed: 0, cancelled: 0, unknown: 0, quantity: 1, costRef: 0.05,
    }],
  })

  expect(ctx.huaUsage.breakdown({ from: 5000, to: 6000 })).toEqual({
    totals: { calls: 0, succeeded: 0, failed: 0, cancelled: 0, unknown: 0 },
    bySource: [],
    byokCostRef: [],
    rows: [],
  })
})

it('counts delivered images and videos once across task calls, excluding inputs and duration', async () => {
  const fixture = openTestDatabase()
  const ctx = new Context()
  onTestFinished(() => { fixture.cleanup() })
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', fixture.database)
  await ctx.plugin(plugin)
  const taskId = newGenTaskId()
  const call = {
    taskId, source: 'byok', modelKey: 'video', metric: 'duration_second', quantity: 8,
    latencyMs: 10, outcome: 'succeeded',
  } as const
  plugin.recordUsage(ctx, { ...call, callRef: 'start', createdAt: 1 })
  plugin.recordUsage(ctx, { ...call, callRef: 'poll', createdAt: 86_400_001 })
  expect(ctx.huaUsage.breakdown({ daily: true }).daily).toHaveLength(2)
  fixture.database.transaction(db => {
    db.exec(`CREATE TABLE gen_task_resources(task_id TEXT, role TEXT, media_id TEXT);
      CREATE TABLE media_objects(id TEXT, mime TEXT);
      INSERT INTO media_objects VALUES ('a','image/jpeg'),('b','video/mp4');`)
    for (const [role, media] of [['input', 'a'], ['output', 'b'], ['output', 'a']] as const) {
      db.run('INSERT INTO gen_task_resources VALUES (?, ?, ?)', [taskId, role, media])
    }
  })
  expect(ctx.huaUsage.breakdown({ daily: true, modelKey: 'video' }).daily).toMatchObject([
    { calls: 1, images: 0, videos: 0 }, { calls: 1, images: 1, videos: 1 },
  ])
  expect(ctx.huaUsage.breakdown({ daily: true, to: 1000 }).daily).toMatchObject([{ images: 0, videos: 0 }])
})
