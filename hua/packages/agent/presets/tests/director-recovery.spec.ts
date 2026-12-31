/** DIR-8 在关闭旧 Host 前截取 Session 和任务库，避免正常退出替中断补写终态。 */
import { copyFile, cp } from 'node:fs/promises'
import { join } from 'node:path'
import { ReadableStream } from 'node:stream/web'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { createUserMessage, ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import { setApprovalPolicy, type ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import { ConnectionIdSchema } from '@hua/contracts'
import * as tasks from '@hua/gen-tasks'
import { GenerationError, RetryableSubmissionRejection, type ModelSpec } from '@hua/generation'
import { recordUsage } from '@hua/usage'
import { openAIImageSpec } from '@hua/generation-openai-images'
import { GOOGLE_GENAI_MODEL_SPECS } from '@hua/generation-google-genai'
import { VOLCENGINE_SEEDREAM_SPECS, volcengineSeedance20Spec } from '@hua/generation-volcengine-ark'
import {
  createGoogleGenaiImageCallers, createVolcengineArkSeedreamCallers, GoogleVeoCaller, ProviderCallerError, VolcengineArkSeedanceCaller,
  type HttpTransport, type ModelCaller,
} from '@hua/provider-callers'
import { assert, expect, it, onTestFinished, vi } from 'vitest'
import { Playback } from '../../../../evals/run.ts'
import { CanvasImages } from '../../../client/ui-canvas/src/index.ts'
import { TaskQueueRemote } from '../../../client/ui-tasks/src/index.ts'
import { createCaller } from '../../../generation/generation-openai-images/src/caller.ts'
import { binding, routeResolver } from '../../../generation/gen-tasks/tests/fixture.ts'
import { presetId } from '../src/index.ts'
import { host, route, taskConnections } from './host.ts'

const sessionId = SessionId('director-recovery')

function provider(download?: Promise<never>, http?: { spec: ModelSpec; caller: ModelCaller; transport: HttpTransport; backup?: boolean }) {
  return {
    http, backup: http?.backup ?? false,
    adapter: new Playback({ prompt: '', replies: [], tools: [], errors: [] }),
    submit: vi.fn<tasks.GenTaskDependencies['submit']>(),
    poll: vi.fn<NonNullable<tasks.TaskCaller['poll']>>(),
    queryByToken: vi.fn<NonNullable<tasks.TaskCaller['queryByToken']>>(),
    download,
    cancel: vi.fn<NonNullable<tasks.TaskCaller['cancel']>>().mockResolvedValue(undefined),
  }
}

interface Snapshot {
  home: string
  database: string
  sessions: string
}

async function boot(fake: ReturnType<typeof provider>, saved?: Snapshot, budget: number | null = 1, defaultDeadlineMs?: number) {
  const ready = Promise.withResolvers<Agent | undefined>()
  if (saved) await copyFile(saved.database, join(saved.home, 'hua.db'))
  const { ctx, home } = await host({
    filmServices: true, ...(budget !== null && { sessionBudget: { USD: budget, CNY: 0 } }),
    ...saved && { existingHome: saved.home },
    async mountTasks(ctx, home) {
      if (fake.download) vi.spyOn(ctx.mediaStore, 'importUrl').mockReturnValue(fake.download)
      await ctx.plugin(jsonl, { root: saved?.sessions ?? join(home, 'sessions'), compression: 'none' })
      ctx.provide('sessionController', {
        async resolveAgent() {
          const agent = await ready.promise
          if (!agent) throw new Error('Session unavailable')
          return { agent }
        },
      })
      const { http } = fake
      const connection = http
        ? { ...binding, format: http.caller.format, kind: http.spec.kind, models: [http.spec.key] }
        : { ...binding, models: [openAIImageSpec.key] }
      const backup = { ...connection, id: ConnectionIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b003') }
      ctx.provide('connections', taskConnections(fake.backup ? [connection, backup] : [connection]))
      ctx.provide('generationRouteResolver', {
        resolve: (record: typeof connection, taskId: string, token: string) => ({
          ...routeResolver.resolve(record, taskId, token), connectionId: record.id,
          ...(http && { format: record.format, baseUrl: record.baseUrl, transport: http.transport }),
        }),
      })
      if (http) {
        const { spec, caller } = http
        if (spec.key !== openAIImageSpec.key) ctx.generation.models.register(spec)
        ctx.generation.registerCaller(caller.format, spec.key, caller)
      } else {
        vi.spyOn(ctx.generation, 'submit').mockImplementation(fake.submit)
        const caller: tasks.TaskCaller = {
          format: binding.format, key: openAIImageSpec.key, start: vi.fn(), poll: fake.poll, cancel: fake.cancel,
          queryByToken: fake.queryByToken,
        }
        ctx.generation.callers.register(binding.format, openAIImageSpec.key, caller)
      }
      await ctx.plugin(tasks, { pollBackoffMs: [10], ...defaultDeadlineMs && { defaultDeadlineMs } })
    },
  })
  onTestFinished(() => { ready.resolve(undefined) })
  const { adapter } = fake
  const offset = adapter.requests.length
  const requests = () => adapter.requests.slice(offset)
  adapter.recording.replies.push('已收到任务结果。', '已收到新结果。')
  ctx.llm.registerAdapter([route.provider], adapter)
  const ask = vi.fn<() => Promise<ApprovalOutcome>>().mockResolvedValue('allowed-once')
  ctx.on('approval/request', ask)
  const { agent } = saved
    ? await ctx.agents.createFromData(await ctx.sessionData.open(sessionId, { mode: 'write' }), {
        mode: 'restore', agentOptions: route,
        setup: async (scope, current) => { await ctx.agentPresets.mount(scope, ctx.agentPresets.presetForSession(current.session) ?? undefined) },
      })
    : await ctx.agents.create({
        sessionId, meta: { agentPreset: presetId }, agentOptions: route,
        setup: async scope => { await ctx.agentPresets.mount(scope, presetId) },
      })
  ready.resolve(agent)
  expect(ctx.agentPresets.composedPreset(agent.ctx)).toBe(presetId)
  const invoke = (name: string, args: object, call: string) => executeModelToolFixture(ctx, {
    agent, name, arguments: args, callId: ToolCallId(call), signal: new AbortController().signal,
  })
  async function generate(nodeId: string) {
    const start = agent.session.seq
    adapter.recording.replies[adapter.requests.length] = { name: 'generate_image', args: { nodeId } }
    adapter.recording.replies.push('已停止。')
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '只生成指定镜头 ' + nodeId }] }))
    await agent.whenIdle()
    const results = (await agent.session.readEvents(start)).flatMap(event => event.type === 'tool/result' ? [event.data] : [])
    expect(results).toHaveLength(1)
    return results[0]!
  }
  async function snapshot(): Promise<Snapshot> {
    expect(await ctx.sessions.flush(agent.session)).toBe(true)
    const sessions = join(home, saved ? 'next-snapshot' : 'snapshot')
    await cp(saved?.sessions ?? join(home, 'sessions'), sessions, { recursive: true })
    return { home, sessions, database: ctx.huaDb.backup() }
  }
  const notices = async () => (await agent.session.readEvents()).flatMap(event =>
    event.type === 'user/message' && event.data.source.kind === 'hua-task-notice' ? event.data.source.notices : [])
  const receipts = () => ctx.huaDb.read(db => db.all('SELECT state FROM gen_task_deliveries').map(row => row.state))
  const usage = () => ctx.huaUsage.summary({ sessionId }).groups
  function expectRemaining(usd: number) {
    const decision = (amount: number) => ctx.huaPolicy.evaluate(agent.session, 'generate_image', {
      amount, currency: 'USD', metrics: {},
    }).kind
    expect(decision(usd)).toBe(ctx.huaPolicy.direct(agent.session) ? 'allow' : 'require_approval')
    expect(decision(Number((usd + 0.000001).toFixed(6)))).toBe('deny_budget')
  }
  return { ctx, agent, ask, requests, invoke, generate, snapshot, notices, receipts, usage, expectRemaining }
}

async function scene(fake: ReturnType<typeof provider>, budget = 1, deadline?: number) {
  const env = await boot(fake, undefined, budget, deadline)
  const { canvas } = env.ctx
  const { id } = canvas.create({ title: '恢复分镜' })
  canvas.bindSession(id, sessionId)
  canvas.apply(id, [{ op: 'set_generation_default', kind: 'image', choice: { model: openAIImageSpec.key, params: {} } }], { author: 'person', clientId: 'director' })
  const { created: { a, b } } = canvas.apply(id, ['a', 'b'].map(tempId => ({
    op: 'add_node', tempId, node: {
      nodeType: 'image_generation', title: tempId, prompt: tempId, model: openAIImageSpec.key,
    },
  })), { author: 'person', clientId: 'director' })
  assert.isDefined(a)
  assert.isDefined(b)
  return { ...env, a, b }
}

async function groupScene(fake: ReturnType<typeof provider>) {
  const env = await boot(fake, undefined, 0.21)
  const { ctx, invoke } = env
  const person = { author: 'person', clientId: 'general' } as const
  const { id } = ctx.canvas.create({ title: '并发预算' })
  ctx.canvas.bindSession(id, sessionId)
  ctx.canvas.apply(id, [{ op: 'set_generation_default', kind: 'image', choice: { model: openAIImageSpec.key, params: {} } }], person)
  const { created } = ctx.canvas.apply(id, Array.from({ length: 6 }, (_, i) => ({
    op: 'add_node' as const, tempId: `n${i}`, node: {
      nodeType: 'image_generation' as const, title: `镜头${i}`, prompt: '雨', model: openAIImageSpec.key,
    },
  })), person)
  const extra = created.n5
  assert.isDefined(extra)
  const nodeIds = Object.values(created).filter(nodeId => nodeId !== extra)
  ctx.canvas.apply(id, [{ op: 'group', nodeIds }], person)
  const groupId = ctx.canvas.read(id).nodes.find(node => node.data.nodeType === 'node_group')?.id
  assert.isDefined(groupId)
  env.agent.session.append('turn/start', { turn: 1 })
  const result = await invoke('flow_run', { groupId }, 'group')
  expect(result).toMatchObject({ isError: false, meta: { estimate: { amount: 0.21, currency: 'USD' } } })
  await vi.waitFor(() => { expect(fake.submit).toHaveBeenCalledTimes(4) })
  const runId = ctx.flows.nodeState(id, nodeIds[0]!)!.runId
  expect(ctx.flows.status(runId).nodes.map(node => node.status)).toEqual(['running', 'running', 'running', 'running', 'queued'])
  return { ...env, runId, extra }
}

