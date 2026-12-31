import { cp } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import LocalJobRegistry from '@deepseek-ai/dsh-jobs-local'
import * as ToolJobs from '@deepseek-ai/dsh-tool-jobs'
import { TaskInitiatorSchema, TaskOriginSchema } from '@hua/contracts'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as JsonlPersistence from '@deepseek-ai/dsh-session-persistence-jsonl'
import TypertRegistry from '@deepseek-ai/dsh-typert-registry'
import * as tasks from '@hua/gen-tasks'
import { newMediaObjectId, newProjectId, uuidv7 } from '@hua/ids'
import * as playbooks from '@hua/playbooks'
import { createTestEnvironment, type TestEnvironment } from '@hua/test-support'
import { expect, it, vi } from 'vitest'
import { createSessionTestController } from '../../../../../packages/api/session-controller/tests/test-remote.ts'
import { MockAdapter, textResponse } from '../../../../../packages/core/agent-loop/tests/mock-adapter.ts'
import { binding, model, origin, reopen, validate } from '../../../generation/gen-tasks/tests/fixture.ts'
import * as wake from '../src/index.ts'
import { session, settle } from './fixture.ts'

async function withHost(env: TestEnvironment, run: (ctx: Context, adapter: MockAdapter) => Promise<void>) {
  const ctx = new Context()
  const db = reopen(env.databasePath, env.home)
  try {
    await mountAgentLoopTestDependencies(ctx, { workingDirectory: true })
    await ctx.plugin(JsonlPersistence, { root: join(env.home, 'sessions'), compression: 'none' })
    await mountAgentLoopTestHarness(ctx)
    const adapter = new MockAdapter([textResponse('收到'), textResponse('收到')])
    ctx.llm.registerAdapter(['mock'], adapter)
    await ctx.plugin(TypertRegistry)
    await createSessionTestController(ctx, {
      cwd: env.home, defaultModelSelection: () => ({ provider: 'mock', model: 'mock' }),
    })
    ctx.provide('huaDb', db)
    ctx.provide('mediaStore', { registerOwnerKind: () => () => {} })
    ctx.provide('connections', { select: () => binding, selector: { release: () => {} } })
    await ctx.plugin(LocalJobRegistry)
    await ctx.plugin(ToolJobs)
    // 让先绑定 Job 的任务停在提交前，直到测试取消任务。
    ctx.provide('generationRouteResolver', {
      resolve: (_connection: object, _id: string, _token: string, signal: AbortSignal) =>
        new Promise<never>((_, reject) => {
          signal.addEventListener('abort', () => {
            reject(signal.reason instanceof Error ? signal.reason : new Error('aborted'))
          }, { once: true })
        }),
    })
    ctx.provide('generation', {
      validate,
      listModels: () => [{ key: model, kind: binding.kind }],
      estimate: () => ({ currency: 'USD', amount: 1, metrics: {} }),
    })
    await ctx.plugin(tasks)
    await run(ctx, adapter)
  } finally {
    await ctx.fiber.dispose()
    db.close()
  }
}

// Host 恢复会话、写入 JSONL 和更新 SQLite 收据共用同一等待上限。
function waitForHost(check: () => void) {
  return vi.waitFor(check, { timeout: 10_000 })
}

async function waitForIdle(ctx: Context, adapter: MockAdapter, id = session) {
  await waitForHost(() => {
    expect(adapter.requests).toHaveLength(1)
    expect(ctx.agents.get(id)?.status).toBe('idle')
  })
}

