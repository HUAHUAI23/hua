/** 本机 SQLite、Cordis 事件和可注入派发中断的 Session job。 */
import { Context } from '@deepseek-ai/cordis'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobHooks, JobId, JobSpec } from '@deepseek-ai/dsh-jobs'
import type { ToolCallId } from '@deepseek-ai/dsh-llm/types'
import { SessionId } from '@deepseek-ai/dsh-session'
import * as chains from '@hua/chains'
import { Config, HuaDatabase, openTestDatabase, type HuaDb } from '@hua/db'
import { newCanvasId } from '@hua/ids'
import { expect, it, onTestFinished, vi } from 'vitest'

const sessionId = SessionId('owner')
const scope = { kind: 'canvas', id: newCanvasId() } as const
const input: chains.ChainInput = {
  request: {
    scope, locale: 'zh-Hans', chain: 'screenplay', idempotencyKey: 'first',
    intent: { instruction: '开场', target: { kind: 'create', title: '湖' } },
  },
  initiator: { author: 'person' }, packDigest: 'digest',
}
const usage = { currency: 'CNY', amount: 1, metrics: { calls: 1 } }
const success = {
  status: 'succeeded', usage, diagnostics: [], candidate: { chain: 'screenplay', content: '晨雾', basisRefs: [] },
} as const

function fixture() {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  return { database, path }
}

async function host(database: HuaDb, execute: chains.ChainExecutor, interrupt?: 'before' | 'after') {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const store = new chains.ChainStore(database)
  const progress = vi.fn<(event: chains.ChainProgressEvent) => void>()
  const settled = vi.fn<(event: chains.ChainSettledEvent) => void>()
  ctx.on('hua/chains/progress', progress)
  ctx.on('hua/chains/settled', settled)
  const updateProgress = vi.fn()
  const hooks: JobHooks[] = []
  const start = vi.fn((spec: JobSpec) => {
    if (interrupt === 'before') throw new Error('job admission')
    const id = brandString<JobId>(`hua-chain-${hooks.length}`)
    hooks.push(spec.run({ id, updateProgress, append() {} }))
    if (interrupt === 'after') throw new Error('job registration')
    return id
  })
  ctx.provide('huaDb', database)
  ctx.provide('jobs', { start })
  const plugin = ctx.plugin(chains)
  await plugin
  const dispatch = vi.fn(execute)
  const registry = new chains.ChainRegistry(chains.chainDefinitions.map(({ key }) => ({
    key, execute: dispatch, protocols: {
      en: { system: key, output: 'out' }, 'zh-Hans': { system: key, output: '输出' },
    },
  })))
  const binding = { registry, sessionId, currency: 'CNY' }
  return { jobs: ctx.chainJobs, binding, store, hooks, progress, settled, start, updateProgress, dispatch, plugin }
}

