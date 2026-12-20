import { ReadableStream } from 'node:stream/web'
import type { PresetDefinition } from '@deepseek-ai/dsh-agent-preset-registry'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { openAIImageSpec } from '@hua/generation-openai-images'
import { recordUsage } from '@hua/usage'
import { newProjectId } from '@hua/ids'
import { assert, expect, it, vi } from 'vitest'
import { Playback, replay } from '../../../../evals/run.ts'
import { directorDefinition, directorId, presetId } from '../src/index.ts'
import { generalConfig, host, route } from './host.ts'

async function setup(options: Parameters<typeof host>[0] = {}) {
  const env = await host({ director: true, ...options })
  const { ctx, open } = env
  const agent = await open('director', directorId)
  const { id } = ctx.canvas.create({ title: '分镜' })
  ctx.canvas.bindSession(id, agent.session.id)
  const person = { author: 'person', clientId: 'director-test' } as const
  const { created: { a, b } } = ctx.canvas.apply(id, ['a', 'b'].map(tempId => ({
    op: 'add_node', tempId, node: {
      nodeType: 'image_generation', title: tempId, prompt: '猫', model: openAIImageSpec.key,
    },
  })), person)
  assert.isDefined(a)
  assert.isDefined(b)
  const invoke = (name: string, args: object, callId = name) => executeModelToolFixture(ctx, {
    agent, name, callId: ToolCallId(callId), arguments: args, signal: new AbortController().signal,
  })
  const tools = () => ctx.tools.getAll(agent).map(tool => tool.name)
  return { ...env, agent, invoke, tools, a, b, id, person }
}

it('rejects extra modules and refuses binding when conditional tools did not register', async () => {
  const rows: PresetDefinition['plugins'] = generalConfig.directorPlugins
  expect(() => directorDefinition([...rows, { id: 'extra', name: '@deepseek-ai/dsh-tool-shell' }])).toThrow('unexpected plugin')
  expect(() => directorDefinition(rows.filter(row => row.name !== '@hua/tool-compose'))).toThrow('@hua/tool-compose')
  const { ctx, open } = await host()
  const agent = await open('general')
  await expect(ctx.agentPresets.select(agent, directorId)).rejects.toThrow('huaDirectorTools')
  expect(ctx.agentPresets.composedPreset(agent.ctx)).toBe(presetId)
  expect(ctx.tools.get('todo_write', agent)).toBeDefined()
})

it('filters late registrations, shadow definitions and user-denied tools even for direct calls', async () => {
  const { ctx, agent, tools, invoke, id, a, open } = await setup()
  const general = await open('general')
  const template = ctx.tools.get('todo_write', general)!
  const execute = vi.fn(template.execute.bind(template))
  ctx.tools.register({ ...template, name: 'shell', execute })
  agent.ctx.tools.register({ ...template, name: 'canvas_read', execute })
  agent.ctx.tools.register({ ...template, name: 'web_fetch', execute })
  agent.ctx.tools.restrict({ deny: ['asset_read', 'chain_run'] })
  expect(tools()).toContain('chain_compile')
  expect(ctx.tools.get('asset_read', await open('another', directorId))).toBeDefined()
  expect(ctx.tools.get('shell', general)).toBeDefined()
  const before = ctx.canvas.read(id)
  for (const name of ['shell', 'web_fetch', 'canvas_read', 'asset_read', 'chain_run', 'canvas_remove_nodes',
    'reference_analyze', 'todo_write', 'run_code', 'read_file', 'delegate']) {
    expect(tools()).not.toContain(name)
    expect(ctx.tools.get(name, agent)).toBeUndefined()
    expect((await invoke(name, { nodeIds: [a] })).isError).toBe(true)
  }
  expect(execute).not.toHaveBeenCalled()
  expect(ctx.canvas.read(id)).toEqual(before)
  ctx.provide('playbooks', { read: vi.fn() })
  await ctx.fiber.await()
  expect(tools().filter(name => name.startsWith('playbook_'))).toEqual(['playbook_read', 'playbook_handoff'])
  expect(ctx.tools.get('playbook_publish', general)).toBeDefined()
})