it('restores an offline session, deduplicates queued notices and reconciles unconfirmed writes across restarts', async () => {
  const env = await createTestEnvironment()
  env.database.close()
  try {
    await withHost(env, async (ctx, adapter) => {
      const handle = await ctx.agents.create({
        sessionId: session, meta: { cwd: env.home }, agentOptions: { provider: 'mock', model: 'mock' },
      })
      try {
        // 模拟由更新版本的插件写入、当前读取方未声明的来源。
        handle.agent.followup(createUserMessage({
          source: JSON.parse('{"kind":"future-source"}'), content: [{ type: 'text', text: '开始生成' }],
        }))
        await waitForIdle(ctx, adapter)
        const queued = settle(ctx.huaDb, 'failed')
        handle.agent.inject(createUserMessage({
          source: { kind: 'hua-task-notice', notices: [queued] },
          content: [{ type: 'text', text: '生成失败。' }],
        }))
        expect(await ctx.sessions.flush(handle.agent.session)).toBe(true)
        // 正常关闭 Agent 会取消未消费消息。保存崩溃时已刷盘、尚未取消的日志。
        await cp(join(env.home, 'sessions'), join(env.home, 'crash'), { recursive: true })
        ctx.huaDb.transaction(db => db.run("UPDATE gen_task_deliveries SET state='delivering',lease_until=0,lease_owner='old'"))
        // 同一任务重试后的版本未进入日志，不能被旧版本的入队记录去重。
        ctx.huaDb.transaction(db => {
          db.run("UPDATE gen_tasks SET status='unknown',status_version=5,attempt=2 WHERE id=?", [queued.taskId])
          db.run("INSERT INTO gen_task_deliveries(task_id,status_version,session_id,state) VALUES(?,5,?,'unknown')",
            [queued.taskId, session])
        })
        settle(ctx.huaDb, 'cancelled')
      } finally {
        await handle.dispose()
      }
    })

    await cp(join(env.home, 'crash'), join(env.home, 'sessions'), { recursive: true })
    await withHost(env, async (ctx, adapter) => {
      const flush = ctx.sessions.flush.bind(ctx.sessions)
      vi.spyOn(ctx.sessions, 'flush').mockImplementation(async current => {
        await flush(current)
        return false
      })
      await ctx.plugin(wake)
      await waitForIdle(ctx, adapter)
      await waitForHost(() => {
        expect(ctx.huaDb.read(db => db.get("SELECT count(*) AS n FROM gen_task_deliveries WHERE state='unknown'")?.n)).toBe(3)
      })
      const messages = adapter.requests[0]!.messages
      expect(messages.some(message => String(message.source?.kind) === 'future-source')).toBe(true)
      const sources = messages.flatMap(message => message.source?.kind === 'hua-task-notice' ? [message.source] : [])
      expect(sources.map(source => source.notices.length).sort()).toEqual([1, 2])
    })

    await withHost(env, async (ctx, adapter) => {
      await ctx.plugin(wake)
      await waitForHost(() => {
        expect(ctx.huaDb.read(db => db.get("SELECT count(*) AS n FROM gen_task_deliveries WHERE state='delivered'")?.n)).toBe(3)
      })
      const events = await ctx.agents.get(session)!.session.readEvents()
      const notices = events.flatMap(event => event.type === 'agent/inbox/spliced'
        ? event.data.inserted.flatMap(message => message.source.kind === 'hua-task-notice' ? message.source.notices : [])
        : [])
      expect(notices).toHaveLength(3)
      expect(new Set(notices.map(notice => notice.taskId)).size).toBe(2)
      expect(notices.map(notice => notice.statusVersion).sort()).toEqual([2, 2, 5])
      expect(adapter.requests).toHaveLength(0)
    })
  } finally {
    await env.cleanup()
  }
}, 45_000)

it.each(['next-step', 'next-turn', 'removed'] as const)('recovers a lone %s notice without replaying cancelled input', async target => {
  const env = await createTestEnvironment()
  env.database.close()
  try {
    await withHost(env, async ctx => {
      const handle = await ctx.agents.create({
        sessionId: session, meta: { cwd: env.home }, agentOptions: { provider: 'mock', model: 'mock' },
      })
      try {
        const notice = settle(ctx.huaDb, 'failed')
        const message = createUserMessage({
          source: { kind: 'hua-task-notice', notices: [notice] },
          content: [{ type: 'text', text: '生成失败。' }],
        })
        if (target === 'next-turn') handle.agent.inbox.append(target, message)
        else handle.agent.inject(message)
        if (target === 'removed') handle.agent.inbox.remove(message.id)
        expect(await ctx.sessions.flush(handle.agent.session)).toBe(true)
        await cp(join(env.home, 'sessions'), join(env.home, 'crash'), { recursive: true })
        ctx.huaDb.transaction(db => db.run("UPDATE gen_task_deliveries SET state='delivering',lease_until=0,lease_owner='old'"))
      } finally {
        await handle.dispose()
      }
    })

    await cp(join(env.home, 'crash'), join(env.home, 'sessions'), { recursive: true })
    await withHost(env, async (ctx, adapter) => {
      await ctx.plugin(wake)
      await waitForHost(() => {
        expect(ctx.huaDb.read(db => db.get('SELECT state FROM gen_task_deliveries')?.state)).toBe('delivered')
      })
      const agent = ctx.agents.get(session)!
      await agent.whenIdle()
      const count = target === 'removed' ? 0 : 1
      expect(adapter.requests).toHaveLength(count)
      expect(adapter.requests.flatMap(request => request.messages.filter(message => message.source?.kind === 'hua-task-notice')))
        .toHaveLength(count)
      expect(agent.inbox.nextStep).toHaveLength(0)
      expect(agent.inbox.nextTurn).toHaveLength(0)
    })
  } finally {
    await env.cleanup()
  }
}, 30_000)