it('画三张不同角度的猫，直接生成不询问，切回确认后整组只问一次', async () => {
  const fake = provider()
  const { ctx, agent, ask } = await boot(fake, undefined, null)
  const person = { author: 'person', clientId: 'local' } as const
  const { id } = ctx.canvas.create({ title: '猫的三个角度' })
  ctx.canvas.bindSession(id, sessionId)
  ctx.canvas.apply(id, [{ op: 'set_generation_default', kind: 'image', choice: { model: openAIImageSpec.key, params: {} } }], person)
  const { created } = ctx.canvas.apply(id, ['正面', '侧面', '背面'].map(angle => ({
    op: 'add_node' as const, tempId: angle, node: {
      nodeType: 'image_generation' as const, title: angle, prompt: '猫的' + angle, model: openAIImageSpec.key,
    },
  })), person)
  ctx.canvas.apply(id, [{ op: 'group', nodeIds: Object.values(created) }], person)
  const groupId = ctx.canvas.read(id).nodes.find(node => node.data.nodeType === 'node_group')?.id
  assert.isDefined(groupId)
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const { id: mediaObjectId } = await ctx.mediaStore.importStream(ReadableStream.from([bytes]), { purpose: 'generation_output' })
  fake.submit.mockResolvedValue({ status: 'succeeded', outputs: [{ mediaObjectId }], usage: { images: 1, actualAmount: 0.04 } })
  setApprovalPolicy(agent.session, 'never')
  for (const direct of [true, false]) {
    ctx.huaPolicy.setDirect(agent.session, direct)
    const offset = fake.adapter.requests.length
    fake.adapter.recording.replies.splice(offset, 100, { name: 'flow_run', args: { groupId } }, ...Array<string>(12).fill('已完成。'))
    agent.followup(createUserMessage({ source: { kind: 'user' }, content: [{ type: 'text', text: '画三张不同角度的猫' }] }))
    await agent.whenIdle()
    await vi.waitFor(() => {
      const images = ctx.canvas.read(id).nodes.filter(node => node.data.nodeType === 'image_generation')
      expect(images).toHaveLength(3)
      for (const { data } of images) {
        assert(data.nodeType === 'image_generation')
        expect(data.mediaView.versions).toHaveLength(direct ? 1 : 2)
      }
    })
    expect(fake.submit).toHaveBeenCalledTimes(direct ? 3 : 6)
    expect(ask).toHaveBeenCalledTimes(direct ? 0 : 1)
    expect(ctx.approval.overrideOf(agent.session)).toBe('never')
  }
})

const budgetDenied = { isError: true, error: { info: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } } }

it.each([false, true])('同一调用并发进入只占一次预算，重复回执只结一次账，直接生成 %s', async direct => {
  const fake = provider()
  const receipt = Promise.withResolvers<Awaited<ReturnType<typeof fake.submit>>>()
  fake.submit.mockReturnValue(receipt.promise)
  const { ctx, agent, a, b, invoke, ask, expectRemaining, usage } = await scene(fake)
  agent.session.append('turn/start', { turn: 1 })
  ctx.huaPolicy.setDirect(agent.session, direct)
  const atQueue: string[] = []
  ctx.on('hua/task/updated', task => {
    if (task.status === 'queued') atQueue.push(ctx.huaPolicy.evaluate(agent.session, 'generate_image', {
      amount: 0.958, currency: 'USD', metrics: {},
    }).kind)
  })
  const send = () => invoke('generate_image', { nodeId: a }, 'same-request')
  const results = await Promise.all([send(), send()])
  expect(results).toContainEqual(expect.objectContaining({ isError: false }))
  await vi.waitFor(() => { expect(fake.submit).toHaveBeenCalledOnce() })
  expect(ctx.genTasks.list()).toHaveLength(1)
  expect(atQueue).toEqual([direct ? 'allow' : 'require_approval'])
  const audit = async () => (await agent.session.readEvents()).filter(event => event.type === 'hua/approval')
  const approved = await audit()
  expect(await send()).toMatchObject({ value: { taskId: ctx.genTasks.list()[0]!.id } })
  expect(await invoke('generate_image', { nodeId: b }, 'same-request')).toMatchObject({
    isError: true, error: { info: { code: 'HUA_TASK_STATE_CONFLICT' } },
  })
  expect(await audit()).toEqual(approved)
  expect(ask).toHaveBeenCalledTimes(direct ? 0 : 1)
  expectRemaining(0.958)
  const bytes = Buffer.from(imagenOutput.bytesBase64Encoded, 'base64')
  const { id: mediaObjectId } = await ctx.mediaStore.importStream(ReadableStream.from([bytes]), { purpose: 'generation_output' })
  receipt.resolve({ status: 'succeeded', outputs: [{ mediaObjectId }], usage: { images: 1, actualAmount: 0.031 } })
  await vi.waitFor(() => { expect(usage()).toMatchObject([{ calls: 1, costRef: 0.031 }]) })
  const [task] = ctx.genTasks.list()
  assert.isDefined(task)
  ctx.emit('hua/task/settled', task, 'downloading')
  expectRemaining(0.969)
  expect(usage()).toMatchObject([{ calls: 1, costRef: 0.031 }])
  expect(fake.submit).toHaveBeenCalledOnce()
})

it.each([false, true])('视频已发出但尚未返回回执时重放不再审批或提交，直接生成 %s', async direct => {
  const spec = GOOGLE_GENAI_MODEL_SPECS.find(item => item.key === veoModel)
  assert.isDefined(spec)
  const response = Promise.withResolvers<Response>()
  const request = vi.fn<HttpTransport['request']>(() => response.promise)
  const fake = provider(undefined, { spec, caller: new GoogleVeoCaller(spec.key), transport: { request } })
  const { ctx, invoke, ask, agent } = await boot(fake, undefined, null)
  const { id } = ctx.canvas.create({ title: '视频重放' })
  ctx.canvas.bindSession(id, sessionId)
  ctx.canvas.apply(id, [{ op: 'set_generation_default', kind: 'video', choice: { model: spec.key, params: {} } }], { author: 'person', clientId: 'canvas' })
  const { created: { nodeId } } = ctx.canvas.apply(id, [{
    op: 'add_node', tempId: 'nodeId', node: { nodeType: 'video_generation', title: '视频', prompt: '湖面', model: spec.key },
  }], { author: 'person', clientId: 'canvas' })
  agent.session.append('turn/start', { turn: 1 })
  ctx.huaPolicy.setDirect(agent.session, direct)
  const send = () => invoke('generate_video', { nodeId }, 'same-video')
  expect(await send()).toMatchObject({ isError: false })
  await vi.waitFor(() => { expect(request).toHaveBeenCalledOnce() })
  const taskId = ctx.genTasks.list()[0]!.id
  const audit = async () => (await agent.session.readEvents()).filter(event => event.type === 'hua/approval')
  const previous = await audit()
  expect(await send()).toMatchObject({ value: { taskId, status: 'submitting' } })
  expect(await audit()).toEqual(previous)
  expect(ask).toHaveBeenCalledTimes(direct ? 0 : 1)
  response.resolve(Response.json({ error: googleError }, { status: 400 }))
  await vi.waitFor(() => { expect(ctx.genTasks.get(taskId)?.status).toBe('failed') })
  expect(request).toHaveBeenCalledOnce()
})

it.each([
  [false, false], [true, false], [false, true], [true, true],
])('直接生成 %s，前两次入队后选线失败 %s，后续拒收和重启后仍识别旧重试', async (direct, disconnected) => {
  const fake = provider()
  fake.submit.mockRejectedValue(new GenerationError('rejected', 'HUA_GEN_PROVIDER_FAILED', { submissionRejected: true }))
  const before = await scene(fake)
  const firstAttempt = disconnected ? 0 : 1
  if (disconnected) {
    const missing = () => { throw new GenerationError('disconnected', 'HUA_GEN_CONNECTION_MISSING') }
    vi.spyOn(before.ctx.connections, 'select').mockImplementationOnce(missing).mockImplementationOnce(missing)
  }
  const approval = vi.spyOn(before.ctx.approval, 'request').mockResolvedValue('allowed-once')
  before.ctx.huaPolicy.setDirect(before.agent.session, direct)
  await before.invoke('generate_image', { nodeId: before.a }, 'create')
  const taskId = before.ctx.genTasks.list()[0]!.id
  const failed = (attempt: number) => vi.waitFor(() => {
    expect(before.ctx.genTasks.get(taskId)).toMatchObject({ status: 'failed', attempt })
  })
  await failed(firstAttempt)
  const retry = (call: string) => before.invoke('retry_task', { taskId }, call)
  expect(await retry('retry-1')).toMatchObject({ isError: false })
  await failed(2 * firstAttempt)
  expect(await retry('retry-1')).toMatchObject({ value: { taskId, status: 'failed' } })
  expect(fake.submit).toHaveBeenCalledTimes(2 * firstAttempt)
  expect(await retry('retry-2')).toMatchObject({ isError: false })
  const attempts = 2 * firstAttempt + 1
  await failed(attempts)
  expect(approval).toHaveBeenCalledTimes(direct ? 0 : 3)
  await before.agent.whenIdle()
  const saved = await before.snapshot()
  await before.ctx.fiber.dispose()
  const after = await boot(fake, saved)
  after.ctx.huaPolicy.setDirect(after.agent.session, direct)
  const restoredApproval = vi.spyOn(after.ctx.approval, 'request').mockResolvedValue('allowed-once')
  expect(await after.invoke('retry_task', { taskId }, 'retry-1')).toMatchObject({ value: { taskId, status: 'failed' } })
  expect(restoredApproval).not.toHaveBeenCalled()
  expect(after.ctx.genTasks.get(taskId)?.attempt).toBe(attempts)
  expect(fake.submit).toHaveBeenCalledTimes(attempts)
})

const stopCases = (['agent', 'canvas'] as const).flatMap(source =>
  [false, true].flatMap(direct =>
    (['task', 'run', 'panel'] as const).flatMap(stop =>
      (['submitting', 'polling', 'succeeded'] as const).flatMap(stage =>
        (['group', 'downstream', 'independent'] as const).map(relation =>
          ({ source, direct, stop, stage, relation }))))))