it('登记后才派发，先绑定再执行，提交后通知，取消后迟到的进度和候选均丢弃', async () => {
  const { database } = fixture()
  const pending = Promise.withResolvers<chains.ChainCompletion>()
  const { jobs, hooks, start, dispatch, progress, settled, binding, updateProgress } = await host(database, (_, execution) => {
    execution.progress(0, usage, 2)
    return pending.promise
  })
  const snapshots: chains.ChainRun[] = []
  progress.mockImplementation(event => { snapshots.push(jobs.get(event.runId)) })
  const run = jobs.run(input, binding)
  expect(start).toHaveBeenCalledWith(expect.objectContaining({ kind: 'hua-chain', owner: sessionId }))
  expect(progress.mock.invocationCallOrder[0]).toBeLessThan(start.mock.invocationCallOrder[0]!)
  expect(jobs.run(input, binding)).toEqual(run)
  expect(start).toHaveBeenCalledOnce()
  expect(jobs.outcome(run.id)).toBeUndefined()
  expect(dispatch).not.toHaveBeenCalled()
  await Promise.resolve()
  expect(snapshots).toMatchObject([
    { seq: 1, stage: 'queued', jobId: null }, { seq: 2, stage: 'running', jobId: run.jobId },
    { seq: 3, stage: 'repair', attempt: 2 },
  ])
  expect(progress).toHaveBeenLastCalledWith({ scope, runId: run.id, seq: 3, stage: 'repair', completed: 0, total: 1, attempt: 2 })
  expect(updateProgress).toHaveBeenLastCalledWith('repair 0/1')
  const execution = dispatch.mock.calls[0]![1]
  const cancelled = jobs.cancel(run.id)
  expect(execution.signal.aborted).toBe(true)
  execution.progress(1, usage)
  pending.resolve(success)
  await expect(hooks[0]!.done).resolves.toMatchObject({ status: 'killed' })
  hooks[0]!.cancel()
  expect(jobs.cancel(run.id)).toEqual(cancelled)
  expect(jobs.outcome(run.id)).toEqual({ status: 'cancelled', runId: run.id, usage, diagnostics: [], receipts: [] })
  expect(settled).toHaveBeenCalledExactlyOnceWith({ scope, runId: run.id, seq: 4, state: 'cancelled' })
  expect(progress).toHaveBeenCalledTimes(3)
})

it.each(['before', 'after'] as const)('job 派发中断 %s，不调用执行器，同键不重发', async interrupt => {
  const { database } = fixture()
  const { jobs, binding, start, dispatch, settled } = await host(database, async () => success, interrupt)
  const run = jobs.run(input, binding)
  expect(run.status).toBe('interrupted')
  await Promise.resolve()
  expect(jobs.run(input, binding)).toEqual(run)
  expect(jobs.findByKey(scope, 'first')).toEqual(run)
  expect(start).toHaveBeenCalledOnce()
  expect(dispatch).not.toHaveBeenCalled()
  expect(settled).toHaveBeenCalledExactlyOnceWith({
    scope, runId: run.id, seq: 2, state: 'interrupted', errorCode: 'HUA_CHAIN_INTERRUPTED',
  })
})

it('Session job 在执行前取消，未进入执行器', async () => {
  const { database } = fixture()
  const { jobs, binding, hooks, dispatch } = await host(database, async () => success)
  const run = jobs.run(input, binding)
  hooks[0]!.cancel()
  await expect(hooks[0]!.done).resolves.toMatchObject({ status: 'killed' })
  expect(jobs.outcome(run.id)?.status).toBe('cancelled')
  expect(dispatch).not.toHaveBeenCalled()
})

it('重启只结算失去执行者的记录，漏掉通知仍可读取进度、已用费用和已提交候选', async () => {
  const { database, path } = fixture()
  const first = await host(database, async () => success)
  const saved = first.jobs.run(input, first.binding)
  await expect(first.hooks[0]!.done).resolves.toMatchObject({ status: 'completed' })
  expect(first.settled).toHaveBeenCalledExactlyOnceWith({
    runId: saved.id, scope, seq: 3, state: 'succeeded', resultKind: 'script',
  })
  const interrupted = { ...input, request: { ...input.request, idempotencyKey: 'lost' } }
  const { run } = first.store.reserve(interrupted, sessionId, 'CNY')
  first.store.attachJob(run.id, brandString<JobId>('lost'))
  first.store.progress(run.id, 0, usage, 2)
  await first.plugin.dispose()
  database.close()
  const reopened = HuaDatabase.open({ ...Config({}), path, backupDirectory: `${path}.backups` })
  onTestFinished(() => { reopened.close() })
  const { jobs, binding, start, settled } = await host(reopened, async () => success)
  expect(settled).toHaveBeenCalledOnce()
  expect(jobs.run(interrupted, binding)).toMatchObject({ id: run.id, status: 'interrupted', seq: 3, stage: 'repair', attempt: 2 })
  expect(jobs.outcome(run.id)).toMatchObject({ usage, diagnostics: [{ code: 'HUA_CHAIN_OUTCOME_UNKNOWN' }] })
  expect(jobs.run(input, binding)).toEqual(jobs.cancel(saved.id))
  expect(jobs.outcome(saved.id)).toEqual({ ...success, runId: saved.id, receipts: [] })
  expect(start).not.toHaveBeenCalled()
})