it('restricts read-only planning in the model request and at dispatch', async () => {
  const { ctx, agent, tools, invoke, id, a, create, start } = await setup({ autonomy: 'read_only' })
  expect(tools()).toEqual([
    'skill', 'canvas_read', 'media_view', 'asset_list', 'asset_read', 'doc_list', 'doc_read',
    'chain_list', 'chain_read', 'flow_status', 'task_status', 'compose_status',
  ])
  const before = ctx.canvas.read(id)
  const write = { nodes: [{ title: '备注', text: '改写' }] }
  const adapter = new Playback({
    prompt: '只读查看画布', replies: [
      { name: 'canvas_read', args: {} }, { name: 'canvas_add_nodes', args: write }, '只读规划，未更改画布。',
    ], tools: ['canvas_read', 'canvas_add_nodes'], errors: [1],
  })
  const dispose = ctx.llm.registerAdapter([route.provider], adapter)
  const result = await replay(agent, adapter)
  dispose()
  expect(result.errors).toEqual([1])
  expect(adapter.requests[0]?.tools?.map(tool => tool.name).sort()).toEqual(tools().sort())
  for (const name of ['doc_save', 'task_cancel', 'compose_final_cut', 'chain_compile', 'generate_image', 'flow_run']) {
    expect((await invoke(name, { nodeId: a })).isError).toBe(true)
  }
  expect(ctx.canvas.read(id)).toEqual(before)
  expect(create).not.toHaveBeenCalled()
  expect(start).not.toHaveBeenCalled()
})

async function mediaSetup(autonomy: 'read_only' | 'ask_every_time') {
  const { ctx, open } = await host({ director: true, autonomy })
  const agent = await open('director-media', directorId)
  const projectId = newProjectId()
  const otherProjectId = newProjectId()
  const other = ctx.canvas.create({ title: '乙', projectId: otherProjectId })
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const { id: mediaId } = await ctx.mediaStore.importStream(ReadableStream.from([bytes]), { purpose: 'upload' })
  const person = { author: 'person', clientId: 'media' } as const
  const upload = (id: typeof other.id) => ctx.canvas.apply(id, [{
    op: 'add_node', node: {
      nodeType: 'local_upload', title: '图片', media: { mediaObjectId: mediaId, kind: 'image', mimeType: 'image/png' },
    },
  }], person)
  upload(other.id)
  expect(ctx.mediaStore.projectAccess(otherProjectId, mediaId)).toBe(true)
  expect(ctx.mediaStore.projectAccess(projectId, mediaId)).toBe(false)
  ctx.llm.registerAdapter([route.provider], new Playback({ prompt: '查看图片', replies: [], tools: [], errors: [] }))
  const save = vi.spyOn(ctx.attachments, 'saveImages')
  const invoke = (callId: string, name: string, args: object) => executeModelToolFixture(ctx, {
    agent, name, callId: ToolCallId(callId), arguments: args, signal: new AbortController().signal,
  })
  const view = (callId: string) => invoke(callId, 'media_view', { mediaId })
  const attach = (callId: string, ref: string) => invoke(callId, 'asset_attach_image', { mediaId, ref })
  return { ctx, agent, projectId, mediaId, person, upload, save, view, attach }
}

const mediaDenied = { isError: true, error: { info: { code: 'HUA_DIRECTOR_MEDIA_DENIED' } } }

it('checks live project access before a read-only director can save media attachments', async () => {
  const { ctx, agent, projectId, person, upload, save, view } = await mediaSetup('read_only')
  const canvas = ctx.canvas.create({ title: '甲', projectId })
  ctx.canvas.bindSession(canvas.id, agent.session.id)
  expect(await view('foreign')).toMatchObject(mediaDenied)
  expect(save).not.toHaveBeenCalled()
  const shared = ctx.canvas.create({ title: '甲的素材', projectId })
  upload(shared.id)
  expect((await view('shared')).isError).toBe(false)
  ctx.canvas.undo(shared.id, person)
  expect(await view('revoked')).toMatchObject(mediaDenied)
  expect(save).toHaveBeenCalledOnce()
})

it('cannot grant project access by attaching a foreign image to a local asset', async () => {
  const { ctx, agent, projectId, mediaId, upload, attach } = await mediaSetup('ask_every_time')
  const canvas = ctx.canvas.create({ title: '甲', projectId })
  ctx.canvas.bindSession(canvas.id, agent.session.id)
  const asset = ctx.storyAssets.upsert({ kind: 'project', id: projectId }, { type: 'scene', name: '雨夜' }, { author: 'person' })
  expect(await attach('foreign', asset.refKey)).toMatchObject(mediaDenied)
  expect(ctx.storyAssets.get(asset.id).images).toEqual([])
  expect(ctx.mediaStore.projectAccess(projectId, mediaId)).toBe(false)
  upload(canvas.id)
  expect((await attach('shared', asset.refKey)).isError).toBe(false)
  expect(ctx.storyAssets.get(asset.id).images).toMatchObject([{ mediaId }])
})