it.each(stopCases)('停止后提交与实扣 $source direct=$direct $stop $stage $relation', async ({ source, direct, stop, stage, relation }) => {
  const fake = provider()
  const { ctx, agent, invoke, a, b, usage, expectRemaining } = await scene(fake)
  ctx.huaPolicy.setDirect(agent.session, direct)
  agent.session.append('turn/start', { turn: 1 })
  const canvasId = ctx.canvas.canvasForSession(sessionId)!
  const canvas = new CanvasImages(ctx)
  const person = { author: 'person', clientId: 'canvas' } as const
  if (relation !== 'independent') {
    ctx.canvas.apply(canvasId, [
      { op: 'connect', edge: { kind: 'media', source: a, target: b, targetSlot: 'inputImages' } },
    ], person)
  }

  // B 即便已开始选线，也要等到停止 A 后才能尝试提交。
  const ready = Promise.withResolvers<undefined>()
  const resolve = ctx.generationRouteResolver.resolve.bind(ctx.generationRouteResolver)
  vi.spyOn(ctx.generationRouteResolver, 'resolve').mockImplementation(async (...args) => {
    if (ctx.genTasks.get(args[1])?.origin.nodeId === b) await ready.promise
    return resolve(...args)
  })
  const bytes = Buffer.from(imagenOutput.bytesBase64Encoded, 'base64')
  const { id: mediaObjectId } = await ctx.mediaStore.importStream(ReadableStream.from([bytes]), { purpose: 'generation_output' })
  const success = { status: 'succeeded', outputs: [{ mediaObjectId }], usage: { images: 1, actualAmount: 0.031 } } as const
  const receipt = Promise.withResolvers<typeof success>()
  const cancelled = Promise.withResolvers<undefined>()
  fake.submit.mockResolvedValue(success)
  if (stage === 'submitting') fake.submit.mockReturnValueOnce(receipt.promise)
  if (stage === 'polling') {
    fake.submit.mockResolvedValueOnce({ status: 'running', providerTaskId: 'remote' })
    fake.poll.mockImplementation(async () => ({ ...await receipt.promise, providerTaskId: 'remote' }))
    fake.cancel.mockReturnValueOnce(cancelled.promise)
  }
  if (relation === 'downstream') {
    if (source === 'agent') expect(await invoke('run_downstream', { nodeId: a }, 'chain')).toMatchObject({ isError: false })
    else canvas.runDownstream({ canvasId, nodeId: a })
  } else {
    const { created: { groupId } } = ctx.canvas.apply(canvasId, [{ op: 'group', nodeIds: [a, b], tempId: 'groupId' }], person)
    assert.isDefined(groupId)
    if (source === 'agent') expect(await invoke('flow_run', { groupId }, 'group')).toMatchObject({ isError: false })
    else canvas.runGroup({ canvasId, groupId })
  }
  const { genTaskId, runId } = ctx.flows.nodeState(canvasId, a)!
  assert.isDefined(genTaskId)
  await vi.waitFor(() => {
    expect(fake.submit).toHaveBeenCalledOnce()
    if (stage === 'polling') expect(fake.poll).toHaveBeenCalledOnce()
    if (stage === 'succeeded') expect(ctx.flows.nodeState(canvasId, a)?.status).toBe('succeeded')
    if (stage === 'succeeded' || relation === 'independent') {
      expect(ctx.genTasks.get(ctx.flows.nodeState(canvasId, b)!.genTaskId!)?.status).toBe('submitting')
    }
  })
  async function cancel() {
    if (stop === 'run') return canvas.cancelRun({ runId })
    if (stop === 'panel') return new TaskQueueRemote(ctx).cancel({ taskId: genTaskId! })
    return invoke('cancel_task', { taskId: genTaskId }, 'stop')
  }
  const stopping = Promise.allSettled([cancel()])
  if (stage === 'polling') await vi.waitFor(() => { expect(fake.cancel).toHaveBeenCalledOnce() })
  else await stopping
  if (source === 'agent' && stage !== 'succeeded' && relation !== 'independent') expectRemaining(0.958)
  receipt.resolve(success)
  await vi.waitFor(() => { expect(ctx.flows.nodeState(canvasId, a)?.status).toBe('succeeded') })
  cancelled.resolve(undefined)
  ready.resolve(undefined)
  const [outcome] = await stopping
  if (stop === 'panel') expect(outcome).toMatchObject({ status: 'rejected', reason: { code: 'HUA_TASK_STATE_CONFLICT' } })
  if (stop === 'task') expect(outcome).toMatchObject({ status: 'fulfilled', value: { isError: true, error: { info: { code: 'HUA_TASK_STATE_CONFLICT' } } } })
  if (stop === 'run') expect(outcome.status).toBe('fulfilled')
  await vi.waitFor(() => { expect(ctx.flows.activeRuns(canvasId)).toHaveLength(0) })
  const count = relation === 'independent' && stop !== 'run' ? 2 : 1
  expect(fake.submit).toHaveBeenCalledTimes(count)
  expect(ctx.flows.effectiveOutput(canvasId, a)).toEqual([mediaObjectId])
  expect(ctx.flows.effectiveOutput(canvasId, b)).toEqual(count === 2 ? [mediaObjectId] : undefined)
  expect(ctx.genTasks.list().filter(task => task.status === 'succeeded').map(task => task.actualAmount)).toEqual(Array(count).fill(0.031))
  if (source === 'agent') {
    expect(usage().filter(group => group.metric === 'image')).toMatchObject([{ calls: count, costRef: count * 0.031 }])
    expectRemaining(1 - count * 0.031)
  }
})

it.each([
  ['agent', 'canvas', 'start'], ['canvas', 'agent', 'start'],
  ['agent', 'canvas', 'middle'], ['canvas', 'agent', 'middle'],
  ['agent', 'canvas', 'finished-root'], ['canvas', 'agent', 'finished-root'],
  ['agent', 'panel', 'middle'], ['canvas', 'panel', 'start'],
  ['canvas', 'canvas', 'submitting'], ['agent', 'canvas', 'submitting'],
  ['canvas', 'panel', 'submitting'], ['agent', 'panel', 'submitting'],
] as const)('%s 发起下游，%s 在 %s 停止后保留迟到成功且不再派发', async (source, stop, stage) => {
  const fake = provider()
  const { ctx, agent, invoke, a, b, usage } = await scene(fake)
  const canvasId = ctx.canvas.canvasForSession(sessionId)!
  const canvas = new CanvasImages(ctx)
  const panel = new TaskQueueRemote(ctx)
  agent.session.append('turn/start', { turn: 1 })
  const person = { author: 'person', clientId: 'canvas' } as const
  const { created: { c } } = ctx.canvas.apply(canvasId, [{
    op: 'add_node', tempId: 'c', node: { nodeType: 'image_generation', title: 'C', prompt: 'C', model: openAIImageSpec.key },
  }], person)
  assert.isDefined(c)
  ctx.canvas.apply(canvasId, [
    { op: 'connect', edge: { kind: 'media', source: a, target: b, targetSlot: 'inputImages' } },
    { op: 'connect', edge: { kind: 'media', source: b, target: c, targetSlot: 'inputImages' } },
  ], person)
  const bytes = Buffer.from(imagenOutput.bytesBase64Encoded, 'base64')
  const { id: mediaObjectId } = await ctx.mediaStore.importStream(ReadableStream.from([bytes]), { purpose: 'generation_output' })
  const success = { status: 'succeeded', outputs: [{ mediaObjectId }], usage: { images: 1, actualAmount: 0.031 } } as const
  const receipt = Promise.withResolvers<typeof success>()
  const cancelled = Promise.withResolvers<undefined>()
  const middle = stage === 'middle' || stage === 'finished-root'
  if (middle) fake.submit.mockResolvedValueOnce(success)
  if (stage === 'submitting') fake.submit.mockReturnValueOnce(receipt.promise)
  else {
    fake.submit.mockResolvedValueOnce({ status: 'running', providerTaskId: 'remote' })
    fake.poll.mockImplementation(async () => ({ ...await receipt.promise, providerTaskId: 'remote' }))
    fake.cancel.mockReturnValueOnce(cancelled.promise)
  }
  if (source === 'agent') expect(await invoke('run_downstream', { nodeId: a }, 'chain')).toMatchObject({ isError: false })
  else canvas.runDownstream({ canvasId, nodeId: a })
  const nodeId = middle ? b : a
  const count = middle ? 2 : 1
  await vi.waitFor(() => { expect(stage === 'submitting' ? fake.submit : fake.poll).toHaveBeenCalledOnce() })
  const { genTaskId } = ctx.flows.nodeState(canvasId, nodeId)!
  const { runId } = ctx.flows.nodeState(canvasId, stage === 'finished-root' ? a : nodeId)!
  assert.isDefined(genTaskId)
  async function cancel() {
    if (stop === 'canvas') return canvas.cancelRun({ runId })
    if (stop === 'agent') return invoke('cancel_task', { taskId: runId }, 'stop')
    return panel.cancel({ taskId: genTaskId! })
  }
  const stopping = Promise.allSettled([cancel()])
  if (stage === 'submitting' || stage === 'finished-root') await stopping
  else await vi.waitFor(() => { expect(fake.cancel).toHaveBeenCalledOnce() })
  receipt.resolve(success)
  await vi.waitFor(() => { expect(ctx.genTasks.get(genTaskId)?.status).toBe('succeeded') })
  cancelled.resolve(undefined)
  const [outcome] = await stopping
  if (outcome.status === 'rejected') {
    expect(stop).toBe('panel')
    expect(outcome.reason).toMatchObject({ code: 'HUA_TASK_STATE_CONFLICT' })
  } else if (stop === 'agent') expect(outcome.value).toMatchObject({ isError: false })
  const task = ctx.genTasks.get(genTaskId)!
  expect(task).toMatchObject({ resources: [{ mediaId: mediaObjectId }], actualAmount: 0.031 })
  expect(ctx.flows.effectiveOutput(canvasId, nodeId)).toEqual([mediaObjectId])
  ctx.emit('hua/task/settled', task, 'downloading')
  expect(ctx.flows.nodeState(canvasId, middle ? c : b)).toBeUndefined()
  expect(fake.submit).toHaveBeenCalledTimes(count)
  if (source === 'agent') expect(usage().filter(group => group.metric === 'image')).toMatchObject([{ calls: count, costRef: count * 0.031 }])
})

it.each([
  ['agent', false, 'cancelled'], ['canvas', false, 'cancelled'], ['agent', true, 'cancelled'], ['canvas', true, 'cancelled'],
  ['agent', false, 'succeeded'], ['canvas', true, 'succeeded'],
  ['agent', true, 'sibling'], ['canvas', false, 'sibling'],
] as const)('%s 发起下游，直接生成 %s，跨入口停止后子项拒收不换线且保留成功回执 %s', async (source, direct, outcome) => {
  const fake = provider()
  fake.backup = true
  const { ctx, agent, invoke, a, b, expectRemaining } = await scene(fake)
  ctx.huaPolicy.setDirect(agent.session, direct)
  agent.session.append('turn/start', { turn: 1 })
  const canvasId = ctx.canvas.canvasForSession(sessionId)!
  const canvas = new CanvasImages(ctx)
  const person = { author: 'person', clientId: 'canvas' } as const
  const targets = [b]
  if (outcome === 'sibling') {
    const { created: { c } } = ctx.canvas.apply(canvasId, [{
      op: 'add_node', tempId: 'c', node: { nodeType: 'image_generation', title: 'C', prompt: 'C', model: openAIImageSpec.key },
    }], person)
    assert.isDefined(c)
    targets.push(c)
  }
  ctx.canvas.apply(canvasId, targets.map(target => ({
    op: 'connect', edge: { kind: 'media', source: a, target, targetSlot: 'inputImages' },
  })), person)
  const bytes = Buffer.from(imagenOutput.bytesBase64Encoded, 'base64')
  const { id: mediaObjectId } = await ctx.mediaStore.importStream(ReadableStream.from([bytes]), { purpose: 'generation_output' })
  const success = { status: 'succeeded', outputs: [{ mediaObjectId }], usage: { images: 1, actualAmount: 0.031 } } as const
  const receipt = Promise.withResolvers<typeof success>()
  fake.submit.mockResolvedValueOnce(success)
  for (const _target of targets) fake.submit.mockReturnValueOnce(receipt.promise)
  fake.submit.mockResolvedValue(success)
  if (source === 'agent') expect(await invoke('run_downstream', { nodeId: a }, 'chain')).toMatchObject({ isError: false })
  else canvas.runDownstream({ canvasId, nodeId: a })
  const count = 1 + targets.length
  await vi.waitFor(() => { expect(fake.submit).toHaveBeenCalledTimes(count) })
  const { runId } = ctx.flows.nodeState(canvasId, outcome === 'sibling' ? targets[1]! : a)!
  const children = () => targets.map(node => ctx.genTasks.get(ctx.flows.nodeState(canvasId, node)!.genTaskId!))
  if (source === 'agent') await canvas.cancelRun({ runId })
  else expect(await invoke('cancel_task', { taskId: runId }, 'stop')).toMatchObject({ isError: false })
  expect(children()).toMatchObject(targets.map(() => ({ status: 'submitting' })))
  if (outcome === 'succeeded') receipt.resolve(success)
  else receipt.reject(new RetryableSubmissionRejection('rejected before acceptance'))
  await vi.waitFor(() => { expect(children().map(task => task?.status)).not.toContain('submitting') })
  expect(fake.submit).toHaveBeenCalledTimes(count)
  const status = outcome === 'succeeded' ? 'succeeded' : 'cancelled'
  expect(children()).toMatchObject(targets.map(() => ({ status, attempt: 1 })))
  expect(ctx.flows.effectiveOutput(canvasId, b)).toEqual(outcome === 'succeeded' ? [mediaObjectId] : undefined)
  if (source === 'agent') expectRemaining(outcome === 'succeeded' ? 0.938 : 0.969)
})

