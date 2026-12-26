import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import {
  createUnpublishedSession, MemorySessionDataService, mountAgentLoopTestDependencies, mountAgentLoopTestHarness,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import TypertGatewayService from '@deepseek-ai/dsh-api-gateway'
import RemoteAccessService from '@deepseek-ai/dsh-api-remote-access'
import * as apiRemotes from '@deepseek-ai/dsh-api-remotes'
import { createMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { TypertRegistry } from '@deepseek-ai/dsh-typert-registry'
import ApprovalService from '@deepseek-ai/dsh-user-approval'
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
  await ctx.plugin(kit)
  await ctx.plugin(ApprovalService)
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

it('keeps generation permission on this session and clears earlier grants when switching back', async () => {
  const { ctx, harness, session } = await setup()
  const other = await harness.create(SessionId('unchanged'))
  await ctx.plugin(policy)
  const service = ctx.huaPolicy
  expect(service.direct(session)).toBe(false)
  service.setDirect(session, true)
  expect(service.evaluate(session, image, { ...quote, amount: 50 }).kind).toBe('allow')
  expect(service.direct(other.session)).toBe(false)
  service.grant(session, image)
  service.setDirect(session, false)
  expect(service.evaluate(session, image, quote).kind).toBe('require_approval')
  expect((await session.readEvents()).map(event => event.type)).not.toContain('permission/preset')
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
  expect(service.direct(session)).toBe(false)
  expect(service.evaluate(session, image, quote).kind).toBe('require_approval')
  await entry.update({ config: { ...config, autonomy: 'full_auto' } })
  expect(service.direct(session)).toBe(true)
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
  await ctx.plugin(policy, { autonomy: 'full_auto' })
  const request = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  const estimate = vi.fn(async () => quote)
    .mockRejectedValueOnce(new Error('private details'))
    .mockResolvedValueOnce({ ...quote, amount: NaN })
  const execute = vi.fn(async () => 'done')
  ctx.huaTools.register(kit.defineHuaTool({
    name: image, description: 'Test image', parameters: {},
    hua: {
      kind: 'job', sideEffect: 'spend', estimate,
      approvalDetails: async () => ({ target: 'node-1', model: 'image-model', quotaSource: 'byok' }),
    },
    output: { schema: { type: 'string' }, render: (_args, value) => kit.huaToolText(value) },
    execute,
  }))
  const invoke = (id: string) => executeModelToolFixture(ctx, {
    agent, name: image, callId: ToolCallId(id), arguments: {}, signal: new AbortController().signal,
  })
  for (const id of ['thrown', 'invalid']) {
    expect(await invoke(id)).toMatchObject({
      isError: true, error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } },
    })
  }
  expect(execute).not.toHaveBeenCalled()
  expect((await invoke('valid')).isError).toBe(false)
  expect(request).not.toHaveBeenCalled()
  expect(execute).toHaveBeenCalledOnce()
})

it('replays messages and tool results when a reader skips approval audit events', async () => {
  const { ctx, agent } = await setup()
  await ctx.plugin(policy)
  const request = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  const execute = vi.fn(async () => 'done')
  ctx.huaTools.register(kit.defineHuaTool({
    name: image, description: 'Test image', parameters: {},
    hua: {
      kind: 'job', sideEffect: 'spend', estimate: async () => quote,
      approvalDetails: async () => ({ target: 'node-1', model: 'image-model', quotaSource: 'cloud' }),
    },
    output: { schema: { type: 'string' }, render: (_args, value) => kit.huaToolText(value) },
    execute,
  }))
  const result = await executeModelToolFixture(ctx, {
    agent, name: image, callId: ToolCallId('approval-call'), arguments: {}, signal: new AbortController().signal,
  })
  expect(result.isError).toBe(false)
  expect(request).toHaveBeenCalledOnce()
  expect(request.mock.calls[0]![0]).toMatchObject({ toolName: image, callId: ToolCallId('approval-call') })
  expect(request.mock.calls[0]![0].agent).toBe(agent)
  expect(execute).toHaveBeenCalledOnce()
  expect((await agent.session.readEvents()).filter(event => event.type === 'hua/approval').map(event => event.data)).toEqual([
    {
      callId: ToolCallId('approval-call'), stage: 'request', action: image, target: 'node-1', model: 'image-model',
      estimate: quote, sessionSpent: { amount: 0, currency: 'USD' }, quotaSource: 'cloud', budgetDecision: 'require_approval',
    },
    {
      callId: ToolCallId('approval-call'), stage: 'result', action: image, target: 'node-1', model: 'image-model',
      estimate: quote, sessionSpent: { amount: 0, currency: 'USD' }, quotaSource: 'cloud', budgetDecision: 'require_approval', userConclusion: 'allowed-once',
    },
  ])
  expect((await agent.session.readEvents()).filter(event => event.type === 'hua/approval').every(event => event.ignorable === true)).toBe(true)
  const replayCallId = ToolCallId('replay-call')
  agent.session.append('user/message', createUserMessage({
    content: [{ type: 'text', text: 'Generate an image' }], source: { kind: 'user' },
  }), { surfaceOp: 'append' })
  agent.session.append('assistant/message', {
    turn: 1, step: 1, stream: [],
    message: createMessage({
      role: 'assistant',
      content: [{ type: 'tool-call', id: replayCallId, name: image, arguments: '{}' }],
      source: { kind: 'model', provider: 'mock', model: 'mock' },
    }),
  }, { surfaceOp: 'append' })
  agent.session.append('tool/result', {
    turn: 1, step: 1,
    message: createToolResultMessage({ callId: replayCallId, content: [{ type: 'text', text: 'done' }], isError: false }),
  }, { surfaceOp: 'append' })
  const replayCtx = new Context()
  onTestFinished(() => replayCtx.fiber.dispose())
  await replayCtx.plugin(MemorySessionDataService)
  const replay = await createUnpublishedSession(replayCtx, {
    id: SessionId('policy-replay'), seed: agent.session.snapshotEvents(),
  })
  expect(replay.deriveMessages()).toEqual(agent.session.deriveMessages())
  expect(replay.deriveMessages().map(message => message.role)).toEqual(['user', 'assistant', 'tool'])
  expect(replay.deriveMessages()[2]).toMatchObject({ role: 'tool', content: [{ type: 'text', text: 'done' }] })
})

