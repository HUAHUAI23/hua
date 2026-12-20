/** DIR-8 在关闭旧 Host 前截取 Session 和任务库，避免正常退出替中断补写终态。 */
import { copyFile, cp } from 'node:fs/promises'
import { join } from 'node:path'
import type { Agent } from '@deepseek-ai/dsh-agent'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as jsonl from '@deepseek-ai/dsh-session-persistence-jsonl'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import type { ApprovalOutcome } from '@deepseek-ai/dsh-user-approval'
import * as tasks from '@hua/gen-tasks'
import { openAIImageSpec } from '@hua/generation-openai-images'
import { assert, expect, it, vi } from 'vitest'
import { Playback } from '../../../../evals/run.ts'
import { binding, routeResolver } from '../../../generation/gen-tasks/tests/fixture.ts'
import { directorId } from '../src/index.ts'
import { host, route } from './host.ts'

const sessionId = SessionId('director-recovery')

function provider() {
  return {
    submit: vi.fn<tasks.GenTaskDependencies['submit']>(),
    cancel: vi.fn<NonNullable<tasks.TaskCaller['cancel']>>().mockResolvedValue(undefined),
  }
}

interface Snapshot {
  home: string
  database: string
  sessions: string
}

async function boot(fake: ReturnType<typeof provider>, saved?: Snapshot) {
  const ready = Promise.withResolvers<Agent>()
  if (saved) await copyFile(saved.database, join(saved.home, 'hua.db'))
  const { ctx, home } = await host({
    director: true,
    ...saved && { existingHome: saved.home },
    async mountTasks(ctx, home) {
      await ctx.plugin(jsonl, { root: saved?.sessions ?? join(home, 'sessions'), compression: 'none' })
      ctx.provide('sessionController', { resolveAgent: async () => ({ agent: await ready.promise }) })
      ctx.provide('connections', {
        resolveSource: () => 'byok', select: () => binding, list: () => [binding],
        selector: { reportSuccess: vi.fn(), reportFailure: vi.fn(), release: vi.fn() },
      })
      ctx.provide('generationRouteResolver', routeResolver)
      vi.spyOn(ctx.generation, 'submit').mockImplementation(fake.submit)
      ctx.generation.callers.register(binding.format, openAIImageSpec.key, {
        format: binding.format, key: openAIImageSpec.key, start: vi.fn(), cancel: fake.cancel,
      })
      await ctx.plugin(tasks)
    },
  })
  const adapter = new Playback({ prompt: '', replies: ['已收到任务结果。', '已收到新结果。'], tools: [], errors: [] })
  ctx.llm.registerAdapter([route.provider], adapter)
  const ask = vi.fn<() => Promise<ApprovalOutcome>>().mockResolvedValue('allowed-once')
  ctx.on('approval/request', ask)
  const { agent } = saved
    ? await ctx.agents.createFromData(await ctx.sessionData.open(sessionId, { mode: 'write' }), {
        mode: 'restore', agentOptions: route,
        setup: async (scope, current) => { await ctx.agentPresets.mount(scope, ctx.agentPresets.presetForSession(current.session) ?? undefined) },
      })
    : await ctx.agents.create({
        sessionId, meta: { agentPreset: directorId }, agentOptions: route,
        setup: async scope => { await ctx.agentPresets.mount(scope, directorId) },
      })
  ready.resolve(agent)
  expect(ctx.agentPresets.composedPreset(agent.ctx)).toBe(directorId)
  const invoke = (name: string, args: object, call: string) => executeModelToolFixture(ctx, {
    agent, name, arguments: args, callId: ToolCallId(call), signal: new AbortController().signal,
  })
  async function generate(nodeId: string, call: string) {
    const turn = 1 + (await agent.session.readEvents()).filter(event => event.type === 'turn/start').length
    agent.session.append('turn/start', { turn })
    const result = await invoke('generate_image', { nodeId }, call)
    agent.session.append('turn/end', { turn, reason: { kind: 'completed' } })
    return result
  }
  async function snapshot(): Promise<Snapshot> {
    expect(await ctx.sessions.flush(agent.session)).toBe(true)
    const sessions = join(home, 'snapshot')
    await cp(join(home, 'sessions'), sessions, { recursive: true })
    return { home, sessions, database: ctx.huaDb.backup() }
  }
  const notices = async () => (await agent.session.readEvents()).flatMap(event =>
    event.type === 'user/message' && event.data.source.kind === 'hua-task-notice' ? event.data.source.notices : [])
  const receipts = () => ctx.huaDb.read(db => db.all('SELECT state FROM gen_task_deliveries').map(row => row.state))
  const usage = () => ctx.huaUsage.summary({ sessionId }).groups
  return { ctx, agent, ask, adapter, invoke, generate, snapshot, notices, receipts, usage }
}