it('整组、子集、单节点交叠时各自复用仍活跃的原请求', async () => {
  const fake = provider()
  fake.submit.mockReturnValue(new Promise(() => {}))
  const { ctx, a, b } = await scene(fake)
  const canvasId = ctx.canvas.canvasForSession(sessionId)!
  const { created: { groupId } } = ctx.canvas.apply(canvasId, [
    { op: 'group', nodeIds: [a, b], tempId: 'groupId' },
  ], { author: 'person', clientId: 'canvas' })
  assert.isDefined(groupId)
  const canvas = new CanvasImages(ctx)
  const group = () => canvas.runGroup({ canvasId, groupId })
  const subset = () => canvas.runGroup({ canvasId, groupId, memberIds: [a] })
  const single = () => canvas.runNode({ canvasId, nodeId: a })
  const all = group()
  const part = subset()
  expect(group()).toEqual(all)
  const node = single()
  expect(canvas.runGroup({ canvasId, groupId, memberIds: [b, a] })).toEqual(all)
  const second = canvas.runNode({ canvasId, nodeId: b })
  canvas.runGroup({ canvasId, groupId, memberIds: [b] })
  expect(subset()).toEqual(part)
  expect(group()).toEqual(all)
  expect(canvas.runNode({ canvasId, nodeId: b })).toEqual(second)
  expect(single()).toEqual(node)
  expect(ctx.genTasks.list()).toHaveLength(6)
})

it.each([false, true])('整组部分成功按实际金额结算，重试只占用失败项的预算，直接生成 %s', async direct => {
  const fake = provider()
  const { ctx, agent, a, b, invoke, expectRemaining, ask, usage } = await scene(fake, 0.084)
  agent.session.append('turn/start', { turn: 1 })
  ctx.huaPolicy.setDirect(agent.session, direct)
  const canvasId = ctx.canvas.canvasForSession(sessionId)
  assert.isDefined(canvasId)
  const { created } = ctx.canvas.apply(canvasId, [
    { op: 'group', tempId: 'batch', nodeIds: [a, b] },
  ], { author: 'person', clientId: 'batch' })
  const bytes = Buffer.from(imagenOutput.bytesBase64Encoded, 'base64')
  const { id: mediaObjectId } = await ctx.mediaStore.importStream(ReadableStream.from([bytes]), { purpose: 'generation_output' })
  const success = { status: 'succeeded', outputs: [{ mediaObjectId }], usage: { images: 1, actualAmount: 0.025 } } as const
  const retry = Promise.withResolvers<Awaited<ReturnType<typeof fake.submit>>>()
  fake.submit.mockResolvedValueOnce(success)
    .mockRejectedValueOnce(new GenerationError('rejected', 'HUA_GEN_PROVIDER_FAILED', { submissionRejected: true }))
    .mockReturnValueOnce(retry.promise)
  expect(await invoke('flow_run', { groupId: created.batch }, 'batch')).toMatchObject({ isError: false })
  await vi.waitFor(() => {
    expect(ctx.genTasks.list({ statuses: ['succeeded'] })).toHaveLength(1)
    expect(ctx.genTasks.list({ statuses: ['failed'] })).toHaveLength(1)
  })
  const [done] = ctx.genTasks.list({ statuses: ['succeeded'] })
  const [failed] = ctx.genTasks.list({ statuses: ['failed'] })
  assert.isDefined(done)
  assert.isDefined(failed)
  expectRemaining(0.059)
  expect(await invoke('retry_task', { taskId: done.id }, 'skip')).toMatchObject({ isError: true })
  expect(await invoke('retry_task', { taskId: failed.id }, 'retry')).toMatchObject({ isError: false })
  await vi.waitFor(() => { expect(fake.submit).toHaveBeenCalledTimes(3) })
  expectRemaining(0.017)
  retry.resolve(success)
  await vi.waitFor(() => { expect(ctx.genTasks.get(failed.id)?.status).toBe('succeeded') })
  expect(ctx.genTasks.get(done.id)).toEqual(done)
  expect(ctx.genTasks.get(failed.id)?.attempt).toBe(2)
  expect(usage()).toHaveLength(2)
  expect(usage()).toContainEqual(expect.objectContaining({ metric: 'call', calls: 1, costRef: 0 }))
  expect(usage()).toContainEqual(expect.objectContaining({ metric: 'image', calls: 2, costRef: 0.05, currency: 'USD' }))
  expectRemaining(0.034)
  expect(ask).toHaveBeenCalledTimes(direct ? 0 : 2)
})

it('reserves the fifth group member after flow_run returns and transfers it when the first image settles', async () => {
  const fake = provider()
  const first = Promise.withResolvers<Awaited<ReturnType<typeof fake.submit>>>()
  fake.submit.mockReturnValueOnce(first.promise).mockReturnValue(new Promise<never>(() => {}))
  const { ctx, invoke, extra, runId, ask } = await groupScene(fake)
  expect(await invoke('generate_image', { nodeId: extra }, 'extra')).toMatchObject(budgetDenied)
  expect(ask).toHaveBeenCalledTimes(2)
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const { id: mediaObjectId } = await ctx.mediaStore.importStream(ReadableStream.from([bytes]), { purpose: 'generation_output' })
  first.resolve({ status: 'succeeded', outputs: [{ mediaObjectId }], usage: { images: 1 } })
  await vi.waitFor(() => { expect(fake.submit).toHaveBeenCalledTimes(5) })
  const fifth = ctx.flows.status(runId).nodes.at(-1)
  expect(fifth?.status).toBe('running')
  expect(fifth?.genTaskId).toBeTypeOf('string')
  expect(await invoke('check_task', { taskId: runId }, 'flow-charge')).toMatchObject({
    value: { kind: 'flow', cost: { amount: 0.042, currency: 'USD', unknownSpend: true, reference: true } },
  })
  expect(await invoke('generate_image', { nodeId: extra }, 'again')).toMatchObject(budgetDenied)
  expect(fake.submit).toHaveBeenCalledTimes(5)
})

it('restores the queued group reservation with four running tasks and releases it on cancellation', async () => {
  const fake = provider()
  fake.submit.mockImplementation(async () => ({
    status: 'running' as const, providerTaskId: `remote-${fake.submit.mock.calls.length}`, retryAfterMs: 60_000,
  }))
  const before = await groupScene(fake)
  await vi.waitFor(() => { expect(before.ctx.genTasks.list({ statuses: ['running'] })).toHaveLength(4) })
  const saved = await before.snapshot()
  await before.ctx.fiber.dispose()
  const after = await boot(fake, saved, 0.21)
  expect(await after.invoke('generate_image', { nodeId: before.extra }, 'extra')).toMatchObject(budgetDenied)
  expect(fake.submit).toHaveBeenCalledTimes(4)
  await after.ctx.flows.cancel(before.runId)
  expect(after.ctx.flows.status(before.runId).nodes.map(node => node.status)).toEqual(Array(5).fill('cancelled'))
  after.expectRemaining(0.21)
  expect(fake.submit).toHaveBeenCalledTimes(4)
})

it('restores an unanswered approval without submitting or granting the next call', async () => {
  const fake = provider()
  const before = await scene(fake)
  const answer = Promise.withResolvers<'cancelled'>()
  before.ask.mockReturnValueOnce(answer.promise)
  const pending = before.generate(before.a)
  await vi.waitFor(() => { expect(before.ask).toHaveBeenCalledOnce() })
  const saved = await before.snapshot()
  answer.resolve('cancelled')
  await pending
  await before.ctx.fiber.dispose()
  const after = await boot(fake, saved)
  const audit = (await after.agent.session.readEvents()).flatMap(event => event.type === 'hua/approval' ? [event.data] : [])
  expect(audit).toMatchObject([{ stage: 'request', callId: 'call-1', estimate: { amount: 0.042 } }])
  expect(after.ask).not.toHaveBeenCalled()
  after.ask.mockResolvedValueOnce('rejected')
  expect(await after.generate(before.a)).toMatchObject({ error: { code: 'HUA_POLICY_APPROVAL_DENIED' } })
  expect(after.ask).toHaveBeenCalledOnce()
  expect(after.ctx.genTasks.list()).toEqual([])
  expect(fake.submit).not.toHaveBeenCalled()
  expect(after.receipts()).toEqual([])
  expect(after.usage()).toEqual([])
})

it.each([false, true])('looks up an unconfirmed submission without sending the provider request again (direct %s)', async direct => {
  const fake = provider()
  fake.submit.mockReturnValueOnce(new Promise<never>(() => {}))
  const before = await scene(fake)
  before.ctx.huaPolicy.setDirect(before.agent.session, direct)
  expect((await before.generate(before.a)).message.isError).toBe(false)
  await vi.waitFor(() => { expect(fake.submit).toHaveBeenCalledOnce() })
  const [task] = before.ctx.genTasks.list()
  assert.isDefined(task)
  expect(task.status).toBe('submitting')
  before.expectRemaining(0.958)
  const saved = await before.snapshot()
  await before.ctx.fiber.dispose()
  const after = await boot(fake, saved)
  await vi.waitFor(() => { expect(after.receipts()).toEqual(['delivered']) })
  await after.agent.whenIdle()
  expect(after.ctx.huaPolicy.direct(after.agent.session)).toBe(direct)
  const { id: taskId } = task
  expect(after.ctx.genTasks.list()).toMatchObject([{ id: taskId, status: 'unknown', attempt: 1, estimate: task.estimate }])
  after.expectRemaining(0.958)
  expect(await after.invoke('check_task', { taskId }, 'check')).toMatchObject({ value: { taskId, status: 'unknown' } })
  expect(await after.invoke('retry_task', { taskId }, 'unsafe-retry')).toMatchObject({
    isError: true, error: { info: { code: 'HUA_TASK_STATE_CONFLICT' } },
  })
  expect(await after.notices()).toEqual([{ taskId, statusVersion: task.statusVersion + 1, result: { serviceName: binding.upstream } }])
  expect(after.requests()).toHaveLength(1)
  expect(JSON.stringify(after.requests()[0]?.messages)).toContain('请勿自动重试')
  expect(after.ask).not.toHaveBeenCalled()
  expect(fake.submit).toHaveBeenCalledOnce()
  expect(after.usage()).toEqual([])

  const charge = {
    sessionId, taskId, callRef: `generation:${taskId}:1:charge`, source: task.source, modelKey: task.model,
    metric: 'image', quantity: 1, currency: 'USD', costRef: 0.031, latencyMs: 1, outcome: 'succeeded',
  } as const
  recordUsage(after.ctx, charge)
  recordUsage(after.ctx, charge)
  after.expectRemaining(0.969)
  expect(after.usage()).toMatchObject([{ costRef: 0.031, calls: 1 }])
  expect(fake.submit).toHaveBeenCalledOnce()
})

