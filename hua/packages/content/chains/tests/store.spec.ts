/** 单链占位、派发登记与恢复。 */
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import { CHAIN_MIGRATIONS, ChainStore, newChainRunId, type ChainRequest, type PlaybookRunId } from '@hua/chains'
import { ModelKeySchema, PlanGraphSchema, ShotIdSchema } from '@hua/contracts'
import { newDocumentId } from '@hua/documents'
import { Config, HuaDatabase, openTestDatabase } from '@hua/db'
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

const storyboard = { documentId: newDocumentId(), version: 1 }
const shotIds = ['s02', 's01'].map(id => ShotIdSchema.parse(id))
const compile: ChainRequest<'shots_compile'> = {
  ...request, chain: 'shots_compile',
  intent: { storyboard, shotIds, canvasId: scope.id, assets: {}, video: { model: ModelKeySchema.parse('video'), params: {} } },
}
const graph = PlanGraphSchema.parse({
  items: shotIds.map((shotId, index) => ({
    identity: { kind: 'shot', documentId: storyboard.documentId, shotId },
    inputFingerprint: String(index).repeat(64), edges: [],
    nodes: index ? [] : [{ key: 'title', nodeType: 'text', title: '湖', text: '晨雾' }],
    report: { adjustments: [], blockedRefs: [], issues: index ? [{ code: 'duration', severity: 'error' }] : [] },
  })),
})
const compiled = { status: 'succeeded', candidate: { chain: 'shots_compile', graph }, diagnostics: [], usage } as const

it('重启后按原顺序返回逐镜图与阻塞报告，不覆盖首个终态', () => {
  const { store, database, path } = setup()
  const { run } = store.reserve({ ...input, request: compile }, sessionId, 'CNY')
  expect(store.outcome(run.id)).toBeUndefined()
  const settled = store.settle(run.id, compiled, 'v1')
  expect(settled).toMatchObject({ seq: 2, run: { status: 'succeeded', progress: { completed: 2, total: 2 } } })
  expect(store.settle(run.id, { status: 'cancelled', diagnostics: [], usage })).toEqual(settled)
  expect(store.progress(run.id, 2, usage)).toEqual(settled)
  database.read(db => {
    expect(db.get('SELECT status, compiler_version, canvas_id FROM plans'))
      .toEqual({ status: 'blocked', compiler_version: 'v1', canvas_id: scope.id })
    expect(db.all('SELECT ordinal, status FROM plan_items ORDER BY ordinal'))
      .toEqual([{ ordinal: 0, status: 'ready' }, { ordinal: 1, status: 'blocked' }])
    expect(db.get('SELECT outcome_json FROM chain_runs')!.outcome_json).not.toContain('graph')
  })
  for (const assignment of ['ordinal=0', 'identity_key=(SELECT identity_key FROM plan_items WHERE ordinal=0)']) {
    expect(() => database.transaction(db => db.run(`UPDATE plan_items SET ${assignment} WHERE ordinal=1`))).toThrow(/UNIQUE/)
  }
  database.close()
  const reopened = HuaDatabase.open({ ...Config({}), path, backupDirectory: `${path}.backups` })
  onTestFinished(() => { reopened.close() })
  reopened.registerMigrations('chains', CHAIN_MIGRATIONS)
  const restored = new ChainStore(reopened)
  expect(restored.get(run.id)).toEqual(settled)
  expect(restored.outcome(run.id)).toEqual({ ...compiled, runId: run.id, receipts: [] })
  reopened.transaction(db => db.run("UPDATE plan_items SET report_json='{}' WHERE ordinal=0"))
  expect(() => restored.outcome(run.id)).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
})

it('第二镜写入失败时回滚终态和首镜，恢复后可提交整图', () => {
  const { store, database } = setup()
  const { run } = store.reserve({ ...input, request: compile }, sessionId, 'CNY')
  database.transaction(db => db.exec(`CREATE TRIGGER refuse_item BEFORE INSERT ON plan_items
    WHEN NEW.ordinal=1 BEGIN SELECT RAISE(ABORT, 'second item'); END`))
  expect(() => store.settle(run.id, compiled, 'v1')).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
  expect(store.get(run.id)).toMatchObject({ run, seq: 1, usage: { amount: 0 } })
  expect(store.outcome(run.id)).toBeUndefined()
  database.read(db => {
    expect(db.all('SELECT id FROM plans')).toEqual([])
    expect(db.all('SELECT id FROM plan_items')).toEqual([])
  })
  database.transaction(db => db.exec('DROP TRIGGER refuse_item'))
  store.settle(run.id, compiled, 'v1')
  expect(store.outcome(run.id)).toMatchObject(compiled)
})

it.each(['failed', 'interrupted', 'unknown', 'cancelled'] as const)('保留 %s 的累计用量和诊断', status => {
  const { store } = setup()
  const { run } = store.reserve(input, sessionId, 'CNY')
  const diagnostics = [{ code: 'stop', message: '未完成' }]
  const result = status === 'cancelled' ? { status, usage, diagnostics } as const
    : { status, usage, diagnostics, errorCode: 'HUA_CHAIN_INTERRUPTED' } as const
  store.settle(run.id, result)
  expect(store.outcome(run.id)).toEqual({ ...result, runId: run.id, receipts: [] })
})

it('拒绝不同链的产物，成功后重放返回原运行和文档候选', () => {
  const { store } = setup()
  const { run } = store.reserve(input, sessionId, 'CNY')
  expect(() => store.settle(run.id, compiled, 'v1')).toThrow('HUA_CHAIN_OUTPUT_INVALID')
  const script = { ...compiled, candidate: { chain: 'screenplay', content: '晨雾', basisRefs: [] } } as const
  const saved = store.settle(run.id, script)
  expect(store.reserve(input, sessionId, 'CNY')).toEqual({ created: false, ...saved })
  expect(store.outcome(run.id)).toEqual({ ...script, runId: run.id, receipts: [] })
})