it.each(['read', 'draft'] as const)('passes %s tools through without requesting spend approval', async sideEffect => {
  const { ctx, agent } = await setup()
  await ctx.plugin(policy)
  const request = vi.spyOn(ctx.approval, 'request')
  const execute = vi.fn(async () => 'done')
  ctx.huaTools.register(kit.defineHuaTool({
    name: `hua_${sideEffect}`, description: 'Test non-spend tool', parameters: {},
    hua: { kind: 'instant', sideEffect },
    output: { schema: { type: 'string' }, render: (_args, value) => kit.huaToolText(value) }, execute,
  }))
  const result = await executeModelToolFixture(ctx, {
    agent, name: `hua_${sideEffect}`, callId: ToolCallId(`non-spend-${sideEffect}`),
    arguments: {}, signal: new AbortController().signal,
  })
  expect(result.isError).toBe(false)
  expect(execute).toHaveBeenCalledOnce()
  expect(request).not.toHaveBeenCalled()
})

it('asks about a depleted budget without allowing a generation or raising the limit', async () => {
  const { ctx, agent } = await setup()
  await ctx.plugin(policy, { autonomy: 'full_auto', sessionBudget: 0.49 })
  const request = vi.spyOn(ctx.approval, 'request')
  const execute = vi.fn(async () => 'done')
  ctx.huaTools.register(kit.defineHuaTool({
    name: image, description: 'Test image', parameters: {},
    hua: {
      kind: 'job', sideEffect: 'spend', estimate: async () => quote,
      approvalDetails: async () => ({ target: 'node-1', model: 'image-model', quotaSource: 'byok' }),
    },
    output: { schema: { type: 'string' }, render: (_args, value) => kit.huaToolText(value) }, execute,
  }))
  const result = await executeModelToolFixture(ctx, {
    agent, name: image, callId: ToolCallId('budget-denied'), arguments: {}, signal: new AbortController().signal,
  })
  expect(result.isError).toBe(true)
  expect(request).toHaveBeenCalledOnce()
  expect(request.mock.calls[0]?.[0].reason).toContain('会话预算')
  expect(execute).not.toHaveBeenCalled()
  expect((await agent.session.readEvents()).filter(event => event.type === 'hua/approval').map(event => event.data)).toEqual([
    {
      callId: ToolCallId('budget-denied'), stage: 'request', action: image, target: 'node-1', model: 'image-model',
      estimate: quote, sessionSpent: { amount: 0, currency: 'USD' }, quotaSource: 'byok', budgetDecision: 'deny_budget',
    },
    {
      callId: ToolCallId('budget-denied'), stage: 'result', action: image, target: 'node-1', model: 'image-model',
      estimate: quote, sessionSpent: { amount: 0, currency: 'USD' }, quotaSource: 'byok', budgetDecision: 'deny_budget',
    },
  ])
})