it('requires a binding and accepts an explicit upload on the bound standalone canvas', async () => {
  const { ctx, agent, person, upload, save, view, attach } = await mediaSetup('ask_every_time')
  expect(await view('unbound')).toMatchObject(mediaDenied)
  const canvas = ctx.canvas.create({ title: '独立画布' })
  ctx.canvas.bindSession(canvas.id, agent.session.id)
  expect(await view('foreign')).toMatchObject(mediaDenied)
  expect(save).not.toHaveBeenCalled()
  upload(canvas.id)
  const asset = ctx.storyAssets.upsert({ kind: 'canvas', id: canvas.id }, { type: 'prop', name: '伞' }, { author: 'person' })
  expect((await attach('local', asset.refKey)).isError).toBe(false)
  ctx.canvas.undo(canvas.id, person)
  expect((await view('asset')).isError).toBe(false)
  expect(save).toHaveBeenCalledOnce()
})

it('quotes each single node, rejects batch arguments before approval and dispatches only the approved node', async () => {
  const { ctx, agent, invoke, a, b, id, person, create } = await setup()
  ctx.canvas.apply(id, [{ op: 'group', kind: 'flow_group', nodeIds: [a, b] }], person)
  const groupId = ctx.canvas.read(id).nodes.find(node => node.data.nodeType === 'flow_group')?.id
  assert.isDefined(groupId)
  expect(ctx.tools.get('flow_run', agent)?.parameters.properties).toEqual({ nodeId: { type: 'string' } })
  const ask = vi.fn<() => Promise<'allowed-once' | 'rejected'>>(async () => {
    expect(create).not.toHaveBeenCalled()
    return 'allowed-once' as const
  }).mockResolvedValueOnce('rejected')
  agent.ctx.on('approval/request', ask)
  agent.session.append('turn/start', { turn: 1 })
  expect((await invoke('flow_run', { groupId }, 'batch')).isError).toBe(true)
  expect((await invoke('flow_run', { groupId, nodeId: a }, 'mixed')).isError).toBe(true)
  expect(ask).not.toHaveBeenCalled()
  expect((await invoke('flow_run', { nodeId: a }, 'first')).isError).toBe(true)
  expect(create).not.toHaveBeenCalled()
  expect((await invoke('flow_run', { nodeId: b }, 'second')).isError).toBe(false)
  expect(ask).toHaveBeenCalledTimes(2)
  const events = await agent.session.readEvents()
  expect(events.filter(event => event.type === 'hua/approval' && event.data.stage === 'request')
    .map(event => event.data)).toMatchObject([
    { target: a, estimate: { amount: 0.042, currency: 'USD' } },
    { target: b, estimate: { amount: 0.042, currency: 'USD' } },
  ])
  expect(create).toHaveBeenCalledOnce()
  expect(create.mock.calls[0]?.[0].origin).toMatchObject({ nodeId: b })
})

it('does not spend on a session grant, revoked tool or missing policy', async () => {
  const { ctx, agent, invoke, a, b, create } = await setup()
  agent.session.append('turn/start', { turn: 1 })
  ctx.huaPolicy.grant(agent.session, 'generate_image')
  const ask = vi.fn(async () => {
    agent.ctx.tools.restrict({ deny: ['generate_image'] })
    return 'allowed-once' as const
  })
  agent.ctx.on('approval/request', ask)
  expect((await invoke('generate_image', { nodeId: a }, 'grant')).isError).toBe(true)
  expect(ask).not.toHaveBeenCalled()
  ctx.huaPolicy.revoke(agent.session, 'generate_image')
  expect((await invoke('generate_image', { nodeId: b }, 'revoked')).isError).toBe(true)
  expect(ask).toHaveBeenCalledOnce()
  expect(create).not.toHaveBeenCalled()
  const missing = await setup({ missing: 'policy' })
  expect(await missing.invoke('generate_image', { nodeId: missing.a })).toMatchObject({
    isError: true, error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } },
  })
  expect(missing.create).not.toHaveBeenCalled()
})