it.each(['before', 'after'])('delivers one settlement for a job attached %s plugin startup and keeps ordinary notices', async timing => {
  const env = await createTestEnvironment()
  env.database.close()
  try {
    await withHost(env, async (ctx, adapter) => {
      if (timing === 'after') await ctx.plugin(wake)
      const handle = await ctx.agents.create({
        sessionId: session, meta: { cwd: env.home }, agentOptions: { provider: 'mock', model: 'mock' },
      })
      try {
        const { id } = ctx.genTasks.create({
          draft: { model }, source: 'byok', idempotencyKey: 'online',
          origin: TaskOriginSchema.parse({ ...origin, initiator: { author: 'agent', sessionId: session, callId: 'call' } }),
        })
        const job = ctx.genTasks.attachJob(id, session)
        if (timing === 'before') await ctx.plugin(wake)
        const state = () => ctx.huaDb.read(db => db.get('SELECT state FROM gen_task_deliveries')?.state)
        const confirm = Promise.withResolvers<undefined>()
        const flush = ctx.sessions.flush.bind(ctx.sessions)
        const flushing = vi.spyOn(ctx.sessions, 'flush').mockImplementationOnce(async current => {
          const confirmed = await flush(current)
          await confirm.promise
          return confirmed
        })
        try {
          await ctx.genTasks.cancel(id)
          await waitForHost(() => { expect(flushing).toHaveBeenCalledWith(handle.agent.session) })
          expect(state()).toBe('delivering')
        } finally {
          confirm.resolve(undefined)
          flushing.mockRestore()
        }
        await waitForHost(() => {
          expect(ctx.jobs.get(job, session).status).toBe('killed')
          expect(state()).toBe('delivered')
        })
        await handle.agent.whenIdle()
        expect(adapter.requests).toHaveLength(1)
        const sources = async () => (await handle.agent.session.readEvents())
          .flatMap(event => event.type === 'user/message' ? [event.data.source] : [])
          .filter(source => source.kind === 'hua-task-notice' || source.kind === 'tool-jobs')
        expect(await sources()).toEqual([{ kind: 'hua-task-notice', notices: [{
          taskId: id, statusVersion: timing === 'before' ? 3 : 2,
          ...(timing === 'before' && { result: { serviceName: binding.upstream } }),
        }] }])

        const ordinary = ctx.jobs.start({
          kind: 'bash', owner: session, label: 'ordinary',
          run: () => ({ done: Promise.resolve({ status: 'completed' }), cancel: () => {} }),
        })
        await waitForHost(() => { expect(ctx.jobs.get(ordinary, session).status).toBe('completed') })
        await handle.agent.whenIdle()
        expect(adapter.requests).toHaveLength(2)
        expect((await sources()).map(source => source.kind)).toEqual(['hua-task-notice', 'tool-jobs'])
      } finally {
        await handle.dispose()
      }
    })
  } finally {
    await env.cleanup()
  }
}, 30_000)

function composeRequest(): tasks.LocalTaskRequest {
  return {
    kind: 'compose', projectId: newProjectId(), idempotencyKey: 'original:call', inputDigest: 'private-edl',
    initiator: TaskInitiatorSchema.parse({ author: 'agent', sessionId: session, callId: 'compose' }),
  }
}

