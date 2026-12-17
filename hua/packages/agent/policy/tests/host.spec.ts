import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as kit from '@hua/agent-kit'
import { openTestDatabase } from '@hua/db'
import * as usage from '@hua/usage'
import { assert, expect, it, onTestFinished, vi } from 'vitest'
import * as policy from '../src/index.ts'

const image = 'generate_image'
const quote = { currency: 'USD', amount: 0.5, metrics: { images: 1 } }

async function setup() {
  const db = openTestDatabase()
  onTestFinished(() => { db.cleanup() })
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  ctx.provide('huaDb', db.database)
  await ctx.plugin(usage)
  await mountAgentLoopTestDependencies(ctx)
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(SessionId('policy'))
  return { ctx, harness, agent, session: agent.session }
}

it('scopes explicit repeat approval to a session and tool and supports revocation', async () => {
  const { ctx, harness, session } = await setup()
  const other = await harness.create(SessionId('other'))
  const registration = ctx.plugin(policy)
  await registration
  const service = ctx.huaPolicy
  service.grant(session, image)
  expect(service.evaluate(session, image, quote).kind).toBe('allow')
  expect(service.evaluate(other.session, image, quote).kind).toBe('require_approval')
  expect(service.evaluate(session, 'generate_video', quote).kind).toBe('require_approval')
  service.revoke(session, image)
  expect(service.evaluate(session, image, quote).kind).toBe('require_approval')
  await registration.dispose()
  expect(ctx.get('huaPolicy')).toBeUndefined()
})

it('uses only this session’s recorded charges across metrics and sources, even after a grant', async () => {
  const { ctx, session } = await setup()
  await ctx.plugin(policy, { sessionBudget: 1 })
  const record = {
    sessionId: session.id, source: 'byok', modelKey: 'model', metric: 'image', quantity: 1,
    currency: 'USD', latencyMs: 1, outcome: 'succeeded',
  } as const
  usage.recordUsage(ctx, { ...record, callRef: 'other', sessionId: SessionId('other'), costRef: 100 })
  usage.recordUsage(ctx, { ...record, callRef: 'image', costRef: 0.4 })
  usage.recordUsage(ctx, {
    callRef: 'llm', sessionId: session.id, source: 'byok', modelKey: 'llm', metric: 'token',
    quantity: 200, latencyMs: 1, outcome: 'succeeded',
  })
  ctx.huaPolicy.grant(session, image)
  expect(ctx.huaPolicy.evaluate(session, image, quote).kind).toBe('allow')
  usage.recordUsage(ctx, { ...record, callRef: 'video', source: 'cloud', metric: 'second', costRef: 0.2 })
  expect(ctx.huaPolicy.evaluate(session, image, quote)).toEqual({ kind: 'deny_budget', code: 'HUA_POLICY_BUDGET_EXCEEDED' })
})

it('applies valid user settings without replacing the service and rejects an invalid edit', async () => {
  const { ctx, session } = await setup()
  await ctx.plugin(Loader)
  ctx.loader.builtins.policy = policy
  const id = await ctx.loader.create({ name: 'cordis:policy', config: {} })
  const entry = ctx.loader.resolve(id)
  await entry.fiber!.await()
  const service = ctx.huaPolicy
  expect(service.evaluate(session, image, quote).kind).toBe('require_approval')
  const config = { autonomy: 'auto_within_budget', sessionBudget: 2, singleCallThreshold: 1 }
  await entry.update({ config })
  expect(service.evaluate(session, image, quote).kind).toBe('allow')
  await entry.update({ config: { ...config, singleCallThreshold: 0.5 } })
  expect(service.evaluate(session, image, quote).kind).toBe('require_approval')
  await entry.update({ config: { ...config, sessionBudget: 0.4 } })
  expect(service.evaluate(session, image, quote).kind).toBe('deny_budget')
  expect(() => entry.fiber!.resolveConfig({ ...config, sessionBudget: -1 })).toThrow()
  expect(ctx.huaPolicy.evaluate(session, image, quote).kind).toBe('deny_budget')
})

it('stops when usage is unavailable and keeps the database error out of user guidance', async () => {
  const { ctx, session } = await setup()
  await ctx.plugin(policy, { autonomy: 'full_auto' })
  const cause = new Error('private database details')
  const read = vi.spyOn(ctx.huaDb, 'read').mockImplementationOnce(() => { throw cause })
  onTestFinished(() => { read.mockRestore() })
  try {
    ctx.huaPolicy.evaluate(session, image, quote)
  } catch (error) {
    assert.instanceOf(error, policy.PolicyError)
    expect(error.code).toBe('HUA_POLICY_USAGE_UNAVAILABLE')
    expect(error.cause).toBe(cause)
    expect(error.message).not.toContain('private')
    return
  }
  assert.fail('Expected the policy to stop on a usage read failure')
})

it('does not dispatch on a thrown or invalid tool estimate in full auto', async () => {
  const { ctx, agent } = await setup()
  await ctx.plugin(kit)
  await ctx.plugin(policy, { autonomy: 'full_auto' })
  const estimate = vi.fn(async () => quote)
    .mockRejectedValueOnce(new Error('private details'))
    .mockResolvedValueOnce({ ...quote, amount: NaN })
  const execute = vi.fn(async () => 'done')
  ctx.huaTools.register(kit.defineHuaTool({
    name: image, description: 'Test image', parameters: {},
    hua: { kind: 'job', sideEffect: 'spend', estimate },
    output: { schema: { type: 'string' }, render: (_args, value) => kit.huaToolText(value) },
    execute,
  }))
  ctx.provide('huaSpendPolicy', {
    async approve(exec, cost) {
      return !!exec.agent && ctx.huaPolicy.evaluate(exec.agent.session, exec.name, cost).kind === 'allow'
    },
  })
  const invoke = (id: string) => executeModelToolFixture(ctx, {
    agent, name: image, callId: ToolCallId(id), arguments: {}, signal: new AbortController().signal,
  })
  for (const id of ['thrown', 'invalid']) {
    expect(await invoke(id)).toMatchObject({ isError: true, error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } } })
  }
  expect(execute).not.toHaveBeenCalled()
  expect((await invoke('valid')).isError).toBe(false)
  expect(execute).toHaveBeenCalledOnce()
})
