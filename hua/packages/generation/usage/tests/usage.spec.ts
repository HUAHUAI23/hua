import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { openTestDatabase } from '@hua/db'
import type { GenerationCallFinishedEvent } from '@hua/gen-tasks'
import { newConnectionId, newGenTaskId } from '@hua/ids'
import { expect, it, onTestFinished } from 'vitest'
import * as plugin from '../src/index.ts'
import { USAGE_MIGRATIONS } from '../src/schema.ts'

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