it('取消写入失败也停止工作，不发布未经确认的终态，迟到结果不入库', async () => {
  const { database } = fixture()
  const pending = Promise.withResolvers<chains.ChainCompletion>()
  const { jobs, binding, hooks, dispatch, settled } = await host(database, () => pending.promise)
  const run = jobs.run(input, binding)
  await Promise.resolve()
  database.transaction(db => { db.exec(`CREATE TRIGGER refuse_stop BEFORE UPDATE OF state ON chain_runs
    WHEN NEW.state='cancelled' BEGIN SELECT RAISE(ABORT, 'cancel failure'); END`) })
  expect(() => jobs.cancel(run.id)).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
  expect(dispatch.mock.calls[0]![1].signal.aborted).toBe(true)
  pending.resolve(success)
  await expect(hooks[0]!.done).resolves.toEqual({ status: 'failed', detail: 'HUA_CHAIN_OUTCOME_UNKNOWN' })
  expect(settled).not.toHaveBeenCalled()
  expect(jobs.outcome(run.id)).toBeUndefined()
  expect(jobs.run(input, binding).id).toBe(run.id)
  expect(dispatch).toHaveBeenCalledOnce()
})

it('登记监听器同步取消时不再派发，同键异参和会话不符均拒绝', async () => {
  const { database } = fixture()
  const { jobs, binding, start, progress } = await host(database, async () => success)
  progress.mockImplementation(event => { jobs.cancel(event.runId) })
  expect(jobs.run(input, binding)).toMatchObject({ status: 'cancelled', jobId: null })
  expect(() => jobs.run({ ...input, request: { ...input.request, locale: 'en' } }, binding)).toThrow('HUA_CHAIN_KEY_CONFLICT')
  expect(() => jobs.run({
    ...input, initiator: { author: 'agent', sessionId: SessionId('other'), callId: brandString<ToolCallId>('tool') },
  }, binding)).toThrow('HUA_CHAIN_FORBIDDEN')
  expect(start).not.toHaveBeenCalled()
})

it.each([
  [new chains.ChainError('HUA_CHAIN_OUTPUT_INVALID'), 'failed', 'HUA_CHAIN_OUTPUT_INVALID'],
  [new Error('unknown'), 'unknown', 'HUA_CHAIN_OUTCOME_UNKNOWN'],
] as const)('执行异常 %s 保留累计用量与可核对的错误码', async (error, state, errorCode) => {
  const { database } = fixture()
  const { jobs, binding, hooks, settled } = await host(database, async (_, execution) => {
    execution.progress(0, usage)
    throw error
  })
  const run = jobs.run(input, binding)
  await expect(hooks[0]!.done).resolves.toMatchObject({ status: 'failed' })
  expect(jobs.outcome(run.id)).toMatchObject({ status: state, usage, errorCode })
  expect(settled).toHaveBeenCalledExactlyOnceWith({ runId: run.id, scope, seq: 4, state, errorCode })
})

it('卸载 Host 时中断正在执行的链，停止接收新请求', async () => {
  const { database } = fixture()
  const pending = Promise.withResolvers<chains.ChainCompletion>()
  const { jobs, binding, plugin, hooks, dispatch, store } = await host(database, () => pending.promise)
  const run = jobs.run(input, binding)
  await Promise.resolve()
  await plugin.dispose()
  expect(dispatch.mock.calls[0]![1].signal.aborted).toBe(true)
  expect(() => jobs.run(input, binding)).toThrow('HUA_CHAIN_INTERRUPTED')
  pending.resolve(success)
  await expect(hooks[0]!.done).resolves.toMatchObject({ status: 'failed' })
  expect(store.outcome(run.id)).toMatchObject({ status: 'interrupted' })
})