async function scene(fake: ReturnType<typeof provider>) {
  const env = await boot(fake)
  const { canvas } = env.ctx
  const { id } = canvas.create({ title: '恢复分镜' })
  canvas.bindSession(id, sessionId)
  const { created: { a, b } } = canvas.apply(id, ['a', 'b'].map(tempId => ({
    op: 'add_node', tempId, node: {
      nodeType: 'image_generation', title: tempId, prompt: tempId, model: openAIImageSpec.key,
    },
  })), { author: 'person', clientId: 'director' })
  assert.isDefined(a)
  assert.isDefined(b)
  return { ...env, a, b }
}

it('restores an unanswered approval without submitting or granting the next call', async () => {
  const fake = provider()
  const before = await scene(fake)
  const answer = Promise.withResolvers<'cancelled'>()
  before.ask.mockReturnValueOnce(answer.promise)
  const pending = before.generate(before.a, 'interrupted')
  await vi.waitFor(() => expect(before.ask).toHaveBeenCalledOnce())
  const saved = await before.snapshot()
  answer.resolve('cancelled')
  await pending
  await before.ctx.fiber.dispose()
  const after = await boot(fake, saved)
  const audit = (await after.agent.session.readEvents()).flatMap(event => event.type === 'hua/approval' ? [event.data] : [])
  expect(audit).toMatchObject([{ stage: 'request', callId: 'interrupted', estimate: { amount: 0.042 } }])
  expect(after.ask).not.toHaveBeenCalled()
  after.ask.mockResolvedValueOnce('rejected')
  expect(await after.generate(before.a, 'resume')).toMatchObject({ isError: true, error: { info: { code: 'HUA_POLICY_APPROVAL_DENIED' } } })
  expect(after.ask).toHaveBeenCalledOnce()
  expect(after.ctx.genTasks.list()).toEqual([])
  expect(fake.submit).not.toHaveBeenCalled()
  expect(after.receipts()).toEqual([])
  expect(after.usage()).toEqual([])
})

it('looks up an unconfirmed submission without sending the provider request again', async () => {
  const fake = provider()
  fake.submit.mockReturnValueOnce(new Promise<never>(() => {}))
  const before = await scene(fake)
  expect((await before.generate(before.a, 'sent')).isError).toBe(false)
  await vi.waitFor(() => expect(fake.submit).toHaveBeenCalledOnce())
  const [task] = before.ctx.genTasks.list()
  assert.isDefined(task)
  expect(task.status).toBe('submitting')
  const saved = await before.snapshot()
  await before.ctx.fiber.dispose()
  const after = await boot(fake, saved)
  await vi.waitFor(() => expect(after.receipts()).toEqual(['delivered']))
  await after.agent.whenIdle()
  const { id: taskId } = task
  expect(after.ctx.genTasks.list()).toMatchObject([{ id: taskId, status: 'unknown', attempt: 1, estimate: task.estimate }])
  expect(await after.invoke('task_status', { taskId }, 'check')).toMatchObject({ value: { taskId, status: 'unknown' } })
  expect(await after.notices()).toEqual([{ taskId, statusVersion: task.statusVersion + 1 }])
  expect(JSON.stringify(after.adapter.requests[0]?.messages)).toContain('请勿自动重试')
  expect(after.ask).not.toHaveBeenCalled()
  expect(fake.submit).toHaveBeenCalledOnce()
  expect(after.usage()).toEqual([])
})