function localState(ctx: Context) {
  return ctx.huaDb.read(db => db.get('SELECT state FROM local_task_deliveries')?.state)
}

it('显式中止合成 Job 后等到执行器释放资源，原会话只收到一次取消通知', async () => {
  const env = await createTestEnvironment()
  env.database.close()
  try {
    await withHost(env, async (ctx, adapter) => {
      await ctx.plugin(wake)
      const handle = await ctx.agents.create({
        sessionId: session, meta: { cwd: env.home }, agentOptions: { provider: 'mock', model: 'mock' },
      })
      try {
        const started = Promise.withResolvers<tasks.LocalTaskExecution>()
        const release = Promise.withResolvers<tasks.LocalTaskOutcome>()
        ctx.effect(() => ctx.localTasks.registerExecutor('compose', {
          run(execution) {
            started.resolve(execution)
            return release.promise
          },
        }))
        const { taskId, projectId } = ctx.localTasks.enqueue(composeRequest(), () => {})
        const job = ctx.localTasks.attachJob(projectId, taskId, session)
        const execution = await started.promise
        expect(ctx.jobs.kill(job, session)).toBe('requested')
        expect(execution.signal.aborted).toBe(true)
        expect(localState(ctx)).toBeUndefined()
        expect(ctx.localTasks.get(projectId, taskId)).toMatchObject({ status: 'running', cancelRequested: true })
        release.resolve({ status: 'succeeded', outputMediaId: newMediaObjectId() })
        await waitForHost(() => { expect(localState(ctx)).toBe('delivered') })
        await waitForIdle(ctx, adapter)
        expect(ctx.jobs.get(job, session).status).toBe('killed')
        const sources = (await handle.agent.session.readEvents())
          .flatMap(event => event.type === 'user/message' ? [event.data.source] : [])
          .filter(source => source.kind === 'hua-task-notice' || source.kind === 'tool-jobs')
        expect(sources).toEqual([{
          kind: 'hua-task-notice', notices: [{ kind: 'compose', projectId, taskId, statusVersion: 4 }],
        }])
        expect(JSON.stringify(adapter.requests[0]!.messages)).toContain('成片合成已取消')
      } finally {
        await handle.dispose()
      }
    })
  } finally {
    await env.cleanup()
  }
}, 30_000)

it('合成成功后离线积压，重启接管过期租约，刷盘未确认再重启只补收据', async () => {
  const env = await createTestEnvironment()
  env.database.close()
  const input = composeRequest()
  const outputMediaId = newMediaObjectId()
  const execute = vi.fn(async () => ({ status: 'succeeded' as const, outputMediaId }))
  try {
    await withHost(env, async ctx => {
      const handle = await ctx.agents.create({
        sessionId: session, meta: { cwd: env.home }, agentOptions: { provider: 'mock', model: 'mock' },
      })
      expect(await ctx.sessions.flush(handle.agent.session)).toBe(true)
      await handle.dispose()
      ctx.effect(() => ctx.localTasks.registerExecutor('compose', { run: execute }))
      ctx.localTasks.enqueue(input, () => {})
      await waitForHost(() => { expect(localState(ctx)).toBe('pending') })
      const lease = ctx.genTasks.deliveryReceipts(10).claim(session, 0)
      expect(lease?.notices).toHaveLength(1)
      expect(localState(ctx)).toBe('delivering')
    })

    await withHost(env, async (ctx, adapter) => {
      ctx.effect(() => ctx.localTasks.registerExecutor('compose', { run: execute }))
      const flush = ctx.sessions.flush.bind(ctx.sessions)
      vi.spyOn(ctx.sessions, 'flush').mockImplementation(async current => {
        await flush(current)
        return false
      })
      await ctx.plugin(wake)
      await waitForIdle(ctx, adapter)
      await waitForHost(() => { expect(localState(ctx)).toBe('unknown') })
      const messages = JSON.stringify(adapter.requests[0]!.messages)
      expect(messages).toContain(outputMediaId)
      expect(messages).not.toContain(input.inputDigest)
    })

    await withHost(env, async (ctx, adapter) => {
      ctx.effect(() => ctx.localTasks.registerExecutor('compose', { run: execute }))
      await ctx.plugin(wake)
      await waitForHost(() => { expect(localState(ctx)).toBe('delivered') })
      const events = await ctx.agents.get(session)!.session.readEvents()
      const notices = events.flatMap(event => event.type === 'agent/inbox/spliced'
        ? event.data.inserted.flatMap(message => message.source.kind === 'hua-task-notice' ? message.source.notices : [])
        : [])
      const task = ctx.localTasks.findByKey(input)!
      expect(task).toMatchObject({ status: 'succeeded', outputMediaId })
      expect(notices).toEqual([{ kind: 'compose', taskId: task.taskId, projectId: input.projectId, statusVersion: task.statusVersion }])
      expect(adapter.requests).toHaveLength(0)
      expect(execute).toHaveBeenCalledOnce()
    })
  } finally {
    await env.cleanup()
  }
}, 45_000)