it('refuses an edited target at the same price after the approval prompt', async () => {
  const { ctx, agent, id, a, person, create } = await setup()
  agent.ctx.on('approval/request', async () => {
    ctx.canvas.apply(id, [{ op: 'update_node', nodeId: a, patch: { nodeType: 'image_generation', prompt: '海边' } }], person)
    return 'allowed-once' as const
  })
  const adapter = new Playback({
    prompt: '按当前提示词生成图片', replies: [
      { name: 'generate_image', args: { nodeId: a } }, '提示词已变更，请重新确认。',
    ], tools: ['generate_image'], errors: [0],
  })
  const dispose = ctx.llm.registerAdapter([route.provider], adapter)
  const { events } = await replay(agent, adapter)
  dispose()
  expect(events.filter(event => event.type === 'approval/asked')).toHaveLength(1)
  expect(events.find(event => event.type === 'tool/result')?.data.error?.code).toBe('HUA_SPEND_NOT_APPROVED')
  expect(create).not.toHaveBeenCalled()
})

it('stops over-budget director calls without opening an approval or a job', async () => {
  const { agent, invoke, a, create, start } = await setup({ sessionBudget: { USD: 0, CNY: 0 } })
  agent.session.append('turn/start', { turn: 1 })
  expect(await invoke('generate_image', { nodeId: a })).toMatchObject({
    isError: true, error: { info: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } },
  })
  expect((await agent.session.readEvents()).some(event => event.type === 'approval/asked')).toBe(false)
  expect(create).not.toHaveBeenCalled()
  expect(start).not.toHaveBeenCalled()
})

it('limits a gateway session approval to the current quoted action', async () => {
  const { agent, invoke, a, b, create } = await setup()
  agent.session.append('turn/start', { turn: 1 })
  // 与 POL 的网关协议一致，扩展值在进入 Harness 的审批结果前归一。
  const answer = vi.fn<() => Promise<ApprovalOutcome>>().mockResolvedValueOnce('allowed-session' as ApprovalOutcome)
    .mockResolvedValueOnce('rejected')
  agent.ctx.on('approval/request', answer)
  expect((await invoke('generate_image', { nodeId: a }, 'first')).isError).toBe(false)
  expect((await invoke('generate_image', { nodeId: b }, 'second')).isError).toBe(true)
  expect(answer).toHaveBeenCalledTimes(2)
  expect(create).toHaveBeenCalledOnce()
  const events = await agent.session.readEvents()
  expect(events.flatMap(event => event.type === 'hua/approval' && event.data.stage === 'result'
    ? [event.data.userConclusion] : [])).toEqual(['allowed-once', 'rejected'])
})

it.each([
  [0.043, 'allow'],
  [0.042, 'require_approval'],
  [0.041, 'require_approval'],
] as const)('checks the 0.042 USD quote against a %s USD automatic threshold', async (autoThreshold, decision) => {
  const { agent, a, invoke, create } = await setup({ autoThreshold, sessionBudget: { USD: 1, CNY: 0 } })
  agent.session.append('turn/start', { turn: 1 })
  const answer = Promise.withResolvers<'allowed-once'>()
  const ask = vi.fn(() => answer.promise)
  agent.ctx.on('approval/request', ask)
  const pending = invoke('generate_image', { nodeId: a })
  if (decision === 'require_approval') {
    await vi.waitFor(() => { expect(ask).toHaveBeenCalledOnce() })
    expect(create).not.toHaveBeenCalled()
    answer.resolve('allowed-once')
    expect((await pending).isError).toBe(false)
    expect(create).toHaveBeenCalledOnce()
  } else {
    // 当前导演只开放逐次确认。即便通用 POL 自动放行，也不能跳过本次确认。
    expect(await pending).toMatchObject({ isError: true, error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } } })
    expect(ask).not.toHaveBeenCalled()
    expect(create).not.toHaveBeenCalled()
  }
  expect((await agent.session.readEvents()).flatMap(event => event.type === 'hua/approval' ? [event.data] : []))
    .toMatchObject(['request', 'result'].map(stage => ({
      stage, budgetDecision: decision, estimate: { currency: 'USD', amount: 0.042 }, sessionSpent: { amount: 0 },
    })))
})