it('keeps the successful attempt reserved across usage failures and settles it once after restart', async () => {
  const fake = provider()
  const before = await scene(fake, 0.042)
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const { id: mediaObjectId } = await before.ctx.mediaStore.importStream(ReadableStream.from([bytes]), { purpose: 'generation_output' })
  fake.submit.mockResolvedValue({
    status: 'succeeded', outputs: [{ mediaObjectId }], usage: { images: 1, actualAmount: 0.042 },
  })
  before.ctx.huaDb.transaction(db => {
    db.exec(`
      CREATE TRIGGER fail_charge BEFORE INSERT ON usage_records WHEN NEW.cost_ref IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'usage unavailable'); END`)
  })
  expect((await before.generate(before.a)).message.isError).toBe(false)
  await vi.waitFor(() => { expect(before.receipts()).toEqual(['delivered']) })
  await before.agent.whenIdle()
  expect(before.ctx.genTasks.list()).toMatchObject([{ status: 'succeeded' }])
  const [charge] = before.ctx.huaDb.read(db => tasks.readPendingCharges(db, sessionId))
  assert.isDefined(charge)
  expect(charge).toMatchObject({ costRef: 0.042, callRef: `generation:${charge.taskId}:1:charge` })
  const denied = { error: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } }
  expect(await before.generate(before.b)).toMatchObject(denied)
  expect(before.usage()).toEqual([])
  const saved = await before.snapshot()
  await before.ctx.fiber.dispose()
  const after = await boot(fake, saved, 0.042)
  expect(await after.generate(before.b)).toMatchObject(denied)
  expect(after.usage()).toEqual([])
  after.ctx.huaDb.transaction(db => { db.exec('DROP TRIGGER fail_charge') })
  expect(await after.generate(before.b)).toMatchObject(denied)
  expect(after.ctx.huaDb.read(db => tasks.readPendingCharges(db))).toEqual([])
  expect(after.usage()).toMatchObject([{ costRef: 0.042, calls: 1 }])
  recordUsage(after.ctx, charge)
  expect(after.usage()).toMatchObject([{ costRef: 0.042, calls: 1 }])
  expect(fake.submit).toHaveBeenCalledOnce()
})

it('keeps a late charge after timeout through ledger failure and restart without another submission', async () => {
  const fake = provider()
  const budget = 0.084
  const before = await scene(fake, budget, 250)
  const gate = Promise.withResolvers<Awaited<ReturnType<tasks.GenTaskDependencies['submit']>>>()
  fake.submit.mockReturnValueOnce(gate.promise)
  before.ctx.huaDb.transaction(db => {
    db.exec(`
      CREATE TRIGGER fail_receipt BEFORE INSERT ON gen_task_pending_charges
      BEGIN SELECT RAISE(ABORT, 'unavailable'); END;
      CREATE TRIGGER fail_charge BEFORE INSERT ON usage_records WHEN NEW.cost_ref IS NOT NULL
      BEGIN SELECT RAISE(ABORT, 'unavailable'); END`)
  })
  expect((await before.generate(before.a)).message.isError).toBe(false)
  await vi.waitFor(() => { expect(before.ctx.genTasks.list()).toMatchObject([{ attempt: 1, status: 'unknown' }]) })
  await before.agent.whenIdle()
  const [task] = before.ctx.genTasks.list()
  assert.isDefined(task)
  gate.resolve({ status: 'succeeded', outputs: [{ url: 'https://fake.invalid/late.png' }], usage: { actualAmount: 0.060 } })
  const pending = () => before.ctx.huaDb.read(db => tasks.readPendingCharges(db, sessionId))
  const callRef = `generation:${task.id}:1:charge`
  await vi.waitFor(() => { expect(pending()).toMatchObject([{ callRef, costRef: 0.060 }]) })
  before.ctx.huaDb.transaction(db => { db.exec('DROP TRIGGER fail_receipt') })
  const denied = { error: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } }
  expect(await before.generate(before.b)).toMatchObject(denied)
  before.expectRemaining(0.024)
  expect(before.usage()).toEqual([])
  before.ctx.huaDb.transaction(db => { db.exec('DROP TRIGGER fail_charge') })
  const saved = await before.snapshot()
  await before.ctx.fiber.dispose()
  const after = await boot(fake, saved, budget)
  expect(await after.generate(before.b)).toMatchObject(denied)
  after.expectRemaining(0.024)
  expect(after.ctx.huaDb.read(db => tasks.readPendingCharges(db))).toEqual([])
  expect(after.usage()).toMatchObject([{ calls: 1, costRef: 0.060 }])
  expect(after.ctx.genTasks.list()).toMatchObject([{ id: task.id, attempt: 1, status: 'unknown' }])
  expect(fake.submit).toHaveBeenCalledOnce()
  expect(fake.queryByToken).not.toHaveBeenCalled()
})

it.each(['poll', 'start', 'token', 'inline'] as const)('reserves the higher actual cost when a %s receipt cannot be saved', async path => {
  const fake = provider()
  const budget = 0.084
  const initial = await scene(fake, budget)
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const { id: mediaObjectId } = await initial.ctx.mediaStore.importStream(ReadableStream.from([bytes]), { purpose: 'generation_output' })
  const success = { status: 'succeeded', outputs: [{ mediaObjectId }], usage: { images: 1, actualAmount: 0.060 } } as const
  if (path === 'poll') {
    fake.submit.mockResolvedValueOnce({ status: 'running', providerTaskId: 'remote' })
    fake.poll.mockResolvedValue({ ...success, providerTaskId: 'remote' })
  } else if (path === 'token') {
    fake.submit.mockReturnValueOnce(new Promise<never>(() => {}))
    fake.queryByToken.mockResolvedValueOnce(success)
  } else if (path === 'inline') {
    fake.submit.mockResolvedValueOnce({ ...success, outputs: [{ url: 'data:image/png;base64,' + bytes.toString('base64') }] })
  } else fake.submit.mockResolvedValueOnce(success)
  initial.ctx.huaDb.transaction(db => {
    db.exec(`
      CREATE TRIGGER fail_receipt BEFORE INSERT ON gen_task_pending_charges
      BEGIN SELECT RAISE(ABORT, 'unavailable'); END`)
  })
  expect((await initial.generate(initial.a)).message.isError).toBe(false)
  await vi.waitFor(() => { expect(fake.submit).toHaveBeenCalledOnce() })
  let before: Awaited<ReturnType<typeof boot>> = initial
  if (path === 'token') {
    const interrupted = await initial.snapshot()
    await initial.ctx.fiber.dispose()
    before = await boot(fake, interrupted, budget)
    await vi.waitFor(() => { expect(fake.queryByToken).toHaveBeenCalledOnce() })
  }
  await vi.waitFor(() => {
    expect(before.ctx.genTasks.list()).toMatchObject([{
      attempt: 1, errorCode: 'HUA_TASK_PERSISTENCE_FAILED',
      ...path === 'poll' ? { status: 'running', providerTaskId: 'remote' } : { status: 'submitting' },
    }])
    if (path === 'inline') {
      const result = before.ctx.huaDb.read(db => db.get('SELECT provider_result_json FROM gen_tasks'))
      expect(result?.provider_result_json).toContain(mediaObjectId)
    }
  })
  const [task] = before.ctx.genTasks.list()
  assert.isDefined(task)
  expect(before.ctx.huaDb.read(db => tasks.readPendingCharges(db))).toEqual([])
  expect(before.ctx.huaDb.read(db => db.all('SELECT operation FROM usage_records'))).toEqual(path === 'poll' ? [{ operation: 'start' }] : [])
  before.ctx.huaDb.transaction(db => { db.exec('DROP TRIGGER fail_receipt') })
  const denied = { error: { code: 'HUA_POLICY_BUDGET_EXCEEDED' } }
  expect(await before.generate(initial.b)).toMatchObject(denied)
  before.expectRemaining(0.024)
  const saved = await before.snapshot()
  await before.ctx.fiber.dispose()

  const after = await boot(fake, saved, budget)
  await vi.waitFor(() => { expect(after.receipts()).toEqual(['delivered']) })
  await after.agent.whenIdle()
  expect(after.ctx.genTasks.list()).toMatchObject([{ id: task.id, status: 'succeeded', attempt: 1 }])
  expect(await after.generate(initial.b)).toMatchObject(denied)
  after.expectRemaining(0.024)
  expect(after.ctx.huaDb.read(db => tasks.readPendingCharges(db))).toEqual([])
  expect(after.ctx.huaDb.read(db => db.all('SELECT call_ref, operation, cost_ref FROM usage_records WHERE cost_ref IS NOT NULL')))
    .toEqual([{ call_ref: `generation:${task.id}:1:charge`, operation: path === 'poll' ? 'poll' : 'start', cost_ref: 0.060 }])
  expect(fake.poll.mock.calls.map(([, context]) => context.providerTaskId)).toEqual(path === 'poll' ? ['remote', 'remote'] : [])
  expect(fake.queryByToken).toHaveBeenCalledTimes(path === 'token' ? 1 : 0)
  expect(fake.submit).toHaveBeenCalledOnce()
})

it('counts the actual charge once while the task downloads and after restart', async () => {
  const fake = provider(new Promise<never>(() => {}))
  const before = await scene(fake)
  fake.submit.mockResolvedValueOnce({
    status: 'succeeded', outputs: [{ url: 'https://fake.invalid/result.png' }], usage: { images: 1, actualAmount: 0.025 },
  })
  const finish = Promise.withResolvers<undefined>()
  before.agent.ctx.on('tools/post-execute', async (exec, _result, next) => {
    if (exec.name === 'generate_image') await finish.promise
    return next()
  })
  const pending = before.generate(before.a)
  try {
    await vi.waitFor(() => { expect(before.ctx.genTasks.list()).toMatchObject([{ status: 'downloading' }]) })
    expect(before.usage()).toMatchObject([{ costRef: 0.025 }])
    before.expectRemaining(0.975)
  } finally {
    finish.resolve(undefined)
    await pending
  }
  before.expectRemaining(0.975)
  const [task] = before.ctx.genTasks.list()
  assert.isDefined(task)
  const key = `generation:${task.id}:1`
  before.ctx.huaDb.transaction(db => db.run('UPDATE usage_records SET call_ref=? WHERE call_ref=?',
    [`${key}:start:legacy`, `${key}:charge`]))
  const saved = await before.snapshot()
  await before.ctx.fiber.dispose()
  const after = await boot(fake, saved)
  recordUsage(after.ctx, {
    sessionId, taskId: task.id, callRef: `${key}:charge`, source: task.source, modelKey: task.model,
    metric: 'image', quantity: 1, currency: 'USD', costRef: 0.025, latencyMs: 1, outcome: 'succeeded',
  })
  after.expectRemaining(0.975)
  expect(after.usage()).toMatchObject([{ costRef: 0.025, calls: 1 }])
  expect(await after.invoke('check_task', { taskId: task.id }, 'cost')).toMatchObject({
    value: { cost: { amount: 0.025, currency: 'USD', unknownSpend: false, reference: true } },
  })
  expect(fake.submit).toHaveBeenCalledOnce()
})

