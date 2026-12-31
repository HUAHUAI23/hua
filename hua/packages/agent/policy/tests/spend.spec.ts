import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import type {} from '@hua/usage'
import { assert, expect, it, onTestFinished, vi } from 'vitest'
import { recordings } from '../../../../evals/recordings.ts'
import { Playback, replay } from '../../../../evals/run.ts'
import { host, route, useCloudQuotes } from '../../presets/tests/host.ts'

async function imageHost(options?: Parameters<typeof host>[0]) {
  const { ctx, open, create, attachJob } = await host(options)
  const agent = await open('spend')
  const { id: canvasId } = ctx.canvas.create({ title: '审批测试' })
  ctx.canvas.bindSession(canvasId, agent.session.id)
  const person = { author: 'person', clientId: 'test' } as const
  const [model] = ctx.generation.models.list('image')
  assert.isDefined(model)
  const { created } = ctx.canvas.apply(canvasId, [{
    op: 'add_node', tempId: 'image', node: {
      nodeType: 'image_generation', title: '生图', prompt: '画一只猫', model: model.key,
      params: { quality: 'high', size: '1024x1024' },
    },
  }], person)
  const nodeId = created.image
  assert.isDefined(nodeId)
  const invoke = (id: string) => executeModelToolFixture(ctx, {
    name: 'generate_image', agent, callId: ToolCallId(id), arguments: { nodeId }, signal: new AbortController().signal,
  })
  return { ctx, agent, create, attachJob, canvasId, nodeId, invoke, person }
}

it.each([
  ['unanswered', 'HUA_SPEND_NOT_APPROVED'],
  ['rejected', 'HUA_POLICY_APPROVAL_DENIED'],
  ['over budget', 'HUA_POLICY_BUDGET_EXCEEDED'],
  ['estimate failed', 'HUA_SPEND_NOT_APPROVED'],
  ['no policy', 'HUA_SPEND_NOT_APPROVED'],
] as const)('creates no image task with a valid node and %s', async (scenario, code) => {
  const { ctx, agent, create, attachJob, nodeId } = await imageHost({
    ...scenario === 'no policy' ? { missing: 'policy' } : {},
    ...scenario === 'over budget' ? { sessionBudget: { USD: 0.1, CNY: 0 } } : {},
  })
  const request = vi.spyOn(ctx.approval, 'request')
  if (scenario === 'rejected') agent.ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>('rejected'))
  if (scenario === 'estimate failed') vi.spyOn(ctx.generation, 'estimate').mockImplementation(() => {
    throw new Error('private pricing failure')
  })
  const adapter = new Playback(recordings(nodeId, '', '').declined)
  ctx.llm.registerAdapter([route.provider], adapter)
  const { events, results } = await replay(agent, adapter)
  expect(events.find(event => event.type === 'tool/result')?.data.error?.code).toBe(code)
  expect(JSON.stringify(results)).not.toContain('private')
  expect(request).toHaveBeenCalledTimes(Number(scenario === 'unanswered' || scenario === 'rejected' || scenario === 'over budget'))
  expect(create).not.toHaveBeenCalled()
  expect(attachJob).not.toHaveBeenCalled()
})

it.each(['prompt', 'parsed config', 'price', 'source'])('requires fresh approval after changing %s', async change => {
  const { ctx, canvasId, nodeId, invoke, create, attachJob, person } = await imageHost()
  const request = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  request.mockImplementationOnce(async () => {
    expect(create).not.toHaveBeenCalled()
    if (change === 'prompt') {
      ctx.canvas.apply(canvasId, [{
        op: 'update_node', nodeId, patch: { nodeType: 'image_generation', prompt: '画一只狗' },
      }], person)
    }
    if (change === 'parsed config') {
      const validate = ctx.generation.validate.bind(ctx.generation)
      vi.spyOn(ctx.generation, 'validate').mockImplementation(draft => {
        const task = validate(draft)
        return { ...task, parsedConfig: { ...task.parsedConfig, prompt: '画一只狗' } }
      })
    }
    if (change === 'price') vi.spyOn(ctx.generation, 'estimate').mockReturnValue({ amount: 0.3, currency: 'USD', metrics: {} })
    if (change === 'source') useCloudQuotes(ctx)
    return 'allowed-once'
  })
  expect(await invoke('original')).toMatchObject({ error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } } })
  expect(request).toHaveBeenCalledOnce()
  expect(create).not.toHaveBeenCalled()
  expect(attachJob).not.toHaveBeenCalled()
  expect(await invoke('fresh')).toMatchObject({ isError: false })
  expect(request.mock.calls.map(([ask]) => ask.callId)).toEqual(['original', 'fresh'])
  expect(create).toHaveBeenCalledOnce()
  expect(attachJob).toHaveBeenCalledOnce()
  expect(create.mock.calls[0]?.[0].origin.initiator).toMatchObject({ callId: 'fresh' })
  if (change === 'prompt') expect(create.mock.calls[0]?.[0].draft.params?.prompt).toBe('画一只狗')
})