it('requires a new decision after a price change with unchanged node input', async () => {
  const { ctx, agent, a, invoke, create } = await setup()
  agent.session.append('turn/start', { turn: 1 })
  const estimate = ctx.generation.estimate.bind(ctx.generation)
  const answer = vi.fn<() => Promise<ApprovalOutcome>>().mockImplementationOnce(async () => {
    vi.spyOn(ctx.generation, 'estimate').mockImplementation(input => ({ ...estimate(input), amount: 0.06 }))
    return 'allowed-once'
  }).mockResolvedValueOnce('rejected').mockResolvedValueOnce('allowed-once')
  agent.ctx.on('approval/request', answer)
  const generate = (call: string) => invoke('generate_image', { nodeId: a }, call)
  expect(await generate('old')).toMatchObject({ isError: true, error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } } })
  expect(create).not.toHaveBeenCalled()
  expect(await generate('declined')).toMatchObject({ isError: true, error: { info: { code: 'HUA_POLICY_APPROVAL_DENIED' } } })
  expect(create).not.toHaveBeenCalled()
  expect((await generate('new')).isError).toBe(false)
  expect(answer).toHaveBeenCalledTimes(3)
  expect(create).toHaveBeenCalledOnce()
  expect(create.mock.results[0]?.value).toMatchObject({ estimate: { amount: 0.06 }, origin: { initiator: { callId: 'new' } } })
  expect((await agent.session.readEvents()).flatMap(event => event.type === 'hua/approval' && event.data.stage === 'request'
    ? [[event.data.callId, event.data.target, event.data.estimate.amount]] : []))
    .toEqual([['old', a, 0.042], ['declined', a, 0.06], ['new', a, 0.06]])
})

async function concurrentApprovals(state: 'reserved' | 'settled' | 'in-flight') {
  const budget = 0.042
  const { ctx, agent, a, b, invoke, create } = await setup({ sessionBudget: { USD: budget, CNY: 0 } })
  agent.session.append('turn/start', { turn: 1 })
  const first = Promise.withResolvers<'allowed-once'>()
  const second = state === 'settled' ? Promise.withResolvers<'allowed-once'>() : first
  const ask = vi.fn(({ callId }: { callId?: string }) => callId === 'a' ? first.promise : second.promise)
  agent.ctx.on('approval/request', ask)
  if (state === 'reserved') {
    // POL 目前只核对已入账用量。用 fake 补上同一会话、同一币种的在途预留。
    let available = budget
    const approve = ctx.huaSpendPolicy.approve.bind(ctx.huaSpendPolicy)
    vi.spyOn(ctx.huaSpendPolicy, 'approve').mockImplementation(async (exec, quote) => {
      const decision = await approve(exec, quote)
      if (decision !== true) return decision
      if (quote.amount > available) return 'budget-exceeded'
      available -= quote.amount
      return true
    })
  }
  const pending = [invoke('generate_image', { nodeId: a }, 'a'), invoke('generate_image', { nodeId: b }, 'b')] as const
  await vi.waitFor(() => { expect(ask).toHaveBeenCalledTimes(2) })
  expect(create).not.toHaveBeenCalled()
  first.resolve('allowed-once')
  if (state === 'settled') {
    expect((await pending[0]).isError).toBe(false)
    recordUsage(ctx, {
      sessionId: agent.session.id, callRef: 'a', source: 'byok', modelKey: String(openAIImageSpec.key),
      metric: 'image', quantity: 1, currency: 'USD', costRef: budget, latencyMs: 1, outcome: 'succeeded',
    })
    second.resolve('allowed-once')
  }
  return { create, budget, results: await Promise.all(pending) }
}

it.each(['reserved', 'settled'] as const)('limits concurrent approvals to one task with the first charge %s', async state => {
  const { create, budget, results } = await concurrentApprovals(state)
  expect(results.filter(result => !result.isError)).toHaveLength(1)
  expect(results.find(result => result.isError)).toMatchObject({ error: { info: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } } })
  expect(create).toHaveBeenCalledOnce()
  expect(create.mock.results[0]?.value).toMatchObject({ estimate: { currency: 'USD', amount: budget } })
})

// #624：真实 POL 尚未预留在途费用，两次同时获批会创建两个任务。修复后移除 .fails。
it.fails('limits simultaneous approvals to one task under the real policy before settlement', async () => {
  const { create } = await concurrentApprovals('in-flight')
  expect(create).toHaveBeenCalledOnce()
})