it.each(['rejected', 'unavailable', 'cancelled'] as const)('fails closed on approval outcome %s', async outcome => {
  const { ctx, agent } = await setup()
  await ctx.plugin(policy)
  vi.spyOn(ctx.approval, 'request').mockResolvedValue(outcome)
  const execute = vi.fn(async () => 'done')
  ctx.huaTools.register(kit.defineHuaTool({
    name: image, description: 'Test image', parameters: {},
    hua: {
      kind: 'job', sideEffect: 'spend', estimate: async () => quote,
      approvalDetails: async () => ({ quotaSource: 'byok' }),
    },
    output: { schema: { type: 'string' }, render: (_args, value) => kit.huaToolText(value) }, execute,
  }))
  const result = await executeModelToolFixture(ctx, {
    agent, name: image, callId: ToolCallId(`approval-${outcome}`), arguments: {}, signal: new AbortController().signal,
  })
  expect(result.isError).toBe(true)
  expect(result.error?.info?.code).toBe(outcome === 'rejected' ? 'HUA_POLICY_APPROVAL_DENIED' : 'HUA_SPEND_NOT_APPROVED')
  expect(execute).not.toHaveBeenCalled()
})

it.each(['ask_every_time', 'auto_within_budget', 'full_auto'] as const)(
  'reserves only the remaining budget across concurrent calls under %s', async autonomy => {
    const { ctx, agent, harness, session } = await setup()
    const other = await harness.create(SessionId('other'))
    session.append('turn/start', { turn: 1 })
    await ctx.plugin(policy, { autonomy, sessionBudget: { USD: 1.25, CNY: 1 } })
    usage.recordUsage(ctx, {
      sessionId: session.id, callRef: 'prior', source: 'byok', modelKey: 'model', metric: 'image',
      quantity: 1, currency: 'USD', costRef: 0.25, latencyMs: 1, outcome: 'succeeded',
    })
    const answer = Promise.withResolvers<'allowed-once'>()
    const ask = vi.fn(() => answer.promise)
    agent.ctx.on('approval/request', ask)
    const finish = Promise.withResolvers<string>()
    const execute = vi.fn(() => finish.promise)
    ctx.huaTools.register(kit.defineHuaTool({
      name: image, description: 'Test image', parameters: {},
      hua: {
        kind: 'job', sideEffect: 'spend', estimate: async () => quote,
        approvalDetails: async () => ({ quotaSource: 'byok' }),
      },
      output: { schema: { type: 'string' }, render: (_args, value) => kit.huaToolText(value) },
      execute,
    }))
    const calls = Array.from({ length: 8 }, (_, i) => executeModelToolFixture(ctx, {
      agent, name: image, callId: ToolCallId(`parallel-${i}`), arguments: {}, signal: new AbortController().signal,
    }))
    if (autonomy === 'ask_every_time') {
      await vi.waitFor(() => { expect(ask).toHaveBeenCalledTimes(8) })
      expect(execute).not.toHaveBeenCalled()
      answer.resolve('allowed-once')
    }
    answer.resolve('allowed-once')
    await vi.waitFor(() => { expect(execute).toHaveBeenCalledTimes(2) })
    expect(ctx.huaPolicy.evaluate(session, image, quote).kind).toBe('deny_budget')
    expect(ctx.huaPolicy.evaluate(other.session, image, quote).kind).not.toBe('deny_budget')
    expect(ctx.huaPolicy.evaluate(session, image, { ...quote, currency: 'CNY' }).kind).not.toBe('deny_budget')
    finish.resolve('done')
    const results = await Promise.all(calls)
    expect(results.filter(result => !result.isError)).toHaveLength(2)
    expect(results.filter(result => result.isError).map(result => result.error?.info?.code))
      .toEqual(Array(6).fill('HUA_POLICY_BUDGET_EXCEEDED'))
    expect(ctx.huaPolicy.evaluate(session, image, quote).kind).not.toBe('deny_budget')
  },
)