it('deduplicates unconfirmed notices and re-quotes only the failed shot on explicit continuation', async () => {
  const fake = provider()
  type Receipt = Awaited<ReturnType<typeof fake.submit>>
  const first = Promise.withResolvers<Receipt>()
  const second = Promise.withResolvers<Receipt>()
  const redo = Promise.withResolvers<Receipt>()
  fake.submit.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise).mockReturnValueOnce(redo.promise)
  const before = await scene(fake)
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const { id: mediaObjectId } = await before.ctx.mediaStore.importStream(ReadableStream.from([bytes]), { purpose: 'generation_output' })
  const success = { status: 'succeeded', outputs: [{ mediaObjectId }], usage: { images: 1 } } as const
  expect((await before.generate(before.a)).message.isError).toBe(false)
  expect((await before.generate(before.b)).message.isError).toBe(false)
  await vi.waitFor(() => { expect(fake.submit).toHaveBeenCalledTimes(2) })

  before.expectRemaining(0.916)

  // Session 已刷盘，收据写入方没有收到确认。重启时应只补收据。
  const flush = before.ctx.sessions.flush.bind(before.ctx.sessions)
  const unconfirmed = vi.spyOn(before.ctx.sessions, 'flush').mockImplementation(async session => {
    await flush(session)
    return false
  })
  first.resolve(success)
  second.reject(new GenerationError('rejected', 'HUA_GEN_PROVIDER_FAILED', { submissionRejected: true }))
  await vi.waitFor(() => { expect(before.receipts()).toEqual(['unknown', 'unknown']) })
  await before.agent.whenIdle()
  unconfirmed.mockRestore()
  const done = before.ctx.genTasks.list({ statuses: ['succeeded'] })[0]
  const failed = before.ctx.genTasks.list({ statuses: ['failed'] })[0]
  assert.isDefined(done)
  assert.isDefined(failed)
  expect(done.origin).toMatchObject({ nodeId: before.a })
  expect(failed.origin).toMatchObject({ nodeId: before.b })
  const seen = await before.notices()
  expect(seen).toHaveLength(2)
  expect(seen).toEqual(expect.arrayContaining([done, failed].map(task => ({ taskId: task.id, statusVersion: task.statusVersion, result: { serviceName: binding.upstream } }))))
  before.expectRemaining(0.958)
  const charged = before.usage()
  expect(charged).toContainEqual(expect.objectContaining({ currency: 'USD', costRef: 0.042 }))
  const saved = await before.snapshot()
  await before.ctx.fiber.dispose()

  const after = await boot(fake, saved)
  await vi.waitFor(() => { expect(after.receipts()).toEqual(['delivered', 'delivered']) })
  await after.agent.whenIdle()
  expect(after.requests()).toHaveLength(0)
  expect(await after.notices()).toEqual(seen)
  expect(after.usage()).toEqual(charged)
  after.expectRemaining(0.958)
  expect(after.ctx.genTasks.list()).toHaveLength(2)
  expect(after.ask).not.toHaveBeenCalled()
  expect(fake.submit).toHaveBeenCalledTimes(2)
  for (const task of [done, failed]) {
    expect(await after.invoke('check_task', { taskId: task.id }, 'read-' + task.id)).toMatchObject({
      value: { taskId: task.id, status: task.status, resultIds: task === done ? [mediaObjectId] : [] },
    })
  }
  const retry = await after.generate(before.b)
  expect(retry.message.isError).toBe(false)
  const retryId = retry.message.source.callId
  expect(['call-1', 'call-2']).not.toContain(retryId)
  expect(after.ask).toHaveBeenCalledOnce()
  expect((await after.agent.session.readEvents()).flatMap(event => event.type === 'hua/approval' && event.data.stage === 'request'
    ? [[event.data.callId, event.data.target, event.data.sessionSpent?.amount]] : []))
    .toEqual([['call-1', before.a, 0], ['call-2', before.b, 0], [retryId, before.b, 0.042]])
  redo.resolve(success)
  await vi.waitFor(() => { expect(after.receipts()).toEqual(['delivered', 'delivered', 'delivered']) })
  await after.agent.whenIdle()
  expect(after.ctx.genTasks.get(done.id)).toEqual(done)
  expect(after.ctx.genTasks.get(failed.id)).toEqual(failed)
  const retried = after.ctx.genTasks.list().filter(task => task.id !== done.id && task.id !== failed.id)
  expect(retried).toMatchObject([{ status: 'succeeded', origin: { nodeId: before.b, initiator: { callId: retryId } } }])
  expect(await after.notices()).toEqual([...seen, { taskId: retried[0]!.id, statusVersion: retried[0]!.statusVersion, result: { serviceName: binding.upstream } }])
  expect(fake.submit).toHaveBeenCalledTimes(3)
  expect(after.usage()).toContainEqual(expect.objectContaining({ currency: 'USD', costRef: 0.084 }))
}, 20_000)

it('restores the original running task until cancellation is confirmed and notifies only once', async () => {
  const fake = provider()
  fake.submit.mockResolvedValueOnce({ status: 'running', providerTaskId: 'remote', retryAfterMs: 60_000 })
  const confirmation = Promise.withResolvers<undefined>()
  fake.cancel.mockReturnValueOnce(confirmation.promise)
  const before = await scene(fake)
  expect((await before.generate(before.a)).message.isError).toBe(false)
  await vi.waitFor(() => { expect(before.ctx.genTasks.list()).toMatchObject([{ status: 'running' }]) })
  const taskId = before.ctx.genTasks.list()[0]!.id
  const pending = before.invoke('cancel_task', { taskId }, 'cancel')
  await vi.waitFor(() => { expect(fake.cancel).toHaveBeenCalledOnce() })
  expect(before.receipts()).toEqual([])
  before.expectRemaining(0.958)
  const saved = await before.snapshot()
  const charged = before.usage()
  confirmation.resolve(undefined)
  await pending
  await vi.waitFor(() => { expect(before.receipts()).toEqual(['delivered']) })
  await before.agent.whenIdle()
  await before.ctx.fiber.dispose()

  const after = await boot(fake, saved)
  expect(await after.invoke('check_task', { taskId }, 'read')).toMatchObject({ value: { taskId, status: 'running' } })
  after.expectRemaining(0.958)
  expect(fake.cancel).toHaveBeenCalledOnce()
  expect(after.usage()).toEqual(charged)
  expect(await after.notices()).toEqual([])
  expect(await after.invoke('cancel_task', { taskId }, 'confirm')).toMatchObject({ value: { taskId, status: 'cancelled' } })
  await vi.waitFor(() => { expect(after.receipts()).toEqual(['delivered']) })
  await after.agent.whenIdle()
  expect(await after.invoke('cancel_task', { taskId }, 'repeat')).toMatchObject({
    isError: true, error: { info: { code: 'HUA_TASK_STATE_CONFLICT' } },
  })
  expect(after.ctx.genTasks.list()).toMatchObject([{ id: taskId, status: 'cancelled', attempt: 1 }])
  expect(fake.cancel.mock.calls.map(([, context]) => context.providerTaskId)).toEqual(['remote', 'remote'])
  expect(fake.submit).toHaveBeenCalledOnce()
  expect(after.ask).not.toHaveBeenCalled()
  expect(after.requests()).toHaveLength(1)
  expect(await after.notices()).toEqual([{ taskId, statusVersion: after.ctx.genTasks.get(taskId)!.statusVersion, result: { serviceName: binding.upstream } }])
  expect(after.usage()).toMatchObject([{ calls: 2, costRef: 0 }])
  after.expectRemaining(1)
})

const googleError = { code: 400, status: 'INVALID_ARGUMENT' }
const veoModel = 'video/google/veo-3.1-generate-preview'
const videoResponse = {
  generateVideoResponse: { generatedSamples: [{ video: { uri: 'https://example.test/video.mp4' } }] },
}
const imagenOutput = {
  bytesBase64Encoded: 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=',
  mimeType: 'image/png',
}

it.each([
  { kind: 'video', body: '{"name":"operations/B","done":false}', retry: false },
  { kind: 'video', body: '{"name":"operations/A","done":true,"response":{}}', retry: false },
  { kind: 'image', body: '{"predictions":', retry: false },
  { kind: 'image', body: JSON.stringify({ error: googleError, predictions: [imagenOutput] }), retry: false },
  { kind: 'image', body: JSON.stringify({ error: googleError }), retry: true },
  { kind: 'video', body: '{"name":"operations/A","done":true,"error":{"code":3}}', retry: true },
])('checks the Google HTTP receipt before approving retry_task for $body', async ({ kind, body, retry }) => {
  const imagen = kind === 'image'
  const model = imagen ? 'image/google/imagen-4.0-generate-001' : veoModel
  const spec = GOOGLE_GENAI_MODEL_SPECS.find(item => item.key === model)
  assert.isDefined(spec)
  const caller = imagen ? createGoogleGenaiImageCallers().find(item => item.key === spec.key)
    : new GoogleVeoCaller(spec.key)
  assert.isDefined(caller)
  await checkHttpRetry(spec, caller, body, retry, { poll: !imagen })
})

it.each([
  { status: 400, receipt: { name: 'operations/A', done: false }, retry: false },
  { status: 429, receipt: { name: 'operations/A', done: false }, retry: false },
  { status: 400, receipt: { name: 'operations/A', done: true, response: videoResponse }, retry: false },
  { status: 200, receipt: { error: googleError, response: videoResponse }, retry: false },
  { status: 429, receipt: { error: { code: 429, status: 'RESOURCE_EXHAUSTED' }, name: 'operations/A' }, retry: false },
  { status: 400, receipt: { error: googleError }, retry: true },
])('checks the Veo POST receipt before approving retry_task for HTTP $status $receipt', async ({ status, receipt, retry }) => {
  const spec = GOOGLE_GENAI_MODEL_SPECS.find(item => item.key === veoModel)
  assert.isDefined(spec)
  await checkHttpRetry(spec, new GoogleVeoCaller(spec.key), JSON.stringify(receipt), retry, { status })
})

for (const caller of createGoogleGenaiImageCallers()) {
  const spec = GOOGLE_GENAI_MODEL_SPECS.find(item => item.key === caller.key)
  assert.isDefined(spec)
  const imagen = caller.key === 'image/google/imagen-4.0-generate-001'
  const filtered = imagen ? { raiFilteredReason: 'blocked' } : { finishReason: 'IMAGE_SAFETY' }
  const data = imagenOutput.bytesBase64Encoded
  const missingMime = imagen
    ? { bytesBase64Encoded: data }
    : { finishReason: 'STOP', content: { parts: [{ inlineData: { data } }] } }
  const filteredImage = imagen
    ? { ...filtered, ...imagenOutput }
    : { ...filtered, content: { parts: [{ inlineData: { data, mimeType: 'image/png' } }] } }
  const results = imagen ? 'predictions' : 'candidates'
  it.each([
    { name: 'filtered and missing MIME type', entries: [filtered, missingMime] },
    { name: 'unconfirmed and filtered', entries: [{}, filtered] },
    { name: 'image inside a filtered result', entries: [filteredImage] },
    { name: 'only filtered candidates', entries: [filtered, filtered] },
  ])(`blocks retry_task before approval for ${spec.displayName} with $name`, async ({ entries }) => {
    await checkHttpRetry(spec, caller, JSON.stringify({ [results]: entries }), false, { count: entries.length })
  })
  it(`allows approval for a whole-request rejection from ${spec.displayName}`, async () => {
    const rejection = imagen ? { error: googleError } : { promptFeedback: { blockReason: 'SAFETY' } }
    await checkHttpRetry(spec, caller, JSON.stringify(rejection), true, { count: 2 })
  })
}

