import { Context } from '@deepseek-ai/cordis'
import Loader from '@deepseek-ai/cordis-plugin-loader'
import {
  createUnpublishedSession, MemorySessionDataService, mountAgentLoopTestDependencies, mountAgentLoopTestHarness,
} from '@deepseek-ai/dsh-agent-loop-testkit'
import { createMessage, createToolResultMessage, createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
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
      estimate: quote, quotaSource: 'cloud', budgetDecision: 'require_approval',
    },
    {
      callId: ToolCallId('approval-call'), stage: 'result', action: image, target: 'node-1', model: 'image-model',
      estimate: quote, quotaSource: 'cloud', budgetDecision: 'require_approval', userConclusion: 'allowed-once',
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

it('records an automatic budget approval and refuses a request above the session budget', async () => {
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
  expect(request).not.toHaveBeenCalled()
  expect(execute).not.toHaveBeenCalled()
  expect((await agent.session.readEvents()).filter(event => event.type === 'hua/approval').map(event => event.data)).toEqual([
    {
      callId: ToolCallId('budget-denied'), stage: 'request', action: image, target: 'node-1', model: 'image-model',
      estimate: quote, quotaSource: 'byok', budgetDecision: 'deny_budget',
    },
    {
      callId: ToolCallId('budget-denied'), stage: 'result', action: image, target: 'node-1', model: 'image-model',
      estimate: quote, quotaSource: 'byok', budgetDecision: 'deny_budget',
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
  expect(execute).not.toHaveBeenCalled()
})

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
      model: 'image-model', estimate, quotaSource: 'byok', budgetDecision: 'require_approval',
    },
    {
      callId: ToolCallId('budget-after-approval'), stage: 'result', action: image, target: 'node-1',
      model: 'image-model', estimate, quotaSource: 'byok', budgetDecision: 'deny_budget',
      userConclusion: 'allowed-once',
    },
  ])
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

  // Without an active pending spend request, claiming or requesting a session grant is rejected.
  expect(ctx.huaPolicy.claimSessionGrantResponder(agent.session, 'missing-call', image)).toBeNull()
  expect(ctx.huaPolicy.requestSessionGrant(agent.session, 'missing-call', image, 'stale-token')).toBe(false)
  expect(ctx.huaPolicy.getSpendApprovalStatus(agent.session, 'missing-call', image)).toBe('unknown')
  expect(ctx.huaPolicy.evaluate(agent.session, image, quote).kind).toBe('require_approval')

  // Case 1: cancelled before answer -> must NOT leave a grant and rejects late grant attempts.
  const cancelController = new AbortController()
  const cancelCallId = ToolCallId('session-grant-cancelled')
  const disposeCancelListener = ctx.on('approval/request', async (req) => {
    const token = ctx.huaPolicy.claimSessionGrantResponder(agent.session, req.callId!, image)
    expect(token).toBeTruthy()
    expect(ctx.huaPolicy.requestSessionGrant(agent.session, req.callId!, 'wrong_tool', token!)).toBe(false)
    cancelController.abort(new Error('user cancelled'))
    expect(ctx.huaPolicy.requestSessionGrant(agent.session, req.callId!, image, token!)).toBe(false)
    return 'cancelled'
  })
  const cancelledResult = await executeModelToolFixture(ctx, {
    agent, name: image, callId: cancelCallId, arguments: {}, signal: cancelController.signal,
  })
  disposeCancelListener()
  expect(cancelledResult.isError).toBe(true)
  expect(execute).not.toHaveBeenCalled()
  expect(ctx.huaPolicy.evaluate(agent.session, image, quote).kind).toBe('require_approval')
  expect(ctx.huaPolicy.requestSessionGrant(agent.session, cancelCallId, image, 'any-token')).toBe(false)
  expect(ctx.huaPolicy.getSpendApprovalStatus(agent.session, cancelCallId, image)).toBe('cancelled')

  // Case 2: responder A claims lease, delegates to responder B, then A's in-flight grant arrives -> must be rejected and B decides.
  const delegatedCallId = ToolCallId('session-grant-delegated')
  let tokenFromA: string | null = null
  const disposeResponder1 = ctx.on('approval/request', async (req, next) => {
    tokenFromA = ctx.huaPolicy.claimSessionGrantResponder(agent.session, req.callId!, image)
    expect(tokenFromA).toBeTruthy()
    expect(ctx.huaPolicy.releaseSessionGrantResponder(agent.session, req.callId!, image, tokenFromA!)).toBe(true)
    return await next()
  })
  const disposeResponder2 = ctx.on('approval/request', async (req) => {
    expect(req.callId).toBe(delegatedCallId)
    const tokenFromB = ctx.huaPolicy.claimSessionGrantResponder(agent.session, req.callId!, image)
    expect(tokenFromB).toBeTruthy()
    // Delayed RPC from responder A arrives after B has taken over -> must fail and leave request pending.
    expect(ctx.huaPolicy.requestSessionGrant(agent.session, req.callId!, image, tokenFromA!)).toBe(false)
    expect(req.signal?.aborted).toBe(false)
    expect(ctx.huaPolicy.getSpendApprovalStatus(agent.session, req.callId!, image)).toBe('pending')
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
  expect(ctx.huaPolicy.getSpendApprovalStatus(agent.session, delegatedCallId, image)).toBe('allowed-once')

  // Case 2b: responder A delegates without releasing (dropped release) and A's in-flight grant arrives BEFORE B claims ->
  // delegation MUST already invalidate A's token so B remains answerable and decides 'rejected'.
  const delegatedRejectCallId = ToolCallId('session-grant-delegated-reject')
  let staleTokenA: string | null = null
  const disposeDelegateNoReleaseA = ctx.on('approval/request', async (req, next) => {
    staleTokenA = ctx.huaPolicy.claimSessionGrantResponder(agent.session, req.callId!, image)
    expect(staleTokenA).toBeTruthy()
    // Simulate dropped releaseSessionGrantResponder: delegate directly via next().
    return await next()
  })
  const disposeDelegateNoReleaseB = ctx.on('approval/request', async (req) => {
    // Deliver A's delayed grant BEFORE B claims a new responder token -> MUST be rejected immediately.
    expect(ctx.huaPolicy.requestSessionGrant(agent.session, req.callId!, image, staleTokenA!)).toBe(false)
    expect(req.signal?.aborted).toBe(false)
    expect(ctx.huaPolicy.getSpendApprovalStatus(agent.session, req.callId!, image)).toBe('pending')
    const tokenB = ctx.huaPolicy.claimSessionGrantResponder(agent.session, req.callId!, image)
    expect(tokenB).toBeTruthy()
    expect(tokenB).not.toBe(staleTokenA)
    expect(ctx.huaPolicy.requestSessionGrant(agent.session, req.callId!, image, staleTokenA!)).toBe(false)
    expect(req.signal?.aborted).toBe(false)
    return 'rejected'
  })
  const delegatedRejectResult = await executeModelToolFixture(ctx, {
    agent, name: image, callId: delegatedRejectCallId, arguments: {}, signal: new AbortController().signal,
  })
  disposeDelegateNoReleaseA()
  disposeDelegateNoReleaseB()
  expect(delegatedRejectResult.isError).toBe(true)
  expect(execute).toHaveBeenCalledTimes(1)
  expect(ctx.huaPolicy.evaluate(agent.session, image, quote).kind).toBe('require_approval')
  expect(ctx.huaPolicy.getSpendApprovalStatus(agent.session, delegatedRejectCallId, image)).toBe('rejected')

  // Case 2c: client grant RPC times out and status query arrives before the in-flight grant ->
  // getSpendApprovalStatus atomically invalidates the timed-out token so late delivery is rejected and re-selection works.
  const timedOutGrantCallId = ToolCallId('session-grant-timeout-reconcile')
  const disposeTimedOutListener = ctx.on('approval/request', async (req) => {
    const timedOutToken = ctx.huaPolicy.claimSessionGrantResponder(agent.session, req.callId!, image)
    expect(timedOutToken).toBeTruthy()
    expect(ctx.huaPolicy.getSpendApprovalStatus(agent.session, req.callId!, image, timedOutToken!)).toBe('pending')
    // Delayed original grant arrives after status reconciliation -> MUST fail and leave request answerable.
    expect(ctx.huaPolicy.requestSessionGrant(agent.session, req.callId!, image, timedOutToken!)).toBe(false)
    expect(req.signal?.aborted).toBe(false)
    return 'allowed-once'
  })
  const timedOutGrantResult = await executeModelToolFixture(ctx, {
    agent, name: image, callId: timedOutGrantCallId, arguments: {}, signal: new AbortController().signal,
  })
  disposeTimedOutListener()
  expect(timedOutGrantResult.isError).toBe(false)
  expect(execute).toHaveBeenCalledTimes(2)
  expect(ctx.huaPolicy.evaluate(agent.session, image, quote).kind).toBe('require_approval')
  expect(ctx.huaPolicy.getSpendApprovalStatus(agent.session, timedOutGrantCallId, image)).toBe('allowed-once')

  // Case 3: failed session grant attempt leaves request answerable; fallback allowed-once must NOT grant session.
  const fallbackCallId = ToolCallId('session-grant-fallback-once')
  const disposeFallbackListener = ctx.on('approval/request', async (req) => {
    const token = ctx.huaPolicy.claimSessionGrantResponder(agent.session, req.callId!, image)
    expect(token).toBeTruthy()
    expect(ctx.huaPolicy.requestSessionGrant(agent.session, req.callId!, 'wrong_tool', token!)).toBe(false)
    expect(ctx.huaPolicy.getSpendApprovalStatus(agent.session, req.callId!, image)).toBe('pending')
    return 'allowed-once'
  })
  const fallbackResult = await executeModelToolFixture(ctx, {
    agent, name: image, callId: fallbackCallId, arguments: {}, signal: new AbortController().signal,
  })
  disposeFallbackListener()
  expect(fallbackResult.isError).toBe(false)
  expect(execute).toHaveBeenCalledTimes(3)
  expect(ctx.huaPolicy.evaluate(agent.session, image, quote).kind).toBe('require_approval')

  // Case 4: session grant accepted, but appending hua/approval result throws -> must NOT grant session.
  const appendFailCallId = ToolCallId('session-grant-append-fail')
  const originalAppend = agent.session.append.bind(agent.session)
  const appendSpy = vi.spyOn(agent.session, 'append').mockImplementation(((...args: Parameters<typeof agent.session.append>) => {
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
  let appendFailSignal: AbortSignal | undefined
  const disposeAppendFailListener = ctx.on('approval/request', async (req) => {
    appendFailSignal = req.signal
    const token = ctx.huaPolicy.claimSessionGrantResponder(agent.session, req.callId!, image)
    expect(token).toBeTruthy()
    expect(ctx.huaPolicy.requestSessionGrant(agent.session, req.callId!, image, token!)).toBe(true)
    return new Promise(() => {})
  })
  await expect(ctx.huaSpendPolicy.approve({
    agent,
    name: image,
    callId: appendFailCallId,
    arguments: {},
    signal: new AbortController().signal,
  } as never, quote)).rejects.toThrow('simulated session append failure')
  disposeAppendFailListener()
  appendSpy.mockRestore()
  expect(appendFailSignal?.aborted).toBe(true)
  expect(ctx.huaPolicy.evaluate(agent.session, image, quote).kind).toBe('require_approval')
  expect(ctx.huaPolicy.getSpendApprovalStatus(agent.session, appendFailCallId, image)).toBe('unknown')

  // Case 5: session grant atomically settles request, aborts downstream interaction signal, appends allowed-session, and commits grant.
  const acceptedCallId = ToolCallId('session-grant-accepted')
  let acceptedSignal: AbortSignal | undefined
  const disposeAcceptListener = ctx.on('approval/request', async (req) => {
    acceptedSignal = req.signal
    const token = ctx.huaPolicy.claimSessionGrantResponder(agent.session, req.callId!, image)
    expect(token).toBeTruthy()
    expect(ctx.huaPolicy.requestSessionGrant(agent.session, req.callId!, image, token!)).toBe(true)
    // Duplicate grant attempt after atomic settlement must be rejected.
    expect(ctx.huaPolicy.requestSessionGrant(agent.session, req.callId!, image, token!)).toBe(false)
    return new Promise(() => {})
  })
  const acceptedResult = await executeModelToolFixture(ctx, {
    agent, name: image, callId: acceptedCallId, arguments: {}, signal: new AbortController().signal,
  })
  disposeAcceptListener()
  expect(acceptedResult.isError).toBe(false)
  expect(acceptedSignal?.aborted).toBe(true)
  expect(execute).toHaveBeenCalledTimes(4)
  expect(ctx.huaPolicy.evaluate(agent.session, image, quote).kind).toBe('allow')
  expect(ctx.huaPolicy.requestSessionGrant(agent.session, acceptedCallId, image, 'any-token')).toBe(false)
  expect(ctx.huaPolicy.getSpendApprovalStatus(agent.session, acceptedCallId, image)).toBe('allowed-session')

  const approvalEvents = (await agent.session.readEvents())
    .filter(event => event.type === 'hua/approval')
    .map(event => event.data)
  expect(approvalEvents.filter(event => event.callId === cancelCallId && event.stage === 'result')).toEqual([
    expect.objectContaining({ callId: cancelCallId, stage: 'result', userConclusion: 'cancelled' }),
  ])
  expect(approvalEvents.filter(event => event.callId === delegatedCallId && event.stage === 'result')).toEqual([
    expect.objectContaining({ callId: delegatedCallId, stage: 'result', userConclusion: 'allowed-once' }),
  ])
  expect(approvalEvents.filter(event => event.callId === delegatedRejectCallId && event.stage === 'result')).toEqual([
    expect.objectContaining({ callId: delegatedRejectCallId, stage: 'result', userConclusion: 'rejected' }),
  ])
  expect(approvalEvents.filter(event => event.callId === timedOutGrantCallId && event.stage === 'result')).toEqual([
    expect.objectContaining({ callId: timedOutGrantCallId, stage: 'result', userConclusion: 'allowed-once' }),
  ])
  expect(approvalEvents.filter(event => event.callId === fallbackCallId && event.stage === 'result')).toEqual([
    expect.objectContaining({ callId: fallbackCallId, stage: 'result', userConclusion: 'allowed-once' }),
  ])
  expect(approvalEvents.filter(event => event.callId === appendFailCallId && event.stage === 'result')).toEqual([])
  expect(approvalEvents.filter(event => event.callId === acceptedCallId && event.stage === 'result')).toEqual([
    expect.objectContaining({ callId: acceptedCallId, stage: 'result', userConclusion: 'allowed-session' }),
  ])
})