it('rechecks current session usage after approval and audits the final budget denial', async () => {
  const { ctx, agent } = await setup()
  await ctx.plugin(policy, { sessionBudget: 1 })
  const estimate = { currency: 'USD', amount: 0.25, metrics: { images: 1 } }
  const request = vi.spyOn(ctx.approval, 'request').mockImplementation(async () => {
    usage.recordUsage(ctx, {
      callRef: 'concurrent-charge', sessionId: agent.session.id, source: 'byok', modelKey: 'image-model',
      metric: 'image', quantity: 1, currency: 'USD', costRef: 0.9, latencyMs: 1, outcome: 'succeeded',
    })
    return 'allowed-once'
  })
  const execute = vi.fn(async () => 'done')
  ctx.huaTools.register(kit.defineHuaTool({
    name: image, description: 'Test image', parameters: {},
    hua: {
      kind: 'job', sideEffect: 'spend', estimate: async () => estimate,
      approvalDetails: async () => ({ target: 'node-1', model: 'image-model', quotaSource: 'byok' }),
    },
    output: { schema: { type: 'string' }, render: (_args, value) => kit.huaToolText(value) }, execute,
  }))
  const result = await executeModelToolFixture(ctx, {
    agent, name: image, callId: ToolCallId('budget-after-approval'), arguments: {},
    signal: new AbortController().signal,
  })
  expect(request).toHaveBeenCalledOnce()
  expect(result).toMatchObject({ isError: true, error: { info: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } } })
  expect(execute).not.toHaveBeenCalled()
  expect((await agent.session.readEvents()).filter(event => event.type === 'hua/approval').map(event => event.data)).toEqual([
    {
      callId: ToolCallId('budget-after-approval'), stage: 'request', action: image, target: 'node-1',
      model: 'image-model', estimate, sessionSpent: { amount: 0, currency: 'USD' }, quotaSource: 'byok', budgetDecision: 'require_approval',
    },
    {
      callId: ToolCallId('budget-after-approval'), stage: 'result', action: image, target: 'node-1',
      model: 'image-model', estimate, sessionSpent: { amount: 0.9, currency: 'USD' }, quotaSource: 'byok', budgetDecision: 'deny_budget',
      userConclusion: 'allowed-once',
    },
  ])
})

it('allows USD image then CNY video in one session, isolates currency ceilings, audits spent, and blocks unconfigured currencies', async () => {
  const { ctx, agent } = await setup()
  await ctx.plugin(policy, { sessionBudget: { USD: 1, CNY: 10 } })
  const request = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  const executeImage = vi.fn(async () => 'image-done')
  const executeVideo = vi.fn(async () => 'video-done')
  const executeEur = vi.fn(async () => 'eur-done')

  let imageAmount = 0.4
  let videoAmount = 3
  ctx.huaTools.register(kit.defineHuaTool({
    name: image, description: 'Test USD image', parameters: {},
    hua: {
      kind: 'job', sideEffect: 'spend',
      estimate: async () => ({ currency: 'USD', amount: imageAmount, metrics: { images: 1 } }),
      approvalDetails: async () => ({ target: 'shot-1', model: 'gpt-image', quotaSource: 'byok' }),
    },
    output: { schema: { type: 'string' }, render: (_args, value) => kit.huaToolText(value) },
    execute: executeImage,
  }))
  ctx.huaTools.register(kit.defineHuaTool({
    name: 'generate_video', description: 'Test CNY video', parameters: {},
    hua: {
      kind: 'job', sideEffect: 'spend',
      estimate: async () => ({ currency: 'CNY', amount: videoAmount, metrics: { seconds: 5 } }),
      approvalDetails: async () => ({ target: 'shot-1', model: 'seedance', quotaSource: 'byok' }),
    },
    output: { schema: { type: 'string' }, render: (_args, value) => kit.huaToolText(value) },
    execute: executeVideo,
  }))
  ctx.huaTools.register(kit.defineHuaTool({
    name: 'generate_eur', description: 'Test unconfigured EUR tool', parameters: {},
    hua: {
      kind: 'job', sideEffect: 'spend',
      estimate: async () => ({ currency: 'EUR', amount: 0.5, metrics: { units: 1 } }),
      approvalDetails: async () => ({ target: 'shot-1', model: 'eu-model', quotaSource: 'byok' }),
    },
    output: { schema: { type: 'string' }, render: (_args, value) => kit.huaToolText(value) },
    execute: executeEur,
  }))

  const invoke = (name: string, id: string) => executeModelToolFixture(ctx, {
    agent, name, callId: ToolCallId(id), arguments: {}, signal: new AbortController().signal,
  })

  // 1. USD image enters approval with 0 USD spent, then records 0.4 USD usage.
  expect((await invoke(image, 'usd-1')).isError).toBe(false)
  expect(request.mock.calls[0]?.[0].reason).toContain('估算 0.4 USD，本会话已用 0 USD')
  usage.recordUsage(ctx, {
    callRef: 'usd-1', sessionId: agent.session.id, source: 'byok', modelKey: 'gpt-image',
    metric: 'image', quantity: 1, currency: 'USD', costRef: 0.4, latencyMs: 1, outcome: 'succeeded',
  })

  // 2. CNY video in the same session enters approval normally with 0 CNY spent.
  expect((await invoke('generate_video', 'cny-1')).isError).toBe(false)
  expect(request.mock.calls[1]?.[0].reason).toContain('估算 3 CNY，本会话已用 0 CNY')
  usage.recordUsage(ctx, {
    callRef: 'cny-1', sessionId: agent.session.id, source: 'byok', modelKey: 'seedance',
    metric: 'second', quantity: 5, currency: 'CNY', costRef: 9, latencyMs: 1, outcome: 'succeeded',
  })

  // 3. CNY over limit (9 + 2 > 10) is denied after a budget prompt.
  videoAmount = 2
  expect(await invoke('generate_video', 'cny-over')).toMatchObject({
    isError: true, error: { info: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } },
  })
  expect(request).toHaveBeenCalledTimes(3)

  // 4. USD call is unaffected by CNY hitting its limit and reports 0.4 USD spent.
  imageAmount = 0.4
  expect((await invoke(image, 'usd-2')).isError).toBe(false)
  expect(request).toHaveBeenCalledTimes(4)
  expect(request.mock.calls[3]?.[0].reason).toContain('估算 0.4 USD，本会话已用 0.4 USD')

  // 5. Unconfigured EUR currency fails loudly and never executes.
  expect(await invoke('generate_eur', 'eur-missing')).toMatchObject({
    isError: true, error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } },
  })
  expect(executeEur).not.toHaveBeenCalled()
  expect(request).toHaveBeenCalledTimes(4)

  const audits = (await agent.session.readEvents())
    .filter(event => event.type === 'hua/approval')
    .map(event => event.data)
  expect(audits).toEqual([
    expect.objectContaining({ callId: ToolCallId('usd-1'), stage: 'request', sessionSpent: { amount: 0, currency: 'USD' } }),
    expect.objectContaining({ callId: ToolCallId('usd-1'), stage: 'result', sessionSpent: { amount: 0, currency: 'USD' }, userConclusion: 'allowed-once' }),
    expect.objectContaining({ callId: ToolCallId('cny-1'), stage: 'request', sessionSpent: { amount: 0, currency: 'CNY' } }),
    expect.objectContaining({ callId: ToolCallId('cny-1'), stage: 'result', sessionSpent: { amount: 0, currency: 'CNY' }, userConclusion: 'allowed-once' }),
    expect.objectContaining({ callId: ToolCallId('cny-over'), stage: 'request', sessionSpent: { amount: 9, currency: 'CNY' }, budgetDecision: 'deny_budget' }),
    expect.objectContaining({ callId: ToolCallId('cny-over'), stage: 'result', sessionSpent: { amount: 9, currency: 'CNY' }, budgetDecision: 'deny_budget' }),
    expect.objectContaining({ callId: ToolCallId('usd-2'), stage: 'request', sessionSpent: { amount: 0.4, currency: 'USD' } }),
    expect.objectContaining({ callId: ToolCallId('usd-2'), stage: 'result', sessionSpent: { amount: 0.4, currency: 'USD' }, userConclusion: 'allowed-once' }),
  ])
})