const seedreamError = { code: 'OutputImageSensitiveContentDetected' }
for (const spec of VOLCENGINE_SEEDREAM_SPECS) {
  const caller = createVolcengineArkSeedreamCallers().find(item => item.key === spec.key)
  assert.isDefined(caller)
  it.each([
    { body: '{"data":', retry: false },
    { body: '{"data":[]}', retry: false },
    { body: '{"data":[{"url":"http://fake.invalid/image.png"}]}', retry: false },
    { body: '{"error":{}}', retry: false },
    { body: JSON.stringify({ error: seedreamError, data: [{ b64_json: imagenOutput.bytesBase64Encoded }] }), retry: false },
    { body: JSON.stringify({ error: seedreamError, usage: { generated_images: 1 } }), retry: false },
    { body: JSON.stringify({ data: [{ error: seedreamError }, { url: 'https://fake.invalid/a.png' }] }), retry: false },
    { body: JSON.stringify({ data: [{ error: seedreamError }] }), retry: false },
  ])(`checks the ${spec.displayName} HTTP receipt before approving retry_task for $body`, async ({ body, retry }) => {
    await checkHttpRetry(spec, caller, body, retry)
  })

  for (const status of [200, 400]) {
    it.each([
      {
        name: 'an image and billed usage',
        receipt: { error: seedreamError, data: [{ url: 'https://cdn.example.test/outputs/a.png' }], usage: { generated_images: 1 } },
      },
      { name: 'a task ID', receipt: { error: seedreamError, id: 'task-123' } },
      {
        name: 'a refused candidate with token usage',
        receipt: { data: [{ error: seedreamError }], usage: { output_tokens: 1024, total_tokens: 1034 } },
      },
      { name: 'an unrecognized field', receipt: { error: seedreamError, extra: true } },
      { name: 'an unrecognized error', receipt: { error: { code: 'UnknownError' } } },
      { name: 'a missing code', receipt: { error: {} } },
    ])(`blocks ${spec.displayName} retry_task for HTTP ${status} with $name`, async ({ receipt }) => {
      await checkHttpRetry(spec, caller, JSON.stringify(receipt), false, { status })
    })

    it(`allows ${spec.displayName} retry_task for HTTP ${status} with a whole-request refusal`, async () => {
      await checkHttpRetry(spec, caller, JSON.stringify({ error: seedreamError }), true, { status })
    })
  }

  it(`blocks ${spec.displayName} retry_task for HTTP 429 with a task ID`, async () => {
    const body = JSON.stringify({ error: { code: 'RateLimitExceeded' }, id: 'task-123' })
    await checkHttpRetry(spec, caller, body, false, { status: 429 })
  })
}

const arkId = 'cgt-fixture-001'
const arkVideo = { id: arkId, status: 'succeeded', content: { video_url: 'https://media.example.test/video.mp4' } }
const arkError = { code: 'InvalidParameter', message: 'invalid' }

it.each([
  { status: 400, receipt: arkVideo, retry: false },
  { status: 200, receipt: { ...arkVideo, error: arkError }, retry: false },
  { status: 429, receipt: { id: arkId, error: { code: 'RateLimitExceeded' } }, retry: false },
  { status: 400, receipt: { error: arkError }, retry: true },
])('checks Seedance HTTP $status before allowing a new submission', async ({ status, receipt, retry }) => {
  const caller = new VolcengineArkSeedanceCaller(volcengineSeedance20Spec.key, { GenerationError })
  await checkHttpRetry(volcengineSeedance20Spec, caller, JSON.stringify(receipt), retry, { status, backup: true })
})

it.each([true, false])('checks a failed Seedance poll with output present = %s', async output => {
  const caller = new VolcengineArkSeedanceCaller(volcengineSeedance20Spec.key)
  const receipt = { id: arkId, status: 'failed', error: arkError, ...(output && { content: arkVideo.content }) }
  await checkHttpRetry(volcengineSeedance20Spec, caller, JSON.stringify(receipt), !output, { poll: true })
})

const openAICaller = createCaller(({ transport }) => ({ transport, url: new URL('https://fake.invalid/v1/images/generations') }))
const openAIOutput = { data: [{ b64_json: imagenOutput.bytesBase64Encoded }] }
it.each([
  ['agent', false], ['panel', false], ['agent', true], ['panel', true],
] as const)('%s 按生成任务 ID 停止后，首个 POST 返回 429 不再换线，直接生成 %s', async (stop, direct) => {
  const receipt = Promise.withResolvers<Response>()
  const request = vi.fn<HttpTransport['request']>().mockReturnValueOnce(receipt.promise).mockResolvedValue(Response.json(openAIOutput))
  const { ctx, agent, invoke, a, expectRemaining } = await scene(provider(undefined, {
    spec: openAIImageSpec, caller: openAICaller, transport: { request }, backup: true,
  }))
  agent.session.append('turn/start', { turn: 1 })
  ctx.huaPolicy.setDirect(agent.session, direct)
  expect(await invoke('generate_image', { nodeId: a }, 'create')).toMatchObject({ isError: false })
  await vi.waitFor(() => { expect(request).toHaveBeenCalledOnce() })
  const taskId = ctx.genTasks.list()[0]!.id
  if (stop === 'panel') await expect(new TaskQueueRemote(ctx).cancel({ taskId })).rejects.toMatchObject({ code: 'HUA_TASK_STATE_CONFLICT' })
  else expect(await invoke('cancel_task', { taskId }, 'stop')).toMatchObject({ isError: true, error: { info: { code: 'HUA_TASK_STATE_CONFLICT' } } })
  expect(ctx.genTasks.get(taskId)?.status).toBe('submitting')
  receipt.resolve(Response.json({ error: { type: 'rate_limit_error' } }, { status: 429 }))
  await vi.waitFor(() => { expect(ctx.genTasks.get(taskId)?.status).not.toBe('submitting') })
  expect(request.mock.calls.map(([, init]) => init?.method)).toEqual(['POST'])
  expect(ctx.genTasks.get(taskId)).toMatchObject({ status: 'cancelled', attempt: 1 })
  expectRemaining(1)
})

it.each([
  { status: 400, receipt: openAIOutput, backup: false, retry: false },
  { status: 429, receipt: openAIOutput, backup: false, retry: false },
  { status: 429, receipt: openAIOutput, backup: true, retry: false },
  { status: 429, receipt: { ...openAIOutput, error: { type: 'rate_limit_error' } }, backup: true, retry: false },
  { status: 400, receipt: { error: { type: 'invalid_request_error' } }, backup: false, retry: true },
])('checks OpenAI Images HTTP $status with backup = $backup and retry = $retry', async ({ status, receipt, backup, retry }) => {
  await checkHttpRetry(openAIImageSpec, openAICaller, JSON.stringify(receipt), retry, { status, backup })
})

it.each(['failed', 'failed with task ID', 'exception', 'HTTP 429'])('blocks both retry paths after an unmarked first POST returns %s', async outcome => {
  const caller: ModelCaller = {
    format: openAICaller.format, key: openAIImageSpec.key,
    async start(_task, { transport }) {
      const response = await transport.request('https://fake.invalid/generate', { method: 'POST' })
      if (response.status === 429) throw new ProviderCallerError('limited', 'HUA_GEN_PROVIDER_RETRYABLE', { statusCode: 429 })
      if (outcome === 'exception') throw new GenerationError('failed', 'HUA_GEN_PROVIDER_FAILED')
      return { status: 'failed', ...(outcome === 'failed with task ID' && { providerTaskId: 'remote' }) }
    },
  }
  await checkHttpRetry(openAIImageSpec, caller, '{}', false, { backup: true, status: outcome === 'HTTP 429' ? 429 : 200 })
})

it('switches once on an explicit OpenAI rate limit and stops on a conflicting backup response', async () => {
  await checkHttpRetry(openAIImageSpec, openAICaller, JSON.stringify(openAIOutput), false, {
    status: 429, backup: true, limitedFirst: true,
  })
})

async function checkHttpRetry(
  spec: ModelSpec, caller: ModelCaller, body: string, retry: boolean,
  { count, status = 200, poll = false, backup = false, limitedFirst = false }: {
    count?: number; status?: number; poll?: boolean; backup?: boolean; limitedFirst?: boolean
  } = {},
) {
  const video = spec.kind === 'video'
  const seedance = spec.key === volcengineSeedance20Spec.key
  const accepted = seedance ? { id: arkId } : { name: 'operations/A' }
  const request = vi.fn<HttpTransport['request']>(async (_, init) =>
    poll && init?.method === 'POST' ? Response.json(accepted) : new Response(body, { status }))
  if (limitedFirst) request.mockResolvedValueOnce(Response.json({ error: { type: 'rate_limit_error' } }, { status: 429 }))
  const { ctx, invoke, ask, agent } = await boot(provider(undefined, { spec, caller, transport: { request }, backup }), undefined, null)
  agent.session.append('turn/start', { turn: 1 })
  const { id: canvasId } = ctx.canvas.create({ title: spec.displayName })
  ctx.canvas.bindSession(canvasId, sessionId)
  const { created: { a } } = ctx.canvas.apply(canvasId, [{
    op: 'add_node', tempId: 'a', node: {
      nodeType: video ? 'video_generation' : 'image_generation', title: 'a', prompt: '湖面', model: spec.key,
    },
  }], { author: 'person', clientId: 'ui' })
  assert.isDefined(a)
  const { id: taskId } = ctx.genTasks.create({
    draft: { model: spec.key, params: { prompt: '湖面', ...(count !== undefined && { count }) } },
    source: 'byok', idempotencyKey: 'manual',
    origin: { kind: 'canvas_node', canvasId, nodeId: a, initiator: { author: 'person' } },
  })
  const rejection = VOLCENGINE_SEEDREAM_SPECS.some(item => item.key === spec.key) ? 'HUA_GEN_CONTENT_REJECTED' : 'HUA_GEN_PROVIDER_FAILED'
  const submission = retry
    ? { status: 'failed', errorCode: rejection }
    : { status: 'unknown', errorCode: 'HUA_TASK_SUBMISSION_UNKNOWN' }
  const receipt = poll ? { status: 'failed', providerTaskId: seedance ? arkId : 'operations/A' } : submission
  const attempt = limitedFirst ? 2 : 1
  await vi.waitFor(() => { expect(ctx.genTasks.get(taskId)).toMatchObject({ attempt, ...receipt }) })
  expect(ctx.genTasks.get(taskId)?.providerFailureConfirmed === true).toBe(retry)
  const sequence = poll ? ['POST', 'GET'] : ['POST']
  if (limitedFirst) sequence.unshift('POST')
  const methods = () => request.mock.calls.map(([, init]) => init?.method)
  expect(methods()).toEqual(sequence)
  const result = await invoke('retry_task', { taskId }, 'retry')
  if (retry) {
    expect(result).toMatchObject({ value: { taskId, status: 'queued' } })
    expect(ask).toHaveBeenCalledOnce()
    await vi.waitFor(() => { expect(ctx.genTasks.get(taskId)).toMatchObject({ attempt: 2, status: 'failed' }) })
    expect(methods()).toEqual([...sequence, ...sequence])
  } else {
    expect(result).toMatchObject({ isError: true, error: { info: { code: 'HUA_TASK_STATE_CONFLICT' } } })
    if (!poll) {
      expect(JSON.stringify(result.content)).toContain('可能已扣费')
      expect(() => ctx.genTasks.retry(taskId)).toThrow('HUA_TASK_STATE_CONFLICT')
    }
    expect(ask).not.toHaveBeenCalled()
    expect(ctx.genTasks.get(taskId)).toMatchObject({ attempt, ...receipt })
    expect(methods()).toEqual(sequence)
  }
}