it.each(['allowed-once', 'rejected'] as const)('restores the complete %s audit without repeating interactions or tasks', async outcome => {
  const { ctx, agent, create, attachJob, nodeId } = await imageHost()
  const request = vi.spyOn(ctx.approval, 'request')
  agent.ctx.on('approval/request', () => Promise.resolve<ApprovalOutcome>(outcome))
  const corpus = recordings(nodeId, '', '')
  const approved = outcome === 'allowed-once'
  const adapter = new Playback(approved ? corpus.approved : corpus.declined)
  ctx.llm.registerAdapter([route.provider], adapter)
  const { events } = await replay(agent, adapter)
  const audit = (log: typeof events) => log.filter(event =>
    event.type === 'hua/approval' || event.type === 'approval/asked' || event.type === 'approval/decided')
  const before = audit(events)
  expect(before).toMatchObject([
    {
      type: 'hua/approval',
      data: {
        stage: 'request', callId: 'call-1', target: nodeId, quotaSource: 'byok', spec: { service: 'fake' },
        estimate: { amount: 0.167, currency: 'USD' }, sessionSpent: { amount: 0, currency: 'USD' },
      },
    },
    { type: 'approval/asked', data: { callId: 'call-1', toolName: 'generate_image' } },
    { type: 'approval/decided', data: { outcome } },
    {
      type: 'hua/approval',
      data: {
        stage: 'result', callId: 'call-1', userConclusion: outcome,
        sessionSpent: { amount: 0, currency: 'USD' },
      },
    },
  ])
  expect(JSON.stringify(before)).not.toContain('画一只猫')
  const data = await ctx.sessionData.create(SessionId('restored'), { agentPreset: 'hua-general' }, { seed: structuredClone(events) })
  const { agent: restored } = await ctx.agents.createFromData(data, {
    mode: 'restore',
    setup: async scoped => { await ctx.agentPresets.mount(scoped, 'hua-general') },
  })
  await restored.whenIdle()
  expect(audit(await restored.session.readEvents())).toEqual(before)
  expect(restored.session.deriveMessages()).toEqual(agent.session.deriveMessages())
  expect(request).toHaveBeenCalledOnce()
  expect(create).toHaveBeenCalledTimes(Number(approved))
  expect(attachJob).toHaveBeenCalledTimes(Number(approved))
})

it('direct mode keeps the original account but does not compare changing cloud prices', async () => {
  const { ctx, agent, invoke, create } = await imageHost()
  const { quoter, terms } = useCloudQuotes(ctx)
  ctx.huaPolicy.setDirect(agent.session, true)
  const request = vi.spyOn(ctx.approval, 'request')
  const provide = quoter.getMockImplementation()!
  quoter.mockImplementation(async (input, signal) => {
    terms.amount += 10
    terms.validMs = -1
    terms.priceVersion = String(terms.amount)
    return provide(input, signal)
  })
  expect(await invoke('direct')).toMatchObject({ isError: false })
  expect(request).not.toHaveBeenCalled()
  expect(create).toHaveBeenCalledOnce()
  expect(create.mock.calls[0]?.[0].quote).toMatchObject({ direct: true, cloud: { accountId: 'account-1' } })
})

it.each([25, 26, 100, 101])('replaces a direct cloud reservation of 25 with %i credits at dispatch', async amount => {
  const { ctx, agent, invoke, create } = await imageHost({ sessionBudget: { USD: 1, CNY: 1, HUA_CREDIT: 100 } })
  const { quoter, terms } = useCloudQuotes(ctx)
  ctx.huaPolicy.setDirect(agent.session, true)
  const request = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  const price = quoter.getMockImplementation()!
  quoter.mockImplementationOnce(async (...args) => {
    const first = await price(...args)
    terms.amount = amount
    terms.priceVersion = '4'
    return first
  })
  const result = await invoke('budgeted')
  if (amount > 100) {
    expect(result).toMatchObject({ isError: true, error: { info: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } } })
    expect(request).toHaveBeenCalledOnce()
    expect(request.mock.calls[0]?.[0].reason).toContain('101 HUA_CREDIT')
    expect(create).not.toHaveBeenCalled()
  } else {
    expect(result.isError).toBe(false)
    expect(request).not.toHaveBeenCalled()
    expect(create).toHaveBeenCalledOnce()
    expect(create.mock.calls[0]?.[0].quote).toMatchObject({ direct: true, amount, cloud: { priceVersion: '4' } })
  }
})

it('shows the cloud source, model, submitted specification and price together and audits the quote without the account', async () => {
  const { ctx, agent, invoke, create, nodeId } = await imageHost()
  useCloudQuotes(ctx)
  const request = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  expect(await invoke('cloud')).toMatchObject({ isError: false })
  const [model] = ctx.generation.models.list('image')
  expect(request.mock.calls[0]?.[0].reason).toBe(
    `generate_image，目标 ${nodeId}（数量 1），模型 ${model?.displayName}，规格 size=1024x1024、quality=high，估算 25 HUA_CREDIT，本会话已用 0 HUA_CREDIT，额度来源：cloud。`)
  const audit = (await agent.session.readEvents()).filter(event => event.type === 'hua/approval')
  expect(audit.map(event => event.data)).toMatchObject(['request', 'result'].map(stage => ({
    stage, quotaSource: 'cloud', spec: { size: '1024x1024', quality: 'high' }, estimate: { amount: 25, currency: 'HUA_CREDIT' },
    quote: { priceVersion: '3' },
  })))
  expect(audit[0]?.data.quote?.expiresAt).toBeGreaterThan(Date.now())
  expect(JSON.stringify(audit)).not.toMatch(/account-1|api\.example\.test|画一只猫/)
  expect(create.mock.calls[0]?.[0]).toMatchObject({ source: 'cloud', quote: { amount: 25, cloud: { accountId: 'account-1' } } })
})