it('refuses an unconfigured currency even under full_auto', async () => {
  const { ctx, agent } = await setup()
  await ctx.plugin(policy, { autonomy: 'full_auto', sessionBudget: { USD: 1, CNY: 10 } })
  const execute = vi.fn(async () => 'done')
  ctx.huaTools.register(kit.defineHuaTool({
    name: 'generate_eur', description: 'EUR tool', parameters: {},
    hua: {
      kind: 'job', sideEffect: 'spend',
      estimate: async () => ({ currency: 'EUR', amount: 0.01, metrics: {} }),
      approvalDetails: async () => ({ quotaSource: 'byok' }),
    },
    output: { schema: { type: 'string' }, render: (_args, value) => kit.huaToolText(value) },
    execute,
  }))
  expect(await executeModelToolFixture(ctx, {
    agent, name: 'generate_eur', callId: ToolCallId('eur-full-auto'), arguments: {}, signal: new AbortController().signal,
  })).toMatchObject({ isError: true, error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } } })
  expect(execute).not.toHaveBeenCalled()
})

it('atomically settles session grants and keeps once-only scope on delegation, failed grant, cancel, or append failure', async () => {
  const { ctx, agent } = await setup()
  await ctx.plugin(policy)
  const execute = vi.fn(async () => 'done')
  ctx.huaTools.register(kit.defineHuaTool({
    name: image, description: 'Test image', parameters: {},
    hua: {
      kind: 'job', sideEffect: 'spend', estimate: async () => quote,
      approvalDetails: async () => ({ target: 'node-1', model: 'image-model', quotaSource: 'byok' }),
    },
    output: { schema: { type: 'string' }, render: (_args, value) => kit.huaToolText(value) }, execute,
  }))
  agent.session.append('turn/start', { turn: 1 })

  // Case 1: cancelled before answer -> must NOT leave a grant.
  const cancelController = new AbortController()
  const cancelCallId = ToolCallId('session-grant-cancelled')
  const disposeCancelListener = ctx.on('approval/request', async () => {
    cancelController.abort(new Error('user cancelled'))
    return 'allowed-session' as never
  })
  const cancelledResult = await executeModelToolFixture(ctx, {
    agent, name: image, callId: cancelCallId, arguments: {}, signal: cancelController.signal,
  })
  disposeCancelListener()
  expect(cancelledResult.isError).toBe(true)
  expect(execute).not.toHaveBeenCalled()
  expect(ctx.huaPolicy.evaluate(agent.session, image, quote).kind).toBe('require_approval')

  // Case 2: responder A delegates via next() to responder B, who chooses allowed-once -> must NOT grant session.
  const delegatedCallId = ToolCallId('session-grant-delegated')
  const disposeResponder1 = ctx.on('approval/request', async (_req, next) => await next())
  const disposeResponder2 = ctx.on('approval/request', async (req) => {
    expect(req.callId).toBe(delegatedCallId)
    return 'allowed-once'
  })
  const delegatedResult = await executeModelToolFixture(ctx, {
    agent, name: image, callId: delegatedCallId, arguments: {}, signal: new AbortController().signal,
  })
  disposeResponder1()
  disposeResponder2()
  expect(delegatedResult.isError).toBe(false)
  expect(execute).toHaveBeenCalledTimes(1)
  expect(ctx.huaPolicy.evaluate(agent.session, image, quote).kind).toBe('require_approval')

  // Case 3: session grant accepted, but appending hua/approval result throws -> must NOT grant session.
  const appendFailCallId = ToolCallId('session-grant-append-fail')
  const originalAppend = agent.session.append.bind(agent.session) as (...args: unknown[]) => unknown
  const appendSpy = vi.spyOn(agent.session, 'append').mockImplementation(((...args: unknown[]) => {
    const [type, data] = args
    if (
      type === 'hua/approval'
      && typeof data === 'object'
      && data !== null
      && (data as { callId?: string; stage?: string }).callId === appendFailCallId
      && (data as { stage?: string }).stage === 'result'
    ) {
      throw new Error('simulated session append failure')
    }
    return originalAppend(...args)
  }) as typeof agent.session.append)
  const disposeAppendFailListener = ctx.on('approval/request', async () => 'allowed-session' as never)
  await expect(ctx.huaSpendPolicy.approve({
    agent,
    name: image,
    callId: appendFailCallId,
    arguments: {},
    signal: new AbortController().signal,
  } as never, quote)).rejects.toThrow('simulated session append failure')
  disposeAppendFailListener()
  appendSpy.mockRestore()
  expect(ctx.huaPolicy.evaluate(agent.session, image, { ...quote, amount: 10 }).kind).toBe('require_approval')

  // Case 4: non-spend approval returning 'allowed-session' fails closed as 'unavailable' in ApprovalService.
  const disposeNonSpendListener = ctx.on('approval/request', async () => 'allowed-session' as never)
  const nonSpendOutcome = await ctx.approval.request({
    agent,
    toolName: 'bash',
    callId: ToolCallId('non-spend-allowed-session'),
    reason: 'Run shell command',
  })
  disposeNonSpendListener()
  expect(nonSpendOutcome).toBe('unavailable')

  // Case 5: spend approval returning 'allowed-session' appends allowed-session and commits session grant.
  const acceptedCallId = ToolCallId('session-grant-accepted')
  const disposeAcceptListener = ctx.on('approval/request', async () => 'allowed-session' as never)
  const acceptedResult = await executeModelToolFixture(ctx, {
    agent, name: image, callId: acceptedCallId, arguments: {}, signal: new AbortController().signal,
  })
  disposeAcceptListener()
  expect(acceptedResult.isError).toBe(false)
  expect(execute).toHaveBeenCalledTimes(2)
  expect(ctx.huaPolicy.evaluate(agent.session, image, quote).kind).toBe('allow')

  const approvalEvents = (await agent.session.readEvents())
    .filter(event => event.type === 'hua/approval')
    .map(event => event.data)
  expect(approvalEvents.filter(event => event.callId === cancelCallId && event.stage === 'result')).toEqual([
    expect.objectContaining({ callId: cancelCallId, stage: 'result', userConclusion: 'cancelled' }),
  ])
  expect(approvalEvents.filter(event => event.callId === delegatedCallId && event.stage === 'result')).toEqual([
    expect.objectContaining({ callId: delegatedCallId, stage: 'result', userConclusion: 'allowed-once' }),
  ])
  expect(approvalEvents.filter(event => event.callId === appendFailCallId && event.stage === 'result')).toEqual([])
  expect(approvalEvents.filter(event => event.callId === acceptedCallId && event.stage === 'result')).toEqual([
    expect.objectContaining({ callId: acceptedCallId, stage: 'result', userConclusion: 'allowed-session' }),
  ])
})