it.each(['wrong ID', 'invalid key', 'matching ID'] as const)('requires a confirmed failure before retrying an accepted task after polling with %s', async outcome => {
  const fake = provider()
  fake.submit.mockResolvedValueOnce({ status: 'running', providerTaskId: 'remote-A' })
    .mockResolvedValueOnce({ status: 'running', providerTaskId: 'remote-B' })
  if (outcome === 'invalid key') {
    fake.poll.mockRejectedValueOnce(new ProviderCallerError('unauthorized', 'HUA_GEN_PROVIDER_FAILED', { statusCode: 401 }))
  } else fake.poll.mockResolvedValueOnce({ status: 'failed', providerTaskId: outcome === 'matching ID' ? 'remote-A' : 'other' })
  const { ctx, invoke, ask, a, agent } = await scene(fake)
  agent.session.append('turn/start', { turn: 1 })
  const canvasId = ctx.canvas.canvasForSession(sessionId)
  assert.isDefined(canvasId)
  const run = ctx.flows.run(canvasId, { nodeId: a }, { author: 'person', clientId: 'ui' })
  await vi.waitFor(() => { expect(ctx.flows.status(run.id).status).toBe('failed') })
  const taskId = ctx.flows.nodeState(canvasId, a)?.genTaskId
  assert.isDefined(taskId)
  expect(ctx.genTasks.get(taskId)).toMatchObject({
    status: 'failed', providerTaskId: 'remote-A', attempt: 1,
    errorCode: outcome === 'invalid key' ? 'HUA_GEN_INVALID_KEY' : 'HUA_GEN_PROVIDER_FAILED',
  })
  const conflict = { isError: true, error: { info: { code: 'HUA_TASK_STATE_CONFLICT' } } }
  if (outcome === 'matching ID') {
    fake.poll.mockResolvedValueOnce({ status: 'failed', providerTaskId: 'remote-A' })
    expect(await invoke('retry_task', { taskId }, 'retry')).toMatchObject({ value: { taskId, status: 'queued' } })
    await vi.waitFor(() => {
      expect(ctx.genTasks.get(taskId)).toMatchObject({ status: 'failed', providerTaskId: 'remote-B', attempt: 2 })
    })
    expect(await invoke('retry_task', { taskId }, 'stale-receipt')).toMatchObject(conflict)
    expect(ask).toHaveBeenCalledOnce()
    expect(fake.submit).toHaveBeenCalledTimes(2)
  } else {
    expect(await invoke('retry_task', { taskId }, 'retry')).toMatchObject(conflict)
    expect(ask).not.toHaveBeenCalled()
    expect(fake.submit).toHaveBeenCalledOnce()
    expect(ctx.genTasks.get(taskId)).toMatchObject({ status: 'failed', attempt: 1 })
  }
})

it.each(['pending', 'charged'] as const)('blocks retry after local polling expires with the provider receipt %s', async state => {
  const fake = provider()
  const receipt = Promise.withResolvers<Awaited<ReturnType<typeof fake.poll>>>()
  fake.submit.mockResolvedValue({ status: 'running', providerTaskId: 'remote' })
  fake.poll.mockReturnValue(receipt.promise)
  const { ctx, invoke, ask, a, agent } = await scene(fake, 1, 500)
  agent.session.append('turn/start', { turn: 1 })
  const canvasId = ctx.canvas.canvasForSession(sessionId)
  assert.isDefined(canvasId)
  const run = ctx.flows.run(canvasId, { nodeId: a }, { author: 'person', clientId: 'ui' })
  await vi.waitFor(() => { expect(fake.poll).toHaveBeenCalledOnce() })
  await vi.waitFor(() => { expect(ctx.flows.status(run.id).status).toBe('failed') })
  const taskId = ctx.flows.nodeState(canvasId, a)?.genTaskId
  assert.isDefined(taskId)
  const charges = () => ctx.huaDb.read(db => db.all('SELECT call_ref, cost_ref FROM usage_records WHERE cost_ref IS NOT NULL'))
  const firstCharge = [{ call_ref: `generation:${taskId}:1:charge`, cost_ref: 0.025 }]
  const succeed = async () => {
    receipt.resolve({
      status: 'succeeded', providerTaskId: 'remote', outputs: [{ url: 'https://fake.invalid/late.png' }],
      usage: { images: 1, actualAmount: 0.025 },
    })
    await vi.waitFor(() => { expect(charges()).toEqual(firstCharge) })
  }
  if (state === 'charged') await succeed()
  else expect(charges()).toEqual([])
  expect(ctx.genTasks.get(taskId)).toMatchObject({
    status: 'failed', providerTaskId: 'remote', errorCode: 'HUA_TASK_DEADLINE_EXCEEDED', resources: [],
  })
  expect(await invoke('retry_task', { taskId }, 'retry')).toMatchObject({
    isError: true, error: { info: { code: 'HUA_TASK_STATE_CONFLICT' } },
  })
  if (state === 'pending') await succeed()
  expect(ask).not.toHaveBeenCalled()
  expect(ctx.genTasks.get(taskId)).toMatchObject({ status: 'failed', attempt: 1 })
  expect(fake.submit).toHaveBeenCalledOnce()
  expect(charges()).toEqual(firstCharge)
})

it('reserves and settles an approved retry of a manual task against the retrying session', async () => {
  const fake = provider()
  const receipt = Promise.withResolvers<Awaited<ReturnType<typeof fake.poll>>>()
  fake.poll.mockReturnValue(receipt.promise)
  fake.submit.mockRejectedValueOnce(new GenerationError('rejected', 'HUA_GEN_PROVIDER_FAILED', { submissionRejected: true }))
    .mockResolvedValueOnce({ status: 'running', providerTaskId: 'remote' })
  const { ctx, invoke, ask, a, b, agent, usage, expectRemaining } = await scene(fake, 0.042)
  agent.session.append('turn/start', { turn: 1 })
  const canvasId = ctx.canvas.canvasForSession(sessionId)
  assert.isDefined(canvasId)
  const run = ctx.flows.run(canvasId, { nodeId: a }, { author: 'person', clientId: 'ui' })
  await vi.waitFor(() => { expect(ctx.flows.status(run.id).status).toBe('failed') })
  const taskId = ctx.flows.nodeState(canvasId, a)?.genTaskId
  assert.isDefined(taskId)
  expect(await invoke('list_node_attempts', { nodeId: a }, 'history')).toMatchObject({
    value: { items: [{ taskId, status: 'failed', author: 'person', prompt: 'a' }] },
  })
  const candidates = vi.spyOn(ctx.connections.selector, 'candidates').mockReturnValueOnce([])
  expect(await invoke('retry_task', { taskId }, 'disconnected')).toMatchObject({
    isError: true, error: { info: { code: 'HUA_GEN_CONNECTION_MISSING' } },
  })
  expect(candidates).toHaveBeenCalledWith({ kind: 'image', model: openAIImageSpec.key, source: 'byok' })
  expect(ask).not.toHaveBeenCalled()
  expect(fake.submit).toHaveBeenCalledOnce()
  expect(ctx.huaDb.read(db => tasks.readTaskReservations(db, sessionId))).toEqual([])
  expect(await invoke('retry_task', { taskId }, 'retry')).toMatchObject({ value: { taskId, status: 'queued' } })
  await vi.waitFor(() => { expect(ctx.genTasks.list()).toMatchObject([{ id: taskId, status: 'running', attempt: 2 }]) })
  expect(await invoke('retry_task', { taskId }, 'duplicate')).toMatchObject({ isError: true })
  expect(ask).toHaveBeenCalledOnce()
  expect(await invoke('generate_image', { nodeId: b }, 'while-running')).toMatchObject(budgetDenied)
  expect(ctx.huaDb.read(db => tasks.readTaskReservations(db, sessionId))).toEqual([
    { callId: 'retry', amount: 0.042, currency: 'USD', chargeRef: `generation:${taskId}:2:charge` },
  ])
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const { id: mediaObjectId } = await ctx.mediaStore.importStream(ReadableStream.from([bytes]), { purpose: 'generation_output' })
  receipt.resolve({ status: 'succeeded', providerTaskId: 'remote', outputs: [{ mediaObjectId }], usage: { images: 1, actualAmount: 0.025 } })
  await vi.waitFor(() => { expect(ctx.genTasks.get(taskId)?.status).toBe('succeeded') })
  expect(ctx.huaDb.read(db => tasks.readTaskReservations(db, sessionId))).toEqual([])
  expect(usage().filter(group => group.currency === 'USD')).toMatchObject([{ calls: 1, costRef: 0.025 }])
  expectRemaining(0.017)
  expect(await invoke('generate_image', { nodeId: b }, 'after-settlement')).toMatchObject(budgetDenied)
  expect(ask).toHaveBeenCalledTimes(3)
  expect(fake.submit).toHaveBeenCalledTimes(2)
})

it('downloads and writes back one paid result without another submission, approval or charge', async () => {
  const fake = provider()
  const { ctx, agent, generate, invoke, ask, a, usage } = await scene(fake)
  const bytes = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=', 'base64')
  const media = await ctx.mediaStore.importStream(ReadableStream.from([bytes]), { purpose: 'generation_output' })
  const download = vi.spyOn(ctx.mediaStore, 'importUrl').mockRejectedValue(new Error('offline'))
  fake.submit.mockResolvedValueOnce({
    status: 'succeeded', outputs: [{ url: 'https://fake.invalid/result.png' }], usage: { images: 1, actualAmount: 0.025 },
  })
  await generate(a)
  await vi.waitFor(() => { expect(ctx.genTasks.list()).toMatchObject([{ status: 'failed', errorCode: 'HUA_TASK_DOWNLOAD_FAILED' }]) })
  await agent.whenIdle()
  const canvasId = ctx.canvas.canvasForSession(sessionId)
  assert.isDefined(canvasId)
  const state = ctx.flows.nodeState(canvasId, a)
  assert.isDefined(state?.genTaskId)
  const target = { taskId: state.genTaskId, runId: state.runId }
  download.mockClear().mockResolvedValue(media)
  expect(await invoke('retry_task', { taskId: target.taskId }, 'paid')).toMatchObject({ isError: true })
  expect(await invoke('retry_download', target, 'download')).toMatchObject({ value: { ...target, status: 'downloading' } })
  await vi.waitFor(() => { expect(ctx.genTasks.list()).toMatchObject([{ status: 'succeeded', attempt: 1 }]) })
  for (const call of ['save', 'repeat']) {
    expect(await invoke('retry_save', target, call)).toMatchObject({ value: { ...target, status: 'succeeded' } })
  }
  expect(ctx.canvas.read(canvasId).nodes.find(node => node.id === a)?.data).toMatchObject({
    mediaView: { versions: [{ taskId: target.taskId, mediaIds: [media.id] }] },
  })
  expect(download).toHaveBeenCalledOnce()
  expect(fake.submit).toHaveBeenCalledOnce()
  expect(ask).toHaveBeenCalledOnce()
  expect(usage()).toMatchObject([{ costRef: 0.025 }])
})
