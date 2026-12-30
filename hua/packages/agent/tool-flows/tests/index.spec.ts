import { ReadableStream } from 'node:stream/web'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { FakeConnectionsService } from '@hua/connections'
import { GenerationError } from '@hua/generation'
import { FlowError } from '@hua/flows'
import { openAIImageSpec } from '@hua/generation-openai-images'
import { newConnectionId, newGenTaskId, newProjectId, newSlotItemId } from '@hua/ids'
import { volcengineSeedance20Spec, volcengineSeedreamProSpec } from '@hua/generation-volcengine-ark'
import { assert, expect, it, onTestFinished, vi } from 'vitest'
import { Playback, replay } from '../../../../evals/run.ts'
import { generatedOutput } from '../../presets/tests/generated-media.ts'
import { host, route, useCloudQuotes } from '../../presets/tests/host.ts'
import { planRun } from '../src/plan.ts'

const person = { author: 'person', clientId: 'canvas' } as const

async function setup(budget: number | null = 1, video = false) {
  const env = await host(budget === null ? {} : { sessionBudget: { USD: budget, CNY: video ? 5 : 0, HUA_CREDIT: 100 } })
  const { ctx, open } = env
  const agent = await open('flow')
  const projectId = newProjectId()
  const { id } = ctx.canvas.create({ title: '分镜', projectId })
  ctx.canvas.bindSession(id, agent.session.id)
  if (video) ctx.generation.models.register(volcengineSeedance20Spec)
  const generator = video
    ? { nodeType: 'video_generation', model: volcengineSeedance20Spec.key } as const
    : { nodeType: 'image_generation', model: openAIImageSpec.key } as const
  const { created: { a, b, note } } = ctx.canvas.apply(id, [
    { op: 'set_generation_default', kind: video ? 'video' : 'image', choice: { model: generator.model, params: {} } },
    { op: 'add_node', tempId: 'a', node: { ...generator, title: 'A', prompt: 'private-a' } },
    { op: 'add_node', tempId: 'b', node: { ...generator, title: 'B', prompt: 'private-b' } },
    { op: 'add_node', tempId: 'note', node: { nodeType: 'text', title: '备注', text: 'private-note' } },
  ], person)
  assert.isDefined(a)
  assert.isDefined(b)
  assert.isDefined(note)
  ctx.canvas.apply(id, [{ op: 'group', nodeIds: [a, b, note] }], person)
  const groupId = ctx.canvas.read(id).nodes.find(node => node.data.nodeType === 'node_group')?.id
  assert.isDefined(groupId)
  const run = vi.spyOn(ctx.flows, 'run')
  const invoke = (args: unknown, name = 'flow_run', caller = agent) => executeModelToolFixture(ctx, {
    agent: caller, name, arguments: args, callId: ToolCallId(name), signal: new AbortController().signal,
  })
  return { ...env, id, projectId, agent, a, b, note, groupId, run, invoke }
}

it('quotes each output without submitting, and requires a choice even in direct mode', async () => {
  const { ctx, id, agent, groupId, invoke, create, run } = await setup(null)
  ctx.huaPolicy.setDirect(agent.session, true)
  const ask = vi.spyOn(ctx.approval, 'request')
  const result = await invoke({ groupId }, 'estimate_generation')
  expect(result.isError).toBe(false)
  assert(typeof result.value === 'string')
  expect(JSON.parse(result.value)).toMatchObject({
    count: 2, items: [1, 2].map(() => ({ model: openAIImageSpec.displayName, resolution: '1024x1024', ratio: '1:1' })),
    estimate: { currency: 'USD' },
  })
  const { created: { draft } } = ctx.canvas.apply(id, [
    { op: 'set_generation_default', kind: 'image', choice: null },
    { op: 'add_node', tempId: 'draft', node: { nodeType: 'image_generation', title: '未选模型', prompt: '雨' } },
  ], person)
  expect((await invoke({ groupId }, 'estimate_generation')).isError).toBe(false)
  expect((await invoke({ nodeId: draft })).error?.message).toContain('canvas_set_default')
  expect(ask).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
})

it('never creates or selects a canvas for a failed estimate', async () => {
  const { ctx, open, invoke, a } = await setup()
  const empty = await open('without-canvas')
  const create = vi.spyOn(ctx.canvas, 'create')
  const select = vi.spyOn(ctx.canvasSelection, 'select')
  expect((await invoke({ nodeId: a }, 'estimate_generation', empty)).isError).toBe(true)
  expect(create).not.toHaveBeenCalled()
  expect(select).not.toHaveBeenCalled()
  expect(ctx.canvasSelection.current(ctx.canvas, empty.session)).toBeUndefined()
})