type RpcInterceptorHandler = (
  endpoint: string,
  payload: unknown,
  signal: AbortSignal,
  peer: { readonly principal: { readonly kind: 'owner' }; readonly interactions: 'answer'; readonly signal: AbortSignal },
) => Promise<{ ok: true; value: unknown } | { ok: false; error: { code: string; message: string } }>

async function setupGatewayApproval() {
  const base = await setup()
  const { ctx, agent } = base
  await ctx.plugin(TypertRegistry)
  await ctx.plugin(RemoteAccessService)
  let rpcHandler: RpcInterceptorHandler | undefined
  ctx.provide('connection' as never, {
    rpc: {
      intercept: (_prefix: string, _match: (endpoint: string) => boolean, handler: RpcInterceptorHandler) => {
        rpcHandler = handler
        return () => { rpcHandler = undefined }
      },
    },
  } as never)
  await ctx.plugin(TypertGatewayService)
  await ctx.plugin(apiRemotes)
  await ctx.plugin(policy)
  const execute = vi.fn(async () => 'done')
  ctx.huaTools.register(kit.defineHuaTool({
    name: image,
    description: 'Test image',
    parameters: {},
    hua: {
      kind: 'job',
      sideEffect: 'spend',
      estimate: async () => quote,
      approvalDetails: async () => ({ target: 'node-1', model: 'image-model', quotaSource: 'byok' }),
    },
    output: { schema: { type: 'string' }, render: (_args, value) => kit.huaToolText(value) },
    execute,
  }))
  agent.session.append('turn/start', { turn: 1 })

  const openOwnerStream = async () => {
    const peerController = new AbortController()
    const streamController = new AbortController()
    const peer = {
      principal: { kind: 'owner' as const },
      interactions: 'answer' as const,
      signal: peerController.signal,
    }
    const stream = (await ctx.typertGateway.wireStream.open(
      '$events',
      { args: {} },
      (async function* () {})(),
      peer as never,
      streamController.signal,
    ))[Symbol.asyncIterator]()
    const opening = await stream.next()
    expect(opening.done).toBe(false)
    const clientId = (opening.value as { type: string; clientId: string }).clientId
    expect(typeof clientId).toBe('string')
    const sendResult = (eventId: string, outcome: { kind: 'next' } | { kind: 'result'; value: unknown }) => {
      if (!rpcHandler) throw new Error('Gateway did not register /api RPC interceptor')
      return rpcHandler(
        '$events/result',
        { args: { clientId, eventId, outcome } },
        new AbortController().signal,
        peer,
      )
    }
    const close = async () => {
      streamController.abort(new Error('client stream disconnected'))
      await stream.return?.(undefined)
    }
    return { clientId, stream, sendResult, close }
  }

  return { ...base, openOwnerStream }
}

