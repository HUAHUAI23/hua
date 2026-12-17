/** 单链占位、派发登记与恢复。 */
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import { CHAIN_MIGRATIONS, ChainStore, newChainRunId, type ChainRequest, type PlaybookRunId } from '@hua/chains'
import { openTestDatabase } from '@hua/db'
import { newCanvasId, uuidv7, type ProjectId } from '@hua/ids'
import { expect, it, onTestFinished } from 'vitest'

const scope = { kind: 'canvas', id: newCanvasId() } as const
const request: ChainRequest<'screenplay'> = {
  scope, locale: 'zh-Hans', chain: 'screenplay', idempotencyKey: 'first',
  intent: { instruction: '开场', target: { kind: 'create', title: '湖' } },
}
const input = { request, initiator: { author: 'person' }, packDigest: 'digest' } as const
const sessionId = brandString<Parameters<ChainStore['reserve']>[1]>('session')
const usage = { currency: 'CNY', amount: 1, metrics: { calls: 1 } }

function setup() {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  database.registerMigrations('chains', CHAIN_MIGRATIONS)
  return { database, path, store: new ChainStore(database) }
}

it('两个线程同时登记只有一个可派发，另一个取回同一运行', async () => {
  const { path, store, database } = setup()
  const worker = new Worker(new URL('./reserve-worker.mjs', import.meta.url), { workerData: { path, input, sessionId } })
  onTestFinished(async () => { await worker.terminate() })
  await once(worker, 'message')
  const result = once(worker, 'message')
  worker.postMessage('start')
  const first = store.reserve(input, sessionId, 'CNY')
  const [other] = await result
  expect(other).toEqual({ ...first, created: !first.created })
  expect(database.read(db => db.all('SELECT id FROM chain_runs'))).toEqual([{ id: first.run.id }])
  expect(() => database.transaction(db => db.run(`INSERT INTO chain_runs
    SELECT ?, created_at, updated_at, scope_kind, scope_id, chain_key, idempotency_key, request_hash,
      session_id, job_id, input_json, state, seq, total, completed, usage_json, outcome_json, error_code
    FROM chain_runs`, [uuidv7()]))).toThrow(/UNIQUE/)
})

it('重排字段可重放，异参和采纳权限冲突，项目与同 ID 画布隔离', () => {
  const { store } = setup()
  expect(store.findByKey(scope, 'first')).toBeUndefined()
  expect(() => store.get(newChainRunId())).toThrow('HUA_CHAIN_RUN_NOT_FOUND')
  const first = store.reserve(input, sessionId, 'CNY')
  const intent = { target: request.intent.target, instruction: request.intent.instruction }
  expect(store.reserve({ ...input, packDigest: 'updated', request: { ...request, intent } }, sessionId, 'CNY'))
    .toEqual({ ...first, created: false })
  const playbookRunId = brandString<PlaybookRunId>(uuidv7())
  for (const changed of [
    { ...input, playbookRunId },
    { ...input, request: { ...request, locale: 'en' } },
    { ...input, request: { ...request, intent: { ...intent, instruction: '转场' } } },
  ] as const) {
    expect(() => store.reserve(changed, sessionId, 'CNY')).toThrow('HUA_CHAIN_KEY_CONFLICT')
  }
  const project = { kind: 'project', id: brandString<ProjectId>(scope.id) } as const
  const separate = store.reserve({ ...input, playbookRunId, request: { ...request, scope: project } }, sessionId, 'CNY')
  expect(separate.run.application).toBe('playbook')
  expect(separate.run.id).not.toBe(first.run.id)
  expect(store.findByKey(scope, 'first')?.run).toEqual(first.run)
})

it('恢复 job 和进度，拒绝替换 job 和读取损坏的请求', () => {
  const { store, database } = setup()
  const { run } = store.reserve(input, sessionId, 'CNY')
  const job = brandString<JobId>('job')
  expect(run.jobId).toBeNull()
  store.attachJob(run.id, job)
  expect(() => store.attachJob(run.id, brandString<JobId>('other'))).toThrow('HUA_CHAIN_WRITE_CONFLICT')
  store.progress(run.id, 1, usage)
  expect(store.get(run.id)).toMatchObject({ seq: 2, usage, run: { ...run, jobId: job, progress: { completed: 1, total: 1 } } })
  database.transaction(db => db.run("UPDATE chain_runs SET input_json='{}'"))
  expect(() => store.get(run.id)).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
})
