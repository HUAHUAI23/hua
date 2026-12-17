import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { openTestDatabase } from '@hua/db'
import { expect, it, onTestFinished } from 'vitest'
import * as plugin from '../src/index.ts'

it('persists provider calls idempotently and summarizes a session over a time range', async () => {
  const fixture = openTestDatabase()
  onTestFinished(() => { fixture.cleanup() })
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', fixture.database)
  await ctx.plugin(plugin)
  const event = {
    callRef: 'llm:session-a:1', sessionId: SessionId('session-a'),
    source: 'byok' as const, modelKey: 'provider/model', currency: 'USD', metric: 'token',
    quantity: 25, latencyMs: 140, outcome: 'succeeded' as const, createdAt: 100,
  }
  plugin.recordUsage(ctx, event)
  plugin.recordUsage(ctx, event)
  plugin.recordUsage(ctx, { ...event, callRef: 'llm:session-a:2', metric: 'call', quantity: 1 })
  plugin.recordUsage(ctx, { ...event, callRef: 'llm:session-a:3', currency: 'CNY', quantity: 2 })
  expect(ctx.huaUsage.summary({ sessionId: SessionId('session-a'), from: 100, to: 101 })).toEqual({
    groups: [
      { currency: 'CNY', metric: 'token', calls: 1, quantity: 2, costRef: 0, byModel: [{ modelKey: 'provider/model', calls: 1, quantity: 2, costRef: 0 }] },
      { currency: 'USD', metric: 'call', calls: 1, quantity: 1, costRef: 0, byModel: [{ modelKey: 'provider/model', calls: 1, quantity: 1, costRef: 0 }] },
      { currency: 'USD', metric: 'token', calls: 1, quantity: 25, costRef: 0, byModel: [{ modelKey: 'provider/model', calls: 1, quantity: 25, costRef: 0 }] },
    ],
  })
  expect(fixture.database.read(db => db.get('SELECT source, model_key, currency, latency_ms, outcome FROM usage_records WHERE call_ref = ?', ['llm:session-a:1'])))
    .toEqual({ source: 'byok', model_key: 'provider/model', currency: 'USD', latency_ms: 140, outcome: 'succeeded' })
})