it.each([
  ['rejected', 'approval-denied', 'rejected'],
  ['allowed-once', true, 'allowed-once'],
] as const)(
  'real Gateway ignores delegated stream A late allowed-session so stream B can still answer %s without granting session',
  async (decisionB, expectedApprove, expectedConclusion) => {
    const { ctx, agent, openOwnerStream } = await setupGatewayApproval()
    const streamA = await openOwnerStream()
    onTestFinished(async () => { await streamA.close() })

    const callId = ToolCallId(`gw-delegate-${decisionB}`)
    const approvePromise = ctx.huaSpendPolicy.approve({
      agent,
      name: image,
      callId,
      arguments: {},
      signal: new AbortController().signal,
    } as never, quote)

    const frameA = await streamA.stream.next()
    expect(frameA.done).toBe(false)
    const eventId = (frameA.value as { type: string; event: string; eventId: string }).eventId
    expect((frameA.value as { event: string }).event).toBe('approval/request')

    // Open second owner stream B and confirm it receives the same eventId.
    const streamB = await openOwnerStream()
    onTestFinished(async () => { await streamB.close() })
    const frameB = await streamB.stream.next()
    expect(frameB.done).toBe(false)
    expect((frameB.value as { eventId: string }).eventId).toBe(eventId)

    // A delegates via $events/result { kind: 'next' }; Gateway removes A's delivery while keeping B active.
    const delegateRes = await streamA.sendResult(eventId, { kind: 'next' })
    expect(delegateRes).toEqual({ ok: true, value: undefined })

    // Deliver A's late 'allowed-session' after delegation -> Gateway MUST ignore it and NOT cancel B.
    const staleGrantRes = await streamA.sendResult(eventId, { kind: 'result', value: 'allowed-session' })
    expect(staleGrantRes).toEqual({ ok: true, value: undefined })

    // Verify B did not receive a cancel frame and approvePromise is still pending.
    let settledEarly = false
    void approvePromise.then(() => { settledEarly = true })
    const raceB = await Promise.race([
      streamB.stream.next().then(item => ({ kind: 'frame' as const, item })),
      new Promise<{ kind: 'idle' }>((resolve) => { setTimeout(() => { resolve({ kind: 'idle' }) }, 20) }),
    ])
    expect(raceB).toEqual({ kind: 'idle' })
    expect(settledEarly).toBe(false)

    // B answers rejected or allowed-once -> Gateway accepts B's reply; next call still requires approval.
    const replyB = await streamB.sendResult(eventId, { kind: 'result', value: decisionB })
    expect(replyB).toEqual({ ok: true, value: undefined })
    await expect(approvePromise).resolves.toBe(expectedApprove)

    const results = (await agent.session.readEvents())
      .flatMap(event => (event.type === 'hua/approval' && event.data.callId === callId && event.data.stage === 'result' ? [event.data] : []))
    expect(results).toHaveLength(1)
    expect(results[0]?.userConclusion).toBe(expectedConclusion)
    expect(ctx.huaPolicy.evaluate(agent.session, image, quote).kind).toBe('require_approval')
  },
)