it('重启只投递助手的中断写作，通知已刷盘但未确认时再次重启不请求模型', async () => {
  const env = await createTestEnvironment()
  env.database.close()
  const script = uuidv7()
  const session = SessionId('writing-' + script)
  const writing = uuidv7()
  const manual = uuidv7()
  const unavailable = uuidv7()
  const missingChain = uuidv7()
  async function mount(ctx: Context) {
    await ctx.plugin(playbooks)
    ctx.provide('playbooks', {})
    ctx.provide('chains', {
      get(id: string) {
        if (id === missingChain) throw new Error('画布已删除')
        return { jobId: 'writing-job' }
      },
    })
  }
  try {
    await withHost(env, async ctx => {
      await mount(ctx)
      const handle = await ctx.agents.create({
        sessionId: session, meta: { cwd: env.home }, agentOptions: { provider: 'mock', model: 'mock' },
      })
      expect(await ctx.sessions.flush(handle.agent.session)).toBe(true)
      await handle.dispose()
      const method = uuidv7()
      const scope = { scope_kind: 'project', scope_id: playbooks.WRITING_SCOPE.id }
      ctx.huaDb.transaction(db => {
        db.writeSyncable('script_methods', {
          ...scope, id: method, name: '逐集', fingerprint: 'abc',
          definition_json: JSON.stringify({ formatVersion: 1, delivery: {}, stages: [{}] }),
        })
        db.writeSyncable('scripts', {
          ...scope, id: script, title: '相遇', method_id: method, revision: 1,
          source_document_id: uuidv7(), source_version: 1, episodes_json: '[]',
        })
        for (const run of [unavailable, writing, manual]) {
          db.run(`INSERT INTO script_runs(id,created_at,updated_at,script_id,request_id,request_hash,
            position_json,inputs_json,target_json,state,chain_run_id,pending_agent_session)
            VALUES(?,1,1,?,?,?,'{"stageId":"draft","stepId":"write","episode":1}','[]','{}','interrupted',?,?)`,
          [run, script, uuidv7(), 'b'.repeat(64), run === unavailable ? missingChain : uuidv7(), run === manual ? null : session])
        }
        db.run("UPDATE script_runs SET state='applying' WHERE id=?", [writing])
      })
    })
    await withHost(env, async (ctx, adapter) => {
      await mount(ctx)
      const flush = ctx.sessions.flush.bind(ctx.sessions)
      vi.spyOn(ctx.sessions, 'flush').mockImplementation(async current => {
        await flush(current)
        return false
      })
      await ctx.plugin(wake)
      await waitForIdle(ctx, adapter, session)
      const messages = JSON.stringify(adapter.requests[0]!.messages)
      expect(messages).toContain(writing)
      expect(messages).toContain('unknown')
      expect(messages).not.toContain('applying')
      expect(messages).not.toContain(unavailable)
      expect(messages).not.toContain(manual)
      expect(playbooks.pendingWritingNotices(ctx.huaDb)).toHaveLength(2)
    })
    await withHost(env, async (ctx, adapter) => {
      await mount(ctx)
      await ctx.plugin(wake)
      await waitForHost(() => { expect(playbooks.pendingWritingNotices(ctx.huaDb).map(item => item.id)).toEqual([unavailable]) })
      await ctx.agents.get(session)!.whenIdle()
      expect(adapter.requests).toHaveLength(0)
    })
  } finally {
    await env.cleanup()
  }
}, 45_000)