it.each(['estimate_generation', 'flow_run', 'run_downstream'])('checks the filled model before %s', async name => {
  const { ctx, id, invoke, run, create } = await setup()
  const { created: { draft } } = ctx.canvas.apply(id, [
    { op: 'set_generation_default', kind: 'image', choice: { model: volcengineSeedreamProSpec.key, params: {} } },
    { op: 'add_node', tempId: 'draft', node: { nodeType: 'image_generation', title: '无模型', prompt: '桥' } },
  ], person)
  const result = await invoke({ nodeId: draft }, name)
  expect(result.error?.message).toMatch(/image.*重新选择/)
  ctx.generation.models.register(volcengineSeedreamProSpec)
  vi.spyOn(ctx.connections, 'resolveSource').mockImplementation(() => {
    throw new GenerationError('offline', 'HUA_GEN_CONNECTION_MISSING')
  })
  const offline = await invoke({ nodeId: draft }, name)
  expect(offline.error?.message).toMatch(/image.*连接.*重新选择/)
  expect(run).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

it('checks all models before pricing any member of a group', async () => {
  const { ctx, id, b, groupId, invoke, create } = await setup()
  const remove = ctx.generation.models.register(volcengineSeedreamProSpec)
  ctx.canvas.apply(id, [{ op: 'update_node', nodeId: b, patch: { nodeType: 'image_generation', model: volcengineSeedreamProSpec.key } }], person)
  remove()
  const source = vi.spyOn(ctx.connections, 'resolveSource')
  const quote = vi.spyOn(ctx.generation, 'quote')
  const approve = vi.spyOn(ctx.approval, 'request')
  const result = await invoke({ groupId })
  expect(result.error?.message).toContain('重新启用插件')
  expect(source).not.toHaveBeenCalled()
  expect(quote).not.toHaveBeenCalled()
  expect(approve).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

it('rejects Seedance reference videos before approving the upstream generation', async () => {
  vi.stubEnv('HUA_MODEL_MODE', 'real')
  onTestFinished(() => { vi.unstubAllEnvs() })
  const { ctx, id, a, b, groupId, create, invoke } = await setup(0, true)
  ctx.canvas.apply(id, [{ op: 'connect', edge: { kind: 'media', source: a, target: b, targetSlot: 'referenceVideos' } }], person)
  const approve = vi.spyOn(ctx.approval, 'request')
  const result = await invoke({ groupId })
  expect(result.error?.message).toContain('公网 HTTPS')
  expect(approve).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

it('names the unfinished upstream outside the run before pricing or approval', async () => {
  const { ctx, id, a, b, groupId, create, invoke } = await setup(0)
  const { created: { outside } } = ctx.canvas.apply(id, [
    { op: 'add_node', tempId: 'outside', node: { nodeType: 'image_generation', model: openAIImageSpec.key, title: '港口设定', prompt: 'port' } },
  ], person)
  assert.isDefined(outside)
  ctx.canvas.apply(id, [
    { op: 'connect', edge: { kind: 'media', source: outside, target: a, targetSlot: 'inputImages' } },
    { op: 'connect', edge: { kind: 'media', source: a, target: b, targetSlot: 'inputImages' } },
  ], person)
  const quote = vi.spyOn(ctx.generation, 'quote')
  const approve = vi.spyOn(ctx.approval, 'request')
  const group = await invoke({ groupId })
  expect(group.error?.message).toContain(`「港口设定」（${outside}）`)
  // Leaving a member out of the run makes it an upstream outside the run.
  const partial = await invoke({ groupId, memberIds: [b] })
  expect(partial.error?.message).toContain(`「A」（${a}）`)
  expect(quote).not.toHaveBeenCalled()
  expect(approve).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

it('runs a direct group when one BYOK price is missing and becomes available before dispatch', async () => {
  const { ctx, agent, groupId, create, invoke } = await setup(null)
  ctx.huaPolicy.setDirect(agent.session, true)
  const ask = vi.spyOn(ctx.approval, 'request')
  vi.spyOn(ctx.generation, 'quote').mockResolvedValueOnce({ direct: true, amount: 0, currency: 'UNPRICED', metrics: {} })
  expect(await invoke({ groupId })).toMatchObject({ isError: false, meta: { estimate: { currency: 'UNPRICED' } } })
  expect(ask).not.toHaveBeenCalled()
  expect(create).toHaveBeenCalledTimes(2)
})

it.each([true, false])('records only the quoted media in both group approval events when rerunning the predecessor = %s', async rerun => {
  const { ctx, id, agent, a, b, groupId, invoke, create } = await setup(0, true)
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const { id: frame } = await ctx.mediaStore.importStream(ReadableStream.from([bytes]), { purpose: 'upload' })
  vi.spyOn(ctx.ffmpeg, 'probe').mockResolvedValue({ format: { duration: '1', format_name: 'mp4' }, streams: [{ codec_type: 'video', width: 40, height: 30 }] })
  const { id: previous } = await ctx.mediaStore.importStream(ReadableStream.from([Buffer.from('0000ftypmp42video')]), { purpose: 'generation_output' })
  const source = ctx.canvas.read(id).nodes.find(node => node.id === a)
  assert(source?.data.nodeType === 'video_generation')
  ctx.canvasYjs.transact(id, person, [{ kind: 'write_node', node: { ...source, data: {
    ...source.data,
    mediaSlots: { firstFrame: [{
      id: newSlotItemId(), order: 0, required: true, source: { type: 'media_object', mediaObjectId: frame },
    }] },
    mediaView: { versions: [{ taskId: newGenTaskId(), mediaIds: [previous] }] },
  } } }])
  ctx.canvas.apply(id, [{ op: 'connect', edge: { kind: 'continuation', source: a, target: b } }], person)
  vi.spyOn(ctx.approval, 'request').mockResolvedValue('rejected')
  await invoke({ groupId, memberIds: rerun ? [a, b] : [b] })
  const events = (await agent.session.readEvents()).filter(event => event.type === 'hua/approval')
  expect(events.map(event => event.data.stage)).toEqual(['request', 'result'])
  for (const { data } of events) {
    expect(data.targets?.nodes).toMatchObject(rerun ? [
      { nodeId: a, name: 'A', video: true, thumbnail: { mediaId: frame, video: false } },
      { nodeId: b, name: 'B', video: true },
    ] : [{ nodeId: b, name: 'B', video: true, thumbnail: { mediaId: previous, video: true } }])
  }
  expect(create).not.toHaveBeenCalled()
})

it('approves one group quote, runs the same DAG as the canvas and reports each member without resubmitting', async () => {
  const { ctx, id, agent, a, b, groupId, create, run, invoke, jobs, start } = await setup(0, true)
  expect(ctx.huaTools.get('flow_run', agent)).toMatchObject({ sideEffect: 'spend', kind: 'job' })
  expect(ctx.huaTools.get('check_task', agent)).toMatchObject({ sideEffect: 'read', kind: 'instant' })
  ctx.canvas.apply(id, [{ op: 'connect', edge: { kind: 'continuation', source: a, target: b } }], person)
  const approve = vi.fn(async () => 'allowed-once' as const)
  vi.spyOn(ctx.approval, 'request').mockImplementation(approve)
  const result = await invoke({ groupId })
  expect(result).toMatchObject({
    isError: false,
    meta: {
      schema: 'hua.flow.run.v1', version: 1, canvasId: id, groupId, status: 'running',
      nodeCount: 2, estimate: { amount: 5, currency: 'CNY' }, jobId: 'hua-flow-0',
    },
  })
  expect(JSON.stringify(result)).not.toContain('private-')
  expect(approve).toHaveBeenCalledOnce()
  expect(approve).toHaveBeenCalledBefore(start)
  const approvals = (await agent.session.readEvents()).filter(event => event.type === 'hua/approval')
  const targets = { canvasId: id, title: '分镜', nodes: [{ nodeId: a, name: 'A' }, { nodeId: b, name: 'B' }] }
  expect(approvals.map(event => event.data)).toMatchObject([
    { stage: 'request', target: groupId, targets }, { stage: 'result', target: groupId, targets },
  ])
  expect(run).toHaveBeenCalledExactlyOnceWith(id, { groupId }, {
    author: 'agent', sessionId: agent.session.id, callId: 'flow_run',
  }, { estimates: new Map([[a, expect.objectContaining({ currency: 'CNY' })], [b, expect.objectContaining({ currency: 'CNY' })]]) })
  const runId = ctx.flows.nodeState(id, a)!.runId
  expect(result).toMatchObject({ value: { runId }, meta: { runId } })
  const { nodes } = ctx.flows.status(runId)
  expect(nodes).toMatchObject([{ nodeId: a, status: 'running' }, { nodeId: b, status: 'queued' }])
  expect(await invoke({ taskId: runId }, 'check_task')).toMatchObject({
    isError: false, value: { taskId: runId, groupId, status: 'running', progress: { completed: 0, total: 2 }, nodes: nodes.map(({ nodeId, status }) => ({ nodeId, status })) },
  })
  // 夹具的已绑定任务没有 SQLite 记录，只剩等待上游的第二个成员占用 2.5 CNY。
  const decision = (amount: number) => ctx.huaPolicy.evaluate(agent.session, 'flow_run', {
    amount, currency: 'CNY', metrics: {},
  }).kind
  expect(decision(2.5)).toBe('require_approval')
  expect(decision(2.51)).toBe('deny_budget')
  expect(create).toHaveBeenCalledOnce()
  const submission = create.mock.results[0]
  const task = submission?.type === 'return' ? submission.value : undefined
  assert.isDefined(task)
  ctx.emit('hua/task/settled', { ...task, status: 'failed', errorDetail: 'private-provider' })
  await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'failed' })
  const failed = await invoke({ taskId: runId }, 'check_task')
  expect(failed).toMatchObject({ value: { status: 'failed', nodes: [
    { nodeId: a, status: 'failed', genTaskId: task.id }, { nodeId: b, status: 'skipped', errorCode: 'HUA_FLOW_UPSTREAM_FAILED' },
  ] } })
  expect(decision(5)).toBe('require_approval')
  expect(JSON.stringify(failed)).not.toContain('private-')
  expect(approve).toHaveBeenCalledOnce()
  expect((await invoke({ groupId })).isError).toBe(true)
  expect(run).toHaveBeenCalledOnce()
  expect(approve).toHaveBeenCalledOnce()
  const ui = ctx.flows.run(id, { groupId }, person)
  const cancel = vi.spyOn(ctx.flows, 'cancel').mockResolvedValue()
  expect(await invoke({}, 'list_tasks')).toMatchObject({ value: { items: [
    { taskId: ui.id, kind: 'flow', nodes: [{ nodeId: a, genTaskId: ctx.flows.nodeState(id, a)?.genTaskId }, { nodeId: b }] },
  ] } })
  expect(await invoke({ taskId: ui.id }, 'cancel_task')).toMatchObject({ value: { taskId: ui.id, status: 'running' } })
  expect(cancel).toHaveBeenCalledExactlyOnceWith(ui.id)
  expect(create.mock.calls[1]![0].draft).toEqual(create.mock.calls[0]![0].draft)
})

it('hides another session’s runs across project canvases while keeping manual runs visible', async () => {
  const { ctx, open, id, projectId, a, b, invoke } = await setup()
  vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  const other = await open('other')
  const sibling = ctx.canvas.create({ title: '同项目', projectId })
  ctx.canvas.bindSession(sibling.id, other.session.id)
  expect(await invoke({ nodeId: a })).toMatchObject({ isError: false })
  const taskId = ctx.flows.nodeState(id, a)!.runId
  expect(await invoke({ scope: 'project' }, 'list_tasks', other)).toMatchObject({ value: { items: [] } })
  for (const tool of ['check_task', 'cancel_task']) {
    expect(await invoke({ taskId }, tool, other)).toMatchObject({ error: { info: { code: 'HUA_TASK_NOT_FOUND' } } })
  }
  expect(await invoke({ taskId }, 'check_task')).toMatchObject({ value: { taskId } })
  const manual = ctx.flows.run(id, { nodeId: b }, person)
  expect(await invoke({ taskId: manual.id }, 'check_task', other)).toMatchObject({ value: { taskId: manual.id } })
})

it('submits only the chosen node and restricts run reads to the bound canvas', async () => {
  const { ctx, id, agent, a, run, create, invoke, open } = await setup()
  agent.ctx.on('approval/request', async () => 'allowed-once' as const)
  const adapter = new Playback({
    prompt: '运行第一个节点。', replies: [{ name: 'flow_run', args: { nodeId: a } }],
    tools: ['flow_run'], errors: [],
  })
  const dispose = ctx.llm.registerAdapter([route.provider], adapter)
  const { events, errors } = await replay(agent, adapter)
  dispose()
  expect(errors).toEqual([])
  expect(events.find(event => event.type === 'approval/asked')?.data.reason).toContain('0.042 USD')
  expect(events.find(event => event.type === 'tool/result')?.data.meta).toMatchObject({
    schema: 'hua.flow.run.v1', nodeId: a, nodeCount: 1, estimate: { amount: 0.042 },
  })
  expect(run).toHaveBeenCalledExactlyOnceWith(id, { nodeId: a }, expect.objectContaining({ author: 'agent' }), {
    estimates: new Map([[a, expect.objectContaining({ amount: 0.042, currency: 'USD' })]]),
  })
  const runId = ctx.flows.nodeState(id, a)!.runId
  const other = await open('other')
  ctx.canvas.bindSession(ctx.canvas.create({ title: '另一个画布' }).id, other.session.id)
  const cancel = vi.spyOn(ctx.flows, 'cancel').mockResolvedValue()
  for (const tool of ['check_task', 'cancel_task']) {
    expect(await invoke({ taskId: runId }, tool, other)).toMatchObject({
      isError: true, error: { info: { code: 'HUA_TASK_NOT_FOUND' } },
    })
  }
  expect(cancel).not.toHaveBeenCalled()
  expect(await invoke({ taskId: runId }, 'cancel_task')).toMatchObject({
    isError: false, value: { kind: 'flow', taskId: runId, status: 'running' },
  })
  expect(cancel).toHaveBeenCalledExactlyOnceWith(runId)
  expect(create).toHaveBeenCalledOnce()
})

it.each(['budget', 'deny', 'edit', 'mixed', 'ambiguous', 'text'] as const)('blocks %s before creating a job or run', async scenario => {
  const { ctx, id, groupId, a, b, note, create, invoke, run, start } = await setup(scenario === 'budget' ? 0.08 : 1)
  const approve = vi.fn(async () => {
    if (scenario === 'edit') {
      ctx.canvas.apply(id, [{ op: 'update_node', nodeId: b, patch: { nodeType: 'image_generation', prompt: '同价新内容' } }], person)
    }
    return scenario === 'deny' ? 'rejected' as const : 'allowed-once' as const
  })
  vi.spyOn(ctx.approval, 'request').mockImplementation(approve)
  if (scenario === 'mixed') vi.spyOn(ctx.connections, 'resolveSource').mockReturnValueOnce('cloud')
  const result = await invoke(scenario === 'ambiguous' ? { nodeId: a, groupId } : scenario === 'text' ? { nodeId: note } : { groupId })
  expect(result.isError).toBe(true)
  if (scenario === 'budget') expect(result).toMatchObject({ error: { info: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } } })
  expect(approve).toHaveBeenCalledTimes(scenario === 'deny' || scenario === 'edit' || scenario === 'budget' ? 1 : 0)
  expect(start).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

it('forwards explicit cancellation once and leaves a detached flow running on owner teardown', async () => {
  const { ctx, invoke, a, b, jobs, id } = await setup()
  vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  const cancel = vi.spyOn(ctx.flows, 'cancel').mockResolvedValue()
  expect((await invoke({ nodeId: a })).isError).toBe(false)
  jobs[0]!.cancel()
  jobs[0]!.cancel()
  expect(cancel).toHaveBeenCalledExactlyOnceWith(ctx.flows.nodeState(id, a)!.runId)
  jobs[0]!.cancel('owner disposed')
  await expect(jobs[0]!.done).resolves.toMatchObject({ status: 'failed' })
  expect(ctx.flows.nodeState(id, b)).toBeUndefined()
})

it.each([26, 51])('checks the latest group total and hands off each direct reservation of %i credits', async amount => {
  const { ctx, agent, groupId, create, invoke } = await setup()
  ctx.huaPolicy.setDirect(agent.session, true)
  const { quoter, terms } = useCloudQuotes(ctx)
  const ask = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  const price = quoter.getMockImplementation()!
  quoter.mockImplementation(async (...args) => {
    if (quoter.mock.calls.length > 2) {
      terms.amount = args[0].direct ? 0 : amount
      terms.priceVersion = '4'
    }
    return price(...args)
  })
  const result = await invoke({ groupId })
  if (amount === 51) {
    expect(result.isError).toBe(true)
    expect(ask).toHaveBeenCalledOnce()
    expect(create).not.toHaveBeenCalled()
  } else {
    expect(result).toMatchObject({ isError: false, meta: { estimate: { amount: 52 } } })
    expect(ask).not.toHaveBeenCalled()
    await vi.waitFor(() => { expect(create).toHaveBeenCalledTimes(2) })
    expect(create.mock.calls.map(([input]) => input.quote?.amount)).toEqual([26, 26])
  }
})

it('approves one cloud total with merged specifications and submits each member with its own quote', async () => {
  const { ctx, id, a, b, groupId, create, run, invoke } = await setup()
  ctx.canvas.apply(id, [{ op: 'update_node', nodeId: b, patch: { nodeType: 'image_generation', params: { quality: 'low' } } }], person)
  useCloudQuotes(ctx)
  const request = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  expect(await invoke({ groupId })).toMatchObject({ isError: false, meta: { estimate: { amount: 50, currency: 'HUA_CREDIT' } } })
  expect(request.mock.calls[0]?.[0].reason).toMatch(/规格 size=1024x1024、quality=medium、low，估算 50 HUA_CREDIT，.*额度来源：cloud/)
  expect(run).toHaveBeenCalledOnce()
  await vi.waitFor(() => { expect(create).toHaveBeenCalledTimes(2) })
  expect(create.mock.calls.map(([input]) => [input.origin.nodeId, input.quote?.spec?.quality])).toEqual([[a, 'medium'], [b, 'low']])
})

it('approves members with distinct spec price versions together and blocks when a single member version changes', async () => {
  const { ctx, id, agent, a, b, groupId, create, run } = await setup(0, true)
  const callFlow = (call: string) => executeModelToolFixture(ctx, {
    agent, name: 'flow_run', arguments: { groupId }, callId: ToolCallId(call), signal: new AbortController().signal,
  })
  ctx.canvas.apply(id, [
    { op: 'update_node', nodeId: a, patch: { nodeType: 'video_generation', params: { durationSeconds: 5, resolution: '1080p' } } },
    { op: 'update_node', nodeId: b, patch: { nodeType: 'video_generation', params: { durationSeconds: 5, resolution: '720p' } } },
  ], person)
  vi.spyOn(ctx.connections, 'resolveSource').mockReturnValue('cloud')
  const versions: Record<string, { amount: number; priceVersion: string }> = {
    '1080p': { amount: 25, priceVersion: '13' },
    '720p': { amount: 10, priceVersion: '14' },
  }
  ctx.generation.registerCloudQuoter(async ({ metrics, spec }) => {
    const tier = versions[spec?.resolution ?? '']
    assert.isDefined(tier)
    return {
      currency: 'HUA_CREDIT',
      amount: tier.amount,
      metrics,
      ...(spec && { spec }),
      cloud: {
        accountId: 'account-1',
        environment: 'https://api.example.test',
        priceVersion: tier.priceVersion,
        expiresAt: Date.now() + 60_000,
      },
    }
  })

  const request = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  expect(await callFlow('distinct-versions')).toMatchObject({
    isError: false, meta: { estimate: { amount: 35, currency: 'HUA_CREDIT' } },
  })
  expect(request.mock.calls[0]?.[0].reason).toMatch(/规格 resolution=1080p、720p，估算 35 HUA_CREDIT，.*额度来源：cloud/)
  expect(run).toHaveBeenCalledOnce()
  await vi.waitFor(() => { expect(create).toHaveBeenCalledTimes(2) })
  expect(create.mock.calls.map(([input]) => ({
    nodeId: input.origin.nodeId,
    amount: input.quote?.amount,
    resolution: input.quote?.spec?.resolution,
    priceVersion: input.quote?.cloud?.priceVersion,
  }))).toEqual([
    { nodeId: a, amount: 25, resolution: '1080p', priceVersion: '13' },
    { nodeId: b, amount: 10, resolution: '720p', priceVersion: '14' },
  ])

  // Waiting for approval: only 720p changes version (even to 1080p's version 13) -> blocked before run.
  create.mockClear()
  run.mockClear()
  request.mockImplementationOnce(async () => {
    versions['720p'] = { amount: 10, priceVersion: '13' }
    return 'allowed-once'
  })
  expect(await callFlow('approval-version-changed')).toMatchObject({ error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } } })
  expect(run).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()

  // Queued behind upstream: 1080p stays version 13, only 720p changes 14 -> 15 while 1080p runs -> downstream stopped.
  versions['720p'] = { amount: 10, priceVersion: '14' }
  ctx.canvas.apply(id, [{ op: 'connect', edge: { kind: 'media', source: a, target: b, targetSlot: 'referenceVideos' } }], person)
  expect(await callFlow('queued-version-changed')).toMatchObject({ isError: false })
  const runId = ctx.flows.nodeState(id, a)!.runId
  await vi.waitFor(() => { expect(create).toHaveBeenCalledOnce() })
  versions['720p'] = { amount: 10, priceVersion: '15' }
  const upstreamTask = create.mock.results[0]?.type === 'return' ? create.mock.results[0].value : undefined
  assert.isDefined(upstreamTask)
  const refresh = vi.spyOn(ctx.generation, 'quote')
  vi.spyOn(ctx.ffmpeg, 'probe').mockResolvedValueOnce({
    format: { duration: '5', format_name: 'mp4' }, streams: [{ codec_type: 'video', width: 1920, height: 1080 }],
  })
  ctx.emit('hua/task/settled', {
    ...upstreamTask, status: 'succeeded', resources: [await generatedOutput(ctx, 'video')],
  })
  await vi.waitFor(() => { expect(ctx.flows.status(runId).status).toBe('failed') })
  expect(refresh).toHaveBeenCalledOnce()
  await expect(refresh.mock.results[0]?.value).resolves.toMatchObject({ spec: { resolution: '720p' }, cloud: { priceVersion: '15' } })
  expect(create).toHaveBeenCalledOnce()
  expect(ctx.flows.nodeState(id, b)).toMatchObject({ status: 'failed', errorCode: 'HUA_FLOW_INPUT_CHANGED' })
})

it.each([25, 24])('reuses a group approval after five minutes when each member is quoted at %i credits', async amount => {
  const { ctx, groupId, create, invoke } = await setup()
  const { terms } = useCloudQuotes(ctx)
  const request = vi.spyOn(ctx.approval, 'request').mockImplementation(async () => {
    const now = vi.spyOn(Date, 'now').mockReturnValue(Date.now() + 300_000)
    onTestFinished(() => { now.mockRestore() })
    terms.amount = amount
    return 'allowed-once'
  })
  expect(await invoke({ groupId })).toMatchObject({ isError: false })
  expect(request).toHaveBeenCalledOnce()
  await vi.waitFor(() => { expect(create).toHaveBeenCalledTimes(2) })
  expect(create.mock.calls.map(([input]) => input.quote?.amount)).toEqual([25, 25])
})

it.each(['account', 'price version', 'member price', 'canvas'])('requires a new cloud approval when the %s changes', async change => {
  const { ctx, id, a, groupId, create, run, invoke } = await setup()
  const { terms, quoter } = useCloudQuotes(ctx)
  const request = vi.spyOn(ctx.approval, 'request').mockImplementation(async () => {
    if (change === 'account') terms.accountId = 'account-2'
    if (change === 'price version') terms.priceVersion = '4'
    if (change === 'member price') {
      const price = quoter.getMockImplementation()!
      quoter.mockImplementationOnce(async (...args) => ({ ...await price(...args), amount: 26 }))
        .mockImplementationOnce(async (...args) => ({ ...await price(...args), amount: 24 }))
    }
    // Two members are priced when requesting approval, two after it and two before submission.
    if (change === 'canvas') {
      const price = quoter.getMockImplementation()!
      quoter.mockImplementation(async (...args) => {
        if (quoter.mock.calls.length === 6) {
          ctx.canvas.apply(id, [{ op: 'update_node', nodeId: a, patch: { nodeType: 'image_generation', prompt: '询价途中修改' } }], person)
        }
        return price(...args)
      })
    }
    return 'allowed-once'
  })
  expect(await invoke({ groupId })).toMatchObject({ error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } } })
  expect(request).toHaveBeenCalledOnce()
  if (change === 'canvas') expect(quoter).toHaveBeenCalledTimes(6)
  expect(run).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
})

it('rejects a group whose account changes between member quotes', async () => {
  const { ctx, groupId, run, invoke } = await setup()
  const { terms, quoter } = useCloudQuotes(ctx)
  const price = quoter.getMockImplementation()!
  quoter.mockImplementationOnce(async (...args) => {
    const quote = await price(...args)
    terms.accountId = 'account-2'
    return { ...quote, cloud: { ...quote.cloud!, accountId: 'account-1' } }
  }).mockImplementationOnce(async (...args) => {
    await Promise.resolve()
    return price(...args)
  })
  const request = vi.spyOn(ctx.approval, 'request')
  expect(await invoke({ groupId })).toMatchObject({ error: { info: { code: 'HUA_FLOW_ESTIMATE_MIXED' } } })
  expect(request).not.toHaveBeenCalled()
  expect(run).not.toHaveBeenCalled()
})

it.each(['spec', 'price version', 'unchanged'] as const)(
  'checks the downstream quote after a ten-minute upstream generation through flow_run (%s)',
  async scenario => {
    const { ctx, id, a, b, groupId, create, invoke } = await setup()
    ctx.generation.models.register(volcengineSeedreamProSpec)
    ctx.canvas.apply(id, [
      { op: 'update_node', nodeId: a, patch: { nodeType: 'image_generation', model: volcengineSeedreamProSpec.key, params: { size: '2K' } } },
      { op: 'update_node', nodeId: b, patch: { nodeType: 'image_generation', model: volcengineSeedreamProSpec.key, params: { size: '2K' } } },
      { op: 'connect', edge: { kind: 'media', source: a, target: b, targetSlot: 'inputImages' } },
    ], person)
    let now = 1_700_000_000_000
    const clock = vi.spyOn(Date, 'now').mockImplementation(() => now)
    onTestFinished(() => { clock.mockRestore() })
    const { terms } = useCloudQuotes(ctx)
    vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
    const started = await invoke({ groupId, userOverride: true })
    expect(started).toMatchObject({ isError: false, meta: { estimate: { amount: 50, currency: 'HUA_CREDIT' } } })
    const runId = ctx.flows.nodeState(id, a)!.runId
    await vi.waitFor(() => { expect(create).toHaveBeenCalledOnce() })
    now += 600_000
    if (scenario === 'spec') {
      ctx.canvas.apply(id, [{
        op: 'update_node', nodeId: b, patch: { nodeType: 'image_generation', params: { size: '1K' } },
      }], person)
    } else if (scenario === 'price version') {
      terms.priceVersion = '4'
    }
    const firstTask = create.mock.results[0]?.type === 'return' ? create.mock.results[0].value : undefined
    assert.isDefined(firstTask)
    ctx.emit('hua/task/settled', {
      ...firstTask, status: 'succeeded', resources: [await generatedOutput(ctx, 'image')],
    })
    if (scenario === 'unchanged') {
      await vi.waitFor(() => { expect(create).toHaveBeenCalledTimes(2) })
      expect(create.mock.calls[1]?.[0]).toMatchObject({
        origin: { nodeId: b },
        quote: { amount: 25, spec: { size: '2K' }, cloud: { expiresAt: now + terms.validMs } },
      })
    } else {
      await vi.waitFor(() => { expect(ctx.flows.status(runId).status).toBe('failed') })
      expect(create).toHaveBeenCalledOnce()
      expect(await invoke({ taskId: runId }, 'check_task')).toMatchObject({
        isError: false,
        value: {
          status: 'failed',
          nodes: [
            { nodeId: a, status: 'succeeded', genTaskId: firstTask.id },
            { nodeId: b, status: 'failed', errorCode: 'HUA_FLOW_INPUT_CHANGED' },
          ],
        },
      })
    }
  },
)

it('offers groups directly to the model and submits their nested generators once', async () => {
  const { ctx, agent, id, projectId, groupId, a, b, invoke, run, create, jobs } = await setup()
  const tool = ctx.tools.get('flow_run', agent)
  expect(tool?.description).toContain('含子组')
  expect(tool?.parameters).toHaveProperty('properties.groupId')
  const { created: { outer } } = ctx.canvas.apply(id, [
    { op: 'group', tempId: 'outer', nodeIds: [groupId] },
  ], person)
  assert.isDefined(outer)
  const approve = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  expect(await invoke({ groupId: outer })).toMatchObject({ isError: false, value: { groupId: outer, nodeCount: 2 } })
  expect(approve).toHaveBeenCalledOnce()
  expect(run).toHaveBeenCalledOnce()
  expect(create.mock.calls.map(([request]) => request.origin.nodeId).sort()).toEqual([a, b].sort())
  const output = await generatedOutput(ctx, 'image')
  expect(ctx.mediaStore.projectAccess(projectId, output.mediaId)).toBe(false)
  for (const submission of create.mock.results) {
    assert(submission.type === 'return')
    ctx.emit('hua/task/settled', {
      ...submission.value, status: 'succeeded',
      resources: [output],
    })
  }
  await expect(jobs[0]?.done).resolves.toMatchObject({ status: 'completed' })
  ctx.canvas.apply(id, [{ op: 'remove_node', nodeId: a }], person)
  expect(ctx.mediaStore.projectAccess(projectId, output.mediaId)).toBe(true)
  ctx.canvas.apply(id, [{ op: 'remove_node', nodeId: b }], person)
  expect(ctx.mediaStore.projectAccess(projectId, output.mediaId)).toBe(false)
})

it('points to group members and dependencies when the target becomes invalid at submission', async () => {
  const { ctx, groupId, invoke, run, create } = await setup()
  vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  run.mockImplementationOnce(() => { throw new FlowError('HUA_FLOW_TARGET_INVALID') })
  const result = await invoke({ groupId })
  expect(result.error?.message).toMatch(/canvas_read.*组内生成节点.*依赖环路/)
  expect(create).not.toHaveBeenCalled()
})

it.each([false, true])('一镜获准后同组新增同名镜头，原报价不能派发两镜，直接生成 %s', async direct => {
  const { ctx, id, agent, a, b, groupId, invoke, run, create } = await setup()
  ctx.huaPolicy.setDirect(agent.session, direct)
  ctx.canvas.apply(id, [{ op: 'remove_node', nodeId: b }], person)
  const ask = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  const approve = ctx.huaSpendPolicy.approve.bind(ctx.huaSpendPolicy)
  const admitted = vi.spyOn(ctx.huaSpendPolicy, 'approve').mockImplementationOnce(async (exec, estimate) => {
    const decision = await approve(exec, estimate)
    const { created } = ctx.canvas.apply(id, [{
      op: 'add_node', tempId: 'other', node: { nodeType: 'image_generation', title: 'A', model: openAIImageSpec.key, prompt: '另一个镜头' },
    }], person)
    ctx.canvas.apply(id, [{ op: 'attach_to_group', groupId, nodeIds: [created.other!] }], person)
    return decision
  })
  expect(await invoke({ groupId })).toMatchObject({ error: { info: { code: 'HUA_SPEND_NOT_APPROVED' } } })
  expect(admitted).toHaveBeenCalledOnce()
  expect(admitted.mock.calls[0]?.[1].amount).toBe(0.042)
  expect(ctx.canvas.read(id).nodes.filter(node => node.frame.parentId === groupId && node.data.nodeType === 'image_generation')).toHaveLength(2)
  expect(run).not.toHaveBeenCalled()
  expect(create).not.toHaveBeenCalled()
  expect(await invoke({ groupId, memberIds: [a] })).toMatchObject({ isError: false, value: { nodeCount: 1 } })
  expect(create.mock.calls.map(([task]) => task.origin.nodeId)).toEqual([a])
  expect(ask).toHaveBeenCalledTimes(direct ? 0 : 2)
})

it('quotes and runs only selected group members, rejecting invalid subsets before approval', async () => {
  const { ctx, id, a, b, groupId, note, invoke, create, run } = await setup()
  const ask = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  for (const args of [{ groupId, memberIds: [] }, { groupId, memberIds: [a, a] }, { groupId, memberIds: [note] },
    { groupId, memberIds: [groupId] }, { nodeId: a, memberIds: [b] }]) {
    expect((await invoke(args)).isError).toBe(true)
  }
  expect(ask).not.toHaveBeenCalled()
  const target = { groupId, memberIds: [b] }
  const result = await invoke(target)
  expect(result).toMatchObject({ isError: false, value: { nodeCount: 1, groupId } })
  expect(ask).toHaveBeenCalledOnce()
  expect(run.mock.calls[0]?.[1]).toEqual(target)
  expect(create).toHaveBeenCalledOnce()
  expect(create.mock.calls[0]?.[0].origin.nodeId).toBe(b)
  const ui = ctx.flows.run(id, target, person)
  expect(ctx.flows.status(ui.id).nodes.map(node => node.nodeId)).toEqual([b])
  expect(create.mock.calls[1]?.[0].draft).toEqual(create.mock.calls[0]?.[0].draft)
})

it('rejects reachable cycles before dispatch even with an endpoint', async () => {
  const { ctx, id, a, b } = await setup(0, true)
  ctx.canvas.apply(id, [{ op: 'connect', edge: { kind: 'continuation', source: a, target: b } }], person)
  const snapshot = ctx.canvas.read(id)
  const edge = snapshot.edges[0]
  assert.isDefined(edge)
  const cyclic = { ...snapshot, edges: [edge, { ...edge, source: b, target: a }] }
  expect(() => planRun(cyclic, { nodeId: a, until: b }, true)).toThrow('HUA_FLOW_CYCLE_DETECTED')
})

it.each([
  'finish', 'cancel', 'edit', 'failure', 'branches', 'source change', 'missing cloud connection', 'unreadable receipt',
])('approves one downstream run and handles %s', async scenario => {
  const { ctx, agent, id, a, b, note, invoke, create, run, jobs } = await setup()
  const changeSource = scenario === 'source change' || scenario === 'missing cloud connection'
  const connections = new FakeConnectionsService()
  if (changeSource) {
    connections.upsert({
      id: newConnectionId(), kind: 'image', source: 'byok', upstream: 'openai', format: 'openai-compatible',
      baseUrl: 'https://byok.invalid', secretRef: 'test-ref', models: [openAIImageSpec.key],
      weight: 1, enabled: true, health: 'healthy', healthScore: 1,
    })
    if (scenario === 'source change') {
      connections.registerCloudConnection({
        kind: 'image', gatewayBaseUrl: 'https://cloud.invalid', models: [openAIImageSpec.key],
      })
    }
    vi.spyOn(ctx.connections, 'resolveSource').mockImplementation((kind, model) => connections.resolveSource(kind, model))
  }
  const { created: { c } } = ctx.canvas.apply(id, [
    { op: 'add_node', tempId: 'c', node: { nodeType: 'image_generation', title: 'C', model: openAIImageSpec.key, prompt: 'C' } },
  ], person)
  assert.isDefined(c)
  ctx.canvas.apply(id, [
    { op: 'connect', edge: { kind: 'media', source: a, target: b, targetSlot: 'inputImages' } },
    { op: 'connect', edge: { kind: 'media', source: a, target: c, targetSlot: 'inputImages' } },
  ], person)
  const all = planRun(ctx.canvas.read(id), { nodeId: a }, true)
  expect(new Set(all.plan.map(entry => entry.node.id))).toEqual(new Set([a, b, c]))
  const ask = vi.spyOn(ctx.approval, 'request').mockResolvedValue('allowed-once')
  for (const args of [{ nodeId: a, until: note }, { nodeId: b, until: a }, { nodeId: note }]) {
    expect((await invoke(args, 'run_downstream')).isError).toBe(true)
  }
  expect(ask).not.toHaveBeenCalled()
  const branches = scenario === 'branches'
  const total = branches ? 3 : 2
  const result = await invoke(branches ? { nodeId: a } : { nodeId: a, until: b }, 'run_downstream')
  const taskId = ctx.flows.nodeState(id, a)?.runId
  expect(result).toMatchObject({ isError: false, value: { nodeCount: total, runId: taskId } })
  expect(run).toHaveBeenCalledOnce()
  expect(await invoke({ taskId }, 'check_task')).toMatchObject({
    value: { progress: { completed: 0, total }, nodes: [
      { nodeId: a, status: 'running' }, { nodeId: b, status: 'queued' }, ...(branches ? [{ nodeId: c, status: 'queued' }] : []),
    ] },
  })
  expect(ctx.huaUsage.runReservations(agent.session.id)).toHaveLength(total - 1)
  const task = create.mock.results[0]?.type === 'return' ? create.mock.results[0].value : undefined
  assert.isDefined(task)
  if (scenario === 'cancel') {
    const cancel = vi.spyOn(ctx.flows, 'cancel').mockResolvedValue()
    expect((await invoke({ taskId }, 'cancel_task')).isError).toBe(false)
    expect(cancel).toHaveBeenCalledExactlyOnceWith(taskId)
  }
  if (scenario === 'edit') {
    ctx.canvas.apply(id, [{ op: 'update_node', nodeId: b, patch: { nodeType: 'image_generation', prompt: '修改' } }], person)
  }
  if (changeSource) {
    expect(task.source).toBe('byok')
    connections.setSourceFor('image', 'cloud')
  }
  if (scenario === 'unreadable receipt') {
    vi.spyOn(ctx.flows, 'status').mockImplementationOnce(() => { throw new FlowError('HUA_FLOW_STORAGE_FAILED') })
  }
  const resources = [await generatedOutput(ctx, 'image')]
  ctx.emit('hua/task/settled', {
    ...task, status: scenario === 'failure' ? 'failed' : scenario === 'cancel' ? 'cancelled' : 'succeeded', resources: [...resources],
  })
  const complete = scenario === 'finish' || branches
  if (complete) {
    const children = branches ? [b, c] : [b]
    expect(run.mock.calls.slice(1).map(call => call[1])).toEqual(children.map(nodeId => ({ nodeId, predecessorRuns: [taskId] })))
    expect(create.mock.calls.slice(1).map(([input]) => input.upstreamTaskIds)).toEqual(children.map(() => [task.id]))
    for (const submission of create.mock.results.slice(1)) {
      assert(submission.type === 'return')
      ctx.emit('hua/task/settled', { ...submission.value, status: 'succeeded', resources: [...resources] })
    }
  }
  const resultView = await invoke({ taskId }, 'check_task')
  if (changeSource) {
    expect(run).toHaveBeenCalledTimes(2)
    expect(ctx.flows.nodeState(id, b)).toBeUndefined()
    expect(resultView).toMatchObject({ value: {
      status: 'failed', errorCode: 'HUA_FLOW_INPUT_CHANGED', progress: { completed: 2, total: 2 },
      nodes: [{ nodeId: a, status: 'succeeded' }, { nodeId: b, status: 'failed', errorCode: 'HUA_FLOW_INPUT_CHANGED' }],
    } })
  } else if (scenario === 'unreadable receipt') {
    expect(resultView).toMatchObject({ value: {
      status: 'unknown', progress: { completed: 1, total: 2 },
      nodes: [{ nodeId: a, status: 'succeeded' }, { nodeId: b, status: 'unknown', errorCode: 'HUA_FLOW_TASK_FAILED' }],
    } })
  } else {
    const status = complete ? 'succeeded' : scenario === 'cancel' ? 'cancelled' : 'failed'
    expect(resultView).toMatchObject({ value: { status, progress: { completed: total, total } } })
  }
  expect(create).toHaveBeenCalledTimes(complete || scenario === 'unreadable receipt' ? total : 1)
  expect(ctx.huaUsage.runReservations(agent.session.id)).toEqual([])
  expect(ask).toHaveBeenCalledOnce()
  expect(jobs).toHaveLength(1)
  await expect(jobs[0]?.done).resolves.toMatchObject({ status: complete ? 'completed' : scenario === 'cancel' ? 'killed' : 'failed' })
})