it.each([
  ['rejected', 'approval-denied', 'rejected'],
  ['allowed-once', true, 'allowed-once'],
] as const)(
  'real Gateway rejects disconnected stream A late allowed-session after B reconnects and honors B %s',
  async (decisionB, expectedApprove, expectedConclusion) => {
    const { ctx, agent, openOwnerStream } = await setupGatewayApproval()
    const streamA = await openOwnerStream()

    const callId = ToolCallId(`gw-disconnect-${decisionB}`)
    const approvePromise = ctx.huaSpendPolicy.approve({
      agent,
      name: image,
      callId,
      arguments: {},
      signal: new AbortController().signal,
    } as never, quote)

    const frameA = await streamA.stream.next()
    expect(frameA.done).toBe(false)
    const eventId = (frameA.value as { eventId: string }).eventId

    // Disconnect A's event stream, then reconnect via stream B which receives redelivered eventId.
    await streamA.close()
    const streamB = await openOwnerStream()
    onTestFinished(async () => { await streamB.close() })
    const frameB = await streamB.stream.next()
    expect(frameB.done).toBe(false)
    expect((frameB.value as { eventId: string }).eventId).toBe(eventId)

    // Deliver A's late 'allowed-session' after disconnect -> Gateway MUST reject it.
    const staleGrantRes = await streamA.sendResult(eventId, { kind: 'result', value: 'allowed-session' })
    expect(staleGrantRes.ok).toBe(false)

    // B answers rejected or allowed-once -> honored and next call still requires approval.
    const replyB = await streamB.sendResult(eventId, { kind: 'result', value: decisionB })
    expect(replyB).toEqual({ ok: true, value: undefined })
    await expect(approvePromise).resolves.toBe(expectedApprove)

    const results = (await agent.session.readEvents())
      .flatMap(event => (event.type === 'hua/approval' && event.data.callId === callId && event.data.stage === 'result' ? [event.data] : []))
    expect(results).toHaveLength(1)
    expect(results[0]?.userConclusion).toBe(expectedConclusion)
    expect(ctx.huaPolicy.evaluate(agent.session, image, quote).kind).toBe('require_approval')
  },
)

it('real Gateway accepts active stream A allowed-session, cancels stream B, and grants session scope', async () => {
  const { ctx, agent, openOwnerStream } = await setupGatewayApproval()
  const streamA = await openOwnerStream()
  const streamB = await openOwnerStream()
  onTestFinished(async () => {
    await streamA.close()
    await streamB.close()
  })

  const callId = ToolCallId('gw-accept-session')
  const approvePromise = ctx.huaSpendPolicy.approve({
    agent,
    name: image,
    callId,
    arguments: {},
    signal: new AbortController().signal,
  } as never, quote)

  const frameA = await streamA.stream.next()
  const frameB = await streamB.stream.next()
  expect(frameA.done).toBe(false)
  expect(frameB.done).toBe(false)
  const eventId = (frameA.value as { eventId: string }).eventId
  expect((frameB.value as { eventId: string }).eventId).toBe(eventId)

  const replyA = await streamA.sendResult(eventId, { kind: 'result', value: 'allowed-session' })
  expect(replyA).toEqual({ ok: true, value: undefined })
  await expect(approvePromise).resolves.toBe(true)

  const cancelB = await streamB.stream.next()
  expect(cancelB).toMatchObject({ done: false, value: { type: 'cancel', eventId } })

  const results = (await agent.session.readEvents())
    .flatMap(event => (event.type === 'hua/approval' && event.data.callId === callId && event.data.stage === 'result' ? [event.data] : []))
  expect(results).toHaveLength(1)
  expect(results[0]?.userConclusion).toBe('allowed-session')
  expect(ctx.huaPolicy.evaluate(agent.session, image, quote).kind).toBe('allow')
})