it.each([25, 24])('accepts one approval after five minutes at a refreshed price of %i credits', async amount => {
  const { ctx, invoke, create } = await imageHost()
  const { terms } = useCloudQuotes(ctx)
  const later = Date.now() + 300_000
  const request = vi.spyOn(ctx.approval, 'request').mockImplementation(async () => {
    terms.amount = amount
    vi.spyOn(Date, 'now').mockReturnValue(later)
    return 'allowed-once'
  })
  onTestFinished(() => { vi.restoreAllMocks() })
  expect(await invoke('delayed')).toMatchObject({ isError: false })
  expect(request).toHaveBeenCalledOnce()
  expect(create).toHaveBeenCalledOnce()
  expect(create.mock.calls[0]?.[0].quote?.amount).toBe(25)
  if (amount === 25) expect(create.mock.calls[0]?.[0].quote?.cloud?.expiresAt).toBe(later + terms.validMs)
})

it.each(['account', 'environment', 'price version', 'amount', 'specification'])(
  'requires a new cloud approval after the %s changes while waiting', async change => {
    const { ctx, invoke, create, canvasId, nodeId, person } = await imageHost()
    const { terms } = useCloudQuotes(ctx)
    const request = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
    request.mockImplementationOnce(async () => {
      if (change === 'account') terms.accountId = 'account-2'
      if (change === 'environment') terms.environment = 'https://other.example.test'
      if (change === 'price version') terms.priceVersion = '4'
      if (change === 'amount') terms.amount = 26
      if (change === 'specification') {
        ctx.canvas.apply(canvasId, [{
          op: 'update_node', nodeId, patch: { nodeType: 'image_generation', params: { quality: 'low', size: '1024x1024' } },
        }], person)
      }
      return 'allowed-once'
    })
    onTestFinished(() => { vi.restoreAllMocks() })
    expect(await invoke('original')).toMatchObject({ error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } } })
    expect(create).not.toHaveBeenCalled()
    expect(await invoke('fresh')).toMatchObject({ isError: false })
    expect(request.mock.calls.map(([ask]) => ask.callId)).toEqual(['original', 'fresh'])
    expect(create).toHaveBeenCalledOnce()
  },
)

it('denies a cloud call that exceeds the credit budget without using the CNY allowance', async () => {
  const { ctx, invoke, create } = await imageHost({ sessionBudget: { USD: 100, CNY: 100, HUA_CREDIT: 24 } })
  useCloudQuotes(ctx)
  expect(await invoke('cloud')).toMatchObject({ error: { info: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } } })
  expect(create).not.toHaveBeenCalled()
})

it('rechecks the session budget against the approved ceiling when a delayed quote is temporarily discounted', async () => {
  const { ctx, invoke, create } = await imageHost({ sessionBudget: { USD: 100, CNY: 100, HUA_CREDIT: 25 } })
  const { terms } = useCloudQuotes(ctx)
  vi.spyOn(ctx.approval, 'request').mockImplementation(async () => {
    terms.amount = 24
    vi.spyOn(ctx.huaUsage, 'summary').mockReturnValue({
      groups: [{ currency: 'HUA_CREDIT', metric: 'image', quantity: 1, costRef: 1, calls: 1, byModel: [] }],
    })
    return 'allowed-once'
  })
  onTestFinished(() => { vi.restoreAllMocks() })
  expect(await invoke('discounted')).toMatchObject({ error: { info: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } } })
  expect(create).not.toHaveBeenCalled()
})

it('切换操作画布不改变原报价、审批记录和派发目标', async () => {
  const { ctx, agent, create, canvasId, invoke } = await imageHost()
  const other = ctx.canvas.create({ title: '另一张画布' })
  const request = vi.spyOn(ctx.approval, 'request').mockImplementationOnce(() => {
    ctx.canvasSelection.select(ctx.canvas, agent.session, other.id, 'open')
    return Promise.resolve('allowed-once')
  })
  expect(await invoke('quoted')).toMatchObject({ isError: false, meta: { canvasId } })
  expect(request).toHaveBeenCalledOnce()
  expect(create.mock.calls[0]?.[0].origin).toMatchObject({ canvasId, initiator: { sessionId: agent.session.id } })
  expect(ctx.canvasSelection.current(ctx.canvas, agent.session)).toBe(other.id)
  const audit = (await agent.session.readEvents()).filter(event => event.type === 'hua/approval')
  expect(audit.map(event => event.data.canvasId)).toEqual([canvasId, canvasId])
})
