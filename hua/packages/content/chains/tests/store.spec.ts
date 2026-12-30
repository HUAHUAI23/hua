/** 单链占位、派发登记与恢复。 */
import { once } from 'node:events'
import { Worker } from 'node:worker_threads'
import { Context } from '@deepseek-ai/cordis'
import * as chains from '@hua/chains'
import { createFakeRestartGuard } from '@hua/restart-guard'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import {
  CHAIN_MIGRATIONS, ChainStore, newChainRunId,
  applyStoredCandidate, recoverStoredApplications, type ApplyReceipt, type AssetCandidateId, type ChainApplicationHost,
  type ChainRequest, type ChainTargets, type PendingApplication, type PlaybookRunId,
} from '@hua/chains'
import { compilePlanGraph } from '@hua/compiler'
import { GenerationError } from '@hua/generation'
import { ModelKeySchema, PlanGraphSchema, ShotIdSchema } from '@hua/contracts'
import { createFakeDocuments, newDocumentId } from '@hua/documents'
import { createFakeStoryAssets } from '@hua/story-assets'
import { createFakeStyleProfiles } from '@hua/style-profiles'
import { Config, HuaDatabase, openTestDatabase } from '@hua/db'
import { newAssetId } from '@hua/story-assets'
import { newStyleProfileId } from '@hua/style-profiles'
import { newCanvasId, newMediaObjectId, newNodeId, uuidv7, type ProjectId } from '@hua/ids'
import { expect, it, onTestFinished, vi } from 'vitest'
import { resolveContext } from '../src/input.ts'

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
  expect(await result).toEqual([{ ...first, created: !first.created }])
  expect(database.read(db => db.all('SELECT id FROM chain_runs'))).toEqual([{ id: first.run.id }])
  expect(() => database.transaction(db => db.run(`INSERT INTO chain_runs
    SELECT ?, created_at, updated_at, scope_kind, scope_id, chain_key, idempotency_key, request_hash,
      session_id, job_id, input_json, state, seq, total, completed, usage_json, outcome_json, error_code, stage, attempt, reserved_amount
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
  expect(store.get(run.id)).toMatchObject({ seq: 2, usage, run: { ...run, jobId: job, seq: 2, stage: 'running', attempt: 1, progress: { completed: 1, total: 1 } } })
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
  expect(() => restored.beginApplication(run.id, { kind: 'all' }, input.initiator)).toThrow('HUA_CHAIN_PLAN_BLOCKED')
  reopened.transaction(db => db.run("UPDATE plan_items SET report_json='{}' WHERE ordinal=0"))
  expect(() => restored.outcome(run.id)).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
})

it('第二镜写入失败时回滚终态和首镜，恢复后可提交整图', () => {
  const { store, database } = setup()
  const { run } = store.reserve({ ...input, request: compile }, sessionId, 'CNY')
  database.transaction(db => { db.exec(`CREATE TRIGGER refuse_item BEFORE INSERT ON plan_items
    WHEN NEW.ordinal=1 BEGIN SELECT RAISE(ABORT, 'second item'); END`) })
  expect(() => store.settle(run.id, compiled, 'v1')).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
  expect(store.get(run.id)).toMatchObject({ run, seq: 1, usage: { amount: 0 } })
  expect(store.outcome(run.id)).toBeUndefined()
  database.read(db => {
    expect(db.all('SELECT id FROM plans')).toEqual([])
    expect(db.all('SELECT id FROM plan_items')).toEqual([])
  })
  database.transaction(db => { db.exec('DROP TRIGGER refuse_item') })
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

const all = { kind: 'all' } as const
const script = { ...compiled, candidate: { chain: 'screenplay', content: '湖', basisRefs: [] } } as const

it('工作台写作从登记到任一终态前阻止重启，无需 Job', async () => {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  const guard = createFakeRestartGuard()
  ctx.provide('restartGuard', guard)
  await ctx.plugin(chains)
  for (const status of ['succeeded', 'cancelled', 'failed', 'interrupted', 'unknown'] as const) {
    const { run } = ctx.chainStore.reserve({
      ...input, request: { ...request, idempotencyKey: status }, playbookRunId: brandString<PlaybookRunId>(uuidv7()),
    }, sessionId, 'CNY')
    expect(guard.inspect()).toEqual([{ kind: 'chain', count: 1 }])
    ctx.chainStore.settle(run.id, status === 'succeeded' ? script
      : status === 'cancelled' ? { status, usage, diagnostics: [] }
        : { status, usage, diagnostics: [], errorCode: 'HUA_CHAIN_INTERRUPTED' })
    expect(guard.inspect(), status).toEqual([])
  }
})

it('工作台专属意图跨重启保留，回执失败回滚序号，补记成功后重放不重复写', () => {
  const { database, store, path } = setup()
  const owner = brandString<PlaybookRunId>(uuidv7())
  const { run: { id } } = store.reserve({ ...input, playbookRunId: owner }, sessionId, 'CNY')
  expect(() => store.beginApplication(id, all, input.initiator, owner)).toThrow('HUA_CHAIN_INVALID_INPUT')
  store.settle(id, script)
  expect(() => store.beginApplication(id, all, input.initiator)).toThrow('HUA_CHAIN_FORBIDDEN')
  const intent = store.beginApplication(id, all, input.initiator, owner)
  if (intent.state !== 'pending') throw new Error('缺少待核对的意图')
  const receipt = { kind: 'document', runId: id, documentId: newDocumentId(), version: 1 } as const
  database.transaction(db => { db.exec(`CREATE TRIGGER refuse_receipt BEFORE UPDATE ON chain_applications
    BEGIN SELECT RAISE(ABORT, 'receipt'); END`) })
  expect(() => store.commitApplication(intent.id, receipt)).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
  expect(store.get(id).seq).toBe(2)
  expect(store.outcome(id)?.receipts).toEqual([])
  database.transaction(db => { db.exec('DROP TRIGGER refuse_receipt') })
  database.close()

  const reopened = HuaDatabase.open({ ...Config({}), path, backupDirectory: `${path}.backups` })
  onTestFinished(() => { reopened.close() })
  reopened.registerMigrations('chains', CHAIN_MIGRATIONS)
  const applied = vi.fn(() => reopened.read(db => db.get('SELECT seq FROM chain_runs WHERE id=?', [id])?.seq))
  const restored = new ChainStore(reopened, applied)
  expect(restored.pendingApplications(id)).toEqual([intent])
  expect(() => restored.beginApplication(id, all, input.initiator, owner)).toThrow('HUA_CHAIN_WRITE_CONFLICT')
  expect(restored.commitApplication(intent.id, receipt)).toEqual(receipt)
  expect(restored.commitApplication(intent.id, { ...receipt, version: 2 })).toEqual(receipt)
  expect(applied).toHaveBeenCalledExactlyOnceWith({
    scope, runId: id, seq: 3, itemKey: 'all', targetIds: [receipt.documentId], warnings: [],
  })
  expect(applied).toHaveReturnedWith(3)
  restored.releaseApplication(intent.id)
  expect(restored.pendingApplications(id)).toEqual([])
  expect(restored.get(id).seq).toBe(3)
  expect(restored.beginApplication(id, all, input.initiator, owner)).toEqual({ state: 'applied', receipt })
  expect(restored.outcome(id)?.receipts).toEqual([receipt])
  expect(reopened.read(db => db.all('SELECT * FROM cloud_outbox'))).toEqual([])
})

function reopen(database: HuaDatabase, path: string) {
  database.close()
  const reopened = HuaDatabase.open({ ...Config({}), path, backupDirectory: `${path}.backups` })
  onTestFinished(() => { reopened.close() })
  reopened.registerMigrations('chains', CHAIN_MIGRATIONS)
  return { database: reopened, store: new ChainStore(reopened) }
}

function checkReceiptRecovery(
  database: HuaDatabase, path: string, intent: PendingApplication, receipt: ApplyReceipt, conflicting: ApplyReceipt,
) {
  const { runId, selection, origin } = intent
  const recovered = reopen(database, path)
  expect(() => recovered.store.commitApplication(intent.id, conflicting)).toThrow('HUA_CHAIN_OUTPUT_INVALID')
  expect(recovered.store.get(runId).seq).toBe(2)
  expect(recovered.store.pendingApplications(runId)).toEqual([intent])
  expect(recovered.store.outcome(runId)?.receipts).toEqual([])
  expect(recovered.store.commitApplication(intent.id, receipt)).toEqual(receipt)
  expect(recovered.store.get(runId).seq).toBe(3)
  expect(recovered.store.outcome(runId)?.receipts).toEqual([receipt])

  recovered.database.transaction(db => db.run(
    "UPDATE chain_applications SET receipt_json=json_set(receipt_json, '$.receipt', json(?)) WHERE id=?",
    [JSON.stringify(conflicting), intent.id],
  ))
  const { store } = reopen(recovered.database, path)
  expect(() => store.outcome(runId)).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
  expect(() => store.beginApplication(runId, selection, origin)).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
  expect(() => store.commitApplication(intent.id, receipt)).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
}

it('文档保存回执必须追加预期版本，错误补记保留占位，损坏回执重启后不可重放', () => {
  const { database, store, path } = setup()
  const documentId = newDocumentId()
  const saveRequest: ChainRequest<'screenplay'> = {
    ...request, intent: { instruction: '续写', target: { kind: 'save', documentId, expectedVersion: 4 } },
  }
  const { run: { id } } = store.reserve({ ...input, request: saveRequest }, sessionId, 'CNY')
  store.settle(id, script)
  const intent = store.beginApplication(id, all, input.initiator)
  if (intent.state !== 'pending') throw new Error('缺少待核对的意图')
  const receipt = { kind: 'document', runId: id, documentId, version: 5 } as const
  checkReceiptRecovery(database, path, intent, receipt, { ...receipt, version: 4 })
})

it('重启后拒绝补记或重放指向其他资产的更新回执', () => {
  const { store, database, path } = setup()
  const assets: ChainRequest<'assets_extract'> = {
    ...request, chain: 'assets_extract', idempotencyKey: 'asset-update', intent: { script: storyboard, assets: {} },
  }
  const { run: { id: assetRun } } = store.reserve({ ...input, request: assets }, sessionId, 'CNY')
  const itemId = brandString<AssetCandidateId>('existing')
  const assetId = newAssetId()
  store.settle(assetRun, {
    ...compiled, candidate: { chain: 'assets_extract', items: [{ itemId, evidence: '已有资产', input: { id: assetId, type: 'prop', name: '船' } }] },
  })
  const assetIntent = store.beginApplication(assetRun, { kind: 'asset', itemId }, input.initiator)
  if (assetIntent.state !== 'pending') throw new Error('缺少资产待核对意图')
  const assetReceipt = { kind: 'asset', runId: assetRun, itemId, assetId, refKey: 'prop_boat' } as const
  const emptyKey = { ...assetReceipt, refKey: '' }
  expect(() => { store.recordApplicationEvidence(assetIntent.id, emptyKey) }).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
  expect(() => store.commitApplication(assetIntent.id, emptyKey)).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
  expect(store.pendingApplications(assetRun)).toEqual([assetIntent])
  checkReceiptRecovery(database, path, assetIntent, assetReceipt, { ...assetReceipt, assetId: newAssetId() })
})

it.each(['镜号', '文档 ID', '输入指纹'])('重启后拒绝补记或重放第二镜%s不符的计划回执', field => {
  const { store, database, path } = setup()
  const { run: { id: planRun } } = store.reserve({ ...input, request: { ...compile, idempotencyKey: 'plan-receipt' } }, sessionId, 'CNY')
  const candidateGraph = PlanGraphSchema.parse({
    ...graph,
    items: graph.items.map((item, index) => ({
      ...item,
      nodes: index === 1 ? [{ key: 'title2', nodeType: 'text' as const, title: '续', text: '湖面' }] : item.nodes,
      report: { ...item.report, issues: item.report.issues.map(issue => ({ ...issue, severity: 'warning' as const })) },
    })),
  })
  store.settle(planRun, { ...compiled, candidate: { chain: 'shots_compile', graph: candidateGraph } }, 'v1')
  const planIntent = store.beginApplication(planRun, all, input.initiator)
  if (planIntent.state !== 'pending') throw new Error('缺少计划待核对意图')
  const result = {
    canvasId: scope.id, seq: 1, orphanNodeIds: [],
    items: candidateGraph.items.map(item => ({
      identity: item.identity, inputFingerprint: item.inputFingerprint,
      nodes: item.nodes.map(({ key }) => ({ key, action: 'created' as const, nodeId: newNodeId() })),
    })),
  }
  const planReceipt = { kind: 'plan', runId: planRun, result } as const
  const items = result.items.map((item, index) => {
    if (index !== 1) return item
    if (field === '输入指纹') return { ...item, inputFingerprint: 'f'.repeat(64) }
    const changed = field === '镜号' ? { shotId: ShotIdSchema.parse('other') } : { documentId: newDocumentId() }
    return { ...item, identity: { ...item.identity, ...changed } }
  })
  checkReceiptRecovery(database, path, planIntent, planReceipt, { ...planReceipt, result: { ...result, items } })
})

it('资产按项确认，释放后旧凭据不可用，重入时回执按提交次序保存', () => {
  const { store, database } = setup()
  const assetRequest: ChainRequest<'assets_extract'> = {
    ...request, chain: 'assets_extract', intent: { script: storyboard, assets: {} },
  }
  const { run: { id } } = store.reserve({ ...input, request: assetRequest }, sessionId, 'CNY')
  const first = { kind: 'asset', itemId: brandString<AssetCandidateId>('all') } as const
  const second = { kind: 'asset', itemId: brandString<AssetCandidateId>('house') } as const
  store.settle(id, {
    ...compiled, candidate: { chain: 'assets_extract', items: [first, second].map(({ itemId }) => ({
      itemId, evidence: itemId, input: { type: 'prop', name: itemId, createOnly: true },
    })) },
  })
  const start = (selection: typeof first) => {
    const result = store.beginApplication(id, selection, input.initiator)
    if (result.state !== 'pending') throw new Error('缺少资产占位')
    return result.id
  }
  expect(() => store.beginApplication(id, all, input.initiator)).toThrow('HUA_CHAIN_INVALID_INPUT')
  const rejected = start(first)
  store.releaseApplication(rejected)
  const one = start(first)
  expect(() => start(first)).toThrow('HUA_CHAIN_WRITE_CONFLICT')
  const two = start(second)
  expect(() => database.transaction(db => db.run("UPDATE chain_applications SET item_key='asset:all' WHERE id=?", [two])))
    .toThrow(/UNIQUE/)
  const left = { ...first, assetId: newAssetId(), refKey: 'prop_boat', runId: id }
  const right = { ...second, assetId: newAssetId(), refKey: 'prop_house', runId: id }
  expect(() => store.commitApplication(rejected, left)).toThrow('HUA_CHAIN_WRITE_CONFLICT')
  expect(() => store.commitApplication(one, right)).toThrow('HUA_CHAIN_WRITE_CONFLICT')
  store.commitApplication(two, right)
  store.commitApplication(one, left)
  expect(store.outcome(id)?.receipts).toEqual([right, left])
  expect(store.beginApplication(id, first, input.initiator)).toEqual({ state: 'applied', receipt: left })
})

it('只读报告可跨调用查询，禁止申请写入', () => {
  const { store } = setup()
  const review: ChainRequest<'review'> = {
    ...request, chain: 'review', intent: { storyboard, shotIds, subject: { kind: 'plan', runId: newChainRunId() } },
  }
  const { run: { id } } = store.reserve({ ...input, request: review }, sessionId, 'CNY')
  const report = { ...compiled, candidate: { chain: 'review', shots: [] } } as const
  store.settle(id, report)
  expect(store.outcome(id)).toMatchObject(report)
  expect(() => store.beginApplication(id, all, input.initiator)).toThrow('HUA_CHAIN_FORBIDDEN')
})

it('风格候选与档案修订回执可重放，损坏的目标不能被采纳', () => {
  const { store, database } = setup()
  const style: ChainRequest<'style'> = {
    ...request, chain: 'style', intent: { description: '暮色', current: { id: newStyleProfileId(), rev: 2 } },
  }
  const profile = { summary: '暮色', image: { prompt: '低光' }, video: { prompt: '推镜' } }
  const result = { ...compiled, candidate: { chain: 'style', profile } } as const
  const { run: { id } } = store.reserve({ ...input, request: style }, sessionId, 'CNY')
  store.settle(id, result)
  const intent = store.beginApplication(id, all, input.initiator)
  if (intent.state !== 'pending') throw new Error('缺少风格占位')
  const receipt = { kind: 'style', runId: id, id: style.intent.current!.id, rev: 3 } as const
  expect(() => store.commitApplication(intent.id, { ...receipt, id: newStyleProfileId() })).toThrow('HUA_CHAIN_OUTPUT_INVALID')
  expect(() => store.commitApplication(intent.id, { ...receipt, rev: 2 })).toThrow('HUA_CHAIN_OUTPUT_INVALID')
  store.commitApplication(intent.id, receipt)
  expect(store.outcome(id)).toEqual({ ...result, runId: id, receipts: [receipt] })
  database.transaction(db => db.run("UPDATE chain_applications SET receipt_json=json_set(receipt_json, '$.receipt.id', ?)", [newStyleProfileId()]))
  expect(() => store.outcome(id)).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
  expect(() => store.beginApplication(id, all, input.initiator)).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
  database.transaction(db => {
    db.run("UPDATE chain_applications SET receipt_json=json_set(receipt_json, '$.receipt.id', ?)", [receipt.id])
    db.run("UPDATE chain_runs SET outcome_json=json_set(outcome_json, '$.candidate.profile.extra', 1)")
  })
  expect(() => store.beginApplication(id, all, input.initiator)).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
})

it('无变更风格候选要求保留原修订号，空档案首次提炼禁止标记 unchanged', () => {
  const { store, database } = setup()
  const firstStyle: ChainRequest<'style'> = {
    ...request, chain: 'style', idempotencyKey: 'style-first-unchanged', intent: { description: '首次提炼' },
  }
  const profile = { summary: '暮色', image: { prompt: '低光' }, video: { prompt: '推镜' } }
  const { run: { id: firstId } } = store.reserve({ ...input, request: firstStyle }, sessionId, 'CNY')
  expect(() => store.settle(firstId, { ...compiled, candidate: { chain: 'style', profile, unchanged: true } }))
    .toThrow('HUA_CHAIN_OUTPUT_INVALID')

  const style: ChainRequest<'style'> = {
    ...request, chain: 'style', idempotencyKey: 'style-rev-unchanged',
    intent: { description: '保持原样', current: { id: newStyleProfileId(), rev: 2 } },
  }
  const result = { ...compiled, candidate: { chain: 'style', profile, unchanged: true } } as const
  const { run: { id } } = store.reserve({ ...input, request: style }, sessionId, 'CNY')
  store.settle(id, result)
  const intent = store.beginApplication(id, all, input.initiator)
  if (intent.state !== 'pending') throw new Error('缺少无变更风格占位')
  const receipt = { kind: 'style', runId: id, id: style.intent.current!.id, rev: 2 } as const
  expect(() => store.commitApplication(intent.id, { ...receipt, rev: 3 })).toThrow('HUA_CHAIN_OUTPUT_INVALID')
  store.commitApplication(intent.id, receipt)
  expect(store.outcome(id)).toEqual({ ...result, runId: id, receipts: [receipt] })
  database.transaction(db => db.run("UPDATE chain_applications SET receipt_json=json_set(receipt_json, '$.receipt.rev', 3) WHERE id=?", [intent.id]))
  expect(() => store.outcome(id)).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
})

it('分镜候选保留文档版本、镜号和依据', () => {
  const { store } = setup()
  const board: ChainRequest<'storyboard'> = {
    ...request, chain: 'storyboard', intent: { script: storyboard, assets: {}, target: request.intent.target },
  }
  const candidate = {
    chain: 'storyboard', content: '清晨', basisRefs: [storyboard],
    shots: shotIds.map(shotId => ({ shotId, body: '湖面', durationSeconds: 4 })),
  } as const
  const { run: { id } } = store.reserve({ ...input, request: board }, sessionId, 'CNY')
  store.settle(id, { ...compiled, candidate })
  expect(store.outcome(id)).toMatchObject({ candidate })
})

it('看片的媒体区间和逐段观察按原顺序返回', () => {
  const { store } = setup()
  const mediaId = newMediaObjectId()
  const segments = [1000, 0].map(fromMs => ({ mediaId, fromMs, toMs: fromMs + 1000 }))
  const watch: ChainRequest<'watch'> = { ...request, chain: 'watch', intent: { segments } }
  const observations = segments.map(segment => ({
    ...segment, observation: '晨雾', matches: [], differences: [], unknowns: [],
  }))
  const { run: { id } } = store.reserve({ ...input, request: watch }, sessionId, 'CNY')
  store.settle(id, { ...compiled, candidate: { chain: 'watch', observations } })
  expect(store.outcome(id)).toMatchObject({ candidate: { chain: 'watch', observations } })
  expect(() => store.beginApplication(id, all, input.initiator)).toThrow('HUA_CHAIN_FORBIDDEN')
})

it('可插入计划保留节点映射、跳过原因和孤儿节点', () => {
  const { store } = setup()
  const value = { ...compile, intent: { ...compile.intent, shotIds: shotIds.slice(0, 1) } }
  const { run: { id } } = store.reserve({ ...input, request: value }, sessionId, 'CNY')
  const item = graph.items[0]!
  const candidate = { chain: 'shots_compile' as const, graph: { items: [item] } }
  store.settle(id, { ...compiled, candidate }, 'v1')
  const intent = store.beginApplication(id, all, input.initiator)
  if (intent.state !== 'pending') throw new Error('缺少计划占位')
  const result = {
    canvasId: scope.id, seq: 1, orphanNodeIds: [newNodeId()],
    items: [{
      identity: item.identity, inputFingerprint: item.inputFingerprint,
      nodes: item.nodes.map(({ key }) => ({
        key, action: 'skipped' as const, nodeId: newNodeId(), staleOutput: true, skipReason: 'prompt_edited' as const,
      })),
    }],
  }
  const receipt = { kind: 'plan', runId: id, result } as const
  store.commitApplication(intent.id, receipt)
  expect(store.outcome(id)).toMatchObject({ candidate, receipts: [receipt] })
})

it('补读最后一次修复进度，中断只提交一次且区分未派发与用量待核对', () => {
  const { store } = setup()
  const before = store.reserve(input, sessionId, 'CNY').run
  const active = store.reserve({ ...input, request: { ...request, idempotencyKey: 'active' } }, sessionId, 'CNY').run
  store.attachJob(active.id, brandString<JobId>('job'))
  const repair = store.progress(active.id, 0, usage, 2)
  expect(store.progress(active.id, 1, usage, 1)).toEqual(repair)
  expect(store.get(active.id).run).toMatchObject({ seq: 2, stage: 'repair', attempt: 2 })
  expect(new Set(store.unfinished())).toEqual(new Set([before.id, active.id]))
  for (const id of store.unfinished()) {
    expect(store.trySettle(id, 'interrupted').changed).toBe(true)
    expect(store.trySettle(id, 'cancelled').changed).toBe(false)
  }
  expect(store.unfinished()).toEqual([])
  expect(store.outcome(before.id)).toMatchObject({ status: 'interrupted', diagnostics: [] })
  expect(store.outcome(active.id)).toMatchObject({
    status: 'interrupted', errorCode: 'HUA_CHAIN_INTERRUPTED', usage, diagnostics: [{ code: 'HUA_CHAIN_OUTCOME_UNKNOWN' }],
  })
})

function applicationHost(): ChainApplicationHost {
  const documents = createFakeDocuments()
  return {
    authorize: () => {},
    targets: {
      documents, storyAssets: createFakeStoryAssets(), styleProfiles: createFakeStyleProfiles(),
      generation: { spec: key => ({
        key, kind: 'video', displayName: '视频', apiFormats: [], capabilities: { outputKind: 'video' }, pricing: { currency: 'CNY' },
      }) },
      resolveBinding: () => undefined,
      insertPlan: () => { throw new Error('不应插入计划') },
    },
    context: () => ({ documents: [], media: [] }),
    verify() { return undefined },
  }
}

it('没有占位时无需终态，准备失败时释放占位，重放只读已提交回执', () => {
  const { store } = setup()
  const { run: { id } } = store.reserve(input, sessionId, 'CNY')
  const host = applicationHost()
  expect(recoverStoredApplications(store, host, id)).toEqual([])
  store.settle(id, script)
  const outcome = vi.spyOn(store, 'outcome').mockImplementationOnce(() => {
    expect(store.pendingApplications(id)).toHaveLength(1)
    return undefined
  })
  const apply = () => applyStoredCandidate(store, host, id, all, input.initiator)
  expect(apply).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
  expect(store.pendingApplications(id)).toEqual([])
  const failure = new Error('冻结上下文暂不可用')
  vi.spyOn(host, 'context').mockImplementationOnce(() => { throw failure })
  expect(apply).toThrow(failure)
  expect(store.pendingApplications(id)).toEqual([])
  expect(host.targets.documents.list(scope)).toEqual([])
  const receipt = apply()
  outcome.mockClear()
  expect(apply()).toEqual(receipt)
  expect(outcome).not.toHaveBeenCalled()
  expect(host.targets.documents.list(scope)).toHaveLength(1)
})

it.each(['save', 'create'] as const)('文档 %s 写入后证据未落库，重启仅补记唯一可核实的版本', kind => {
  const { database, store, path } = setup()
  const host = applicationHost()
  const { documents } = host.targets
  const target = kind === 'create' ? request.intent.target : {
    kind, expectedVersion: 1,
    documentId: documents.create(scope, { kind: 'script', title: '湖', content: '初稿', author: 'person' }).id,
  }
  const value = { ...request, intent: { ...request.intent, target } }
  const { run: { id } } = store.reserve({ ...input, request: value }, sessionId, 'CNY')
  store.settle(id, script)
  database.transaction(db => { db.exec(`CREATE TRIGGER refuse_evidence BEFORE UPDATE OF target_json ON chain_applications
    BEGIN SELECT RAISE(ABORT, 'evidence'); END`) })
  expect(() => applyStoredCandidate(store, host, id, all, input.initiator)).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
  const restored = reopen(database, path).store
  const pending = restored.pendingApplications(id)
  expect(pending).toHaveLength(1)
  expect(pending[0]).not.toHaveProperty('evidence')
  const verify = vi.fn<ChainApplicationHost['verify']>((source, candidate, intent) => {
    if (source.chain !== 'screenplay' || candidate.chain !== 'screenplay') return undefined
    const saved = source.intent.target
    if (saved.kind !== 'save') return undefined
    const { documentId, version, content } = documents.read(saved.documentId)
    if (version !== saved.expectedVersion + 1 || content !== candidate.content) return undefined
    return { kind: 'document', runId: intent.runId, documentId, version }
  })
  const recovered = recoverStoredApplications(restored, { ...host, verify }, id)
  expect(verify).toHaveBeenCalledWith(value, script.candidate, pending[0])
  const retry = () => applyStoredCandidate(restored, host, id, all, input.initiator)
  if (target.kind === 'save') {
    const receipt = { kind: 'document', runId: id, documentId: target.documentId, version: 2 }
    expect(recovered).toEqual([receipt])
    expect(retry()).toEqual(receipt)
    expect(restored.pendingApplications(id)).toEqual([])
  } else {
    expect(recovered).toEqual([])
    expect(retry).toThrow('HUA_CHAIN_WRITE_CONFLICT')
    expect(restored.pendingApplications(id)).toEqual(pending)
  }
  expect(restored.outcome(id)?.receipts).toEqual(recovered)
  expect(documents.list(scope)).toMatchObject([{ currentVersion: kind === 'save' ? 2 : 1 }])
})

it('目标写入后最终回执提交中断，重启从持久化回执补记', () => {
  const { database, store, path } = setup()
  const { run } = store.reserve(input, sessionId, 'CNY')
  store.settle(run.id, script)
  const host = applicationHost()
  const { documents } = host.targets
  database.transaction(db => { db.exec("CREATE TRIGGER refuse_receipt BEFORE UPDATE OF receipt_json ON chain_applications BEGIN SELECT RAISE(ABORT, 'receipt'); END") })
  expect(() => applyStoredCandidate(store, host, run.id, all, input.initiator)).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
  expect(documents.list(scope)).toHaveLength(1)
  expect(store.pendingApplications(run.id)).toHaveLength(1)
  database.transaction(db => { db.exec('DROP TRIGGER refuse_receipt') })
  const restored = reopen(database, path).store
  expect(recoverStoredApplications(restored, host, run.id)).toEqual([
    { kind: 'document', runId: run.id, documentId: documents.list(scope)[0]?.id, version: 1 },
  ])
  expect(documents.list(scope)).toHaveLength(1)
  expect(restored.beginApplication(run.id, all, input.initiator)).toMatchObject({
    state: 'applied', receipt: { kind: 'document', version: 1 },
  })
})

function freezeContext(host: ChainApplicationHost, value: ChainRequest): ChainApplicationHost {
  const { context } = resolveContext(value, { ...host.targets, chains: { get: vi.fn(), outcome: vi.fn() } })
  return { ...host, context: () => context }
}

it('风格档案修订后仍可查看原候选，拒绝覆盖新修订', () => {
  const { store } = setup()
  const host = applicationHost()
  const { styleProfiles } = host.targets
  const profile = { summary: '暮色', image: { prompt: '低光' }, video: { prompt: '推镜' } }
  const { id, rev } = styleProfiles.save(scope, profile, null)
  const value: ChainRequest<'style'> = {
    ...request, chain: 'style', intent: { description: '日出', current: { id, rev } },
  }
  const frozen = freezeContext(host, value)
  const { run } = store.reserve({ ...input, request: value }, sessionId, 'CNY')
  const candidate = { chain: 'style', profile: { ...profile, summary: '日出' } } as const
  store.settle(run.id, { ...compiled, candidate })
  const edited = styleProfiles.save(scope, { ...profile, summary: '夜景' }, rev)
  expect(() => applyStoredCandidate(store, frozen, run.id, all, input.initiator)).toThrow('HUA_CHAIN_STALE_INPUT')
  expect(styleProfiles.read(scope)).toEqual(edited)
  expect(store.pendingApplications(run.id)).toEqual([])
  expect(store.outcome(run.id)).toMatchObject({ candidate, receipts: [] })
})

it.each(['修改', '删除'])('选中资产被%s后拒绝更新，释放占位并保留原候选', action => {
  const { store } = setup()
  const host = applicationHost()
  const storyAssets = createFakeStoryAssets()
  const doc = host.targets.documents.create(scope, { kind: 'script', title: '湖', content: '小船', author: 'person' })
  const asset = { type: 'prop', name: '小船' } as const
  const { id } = storyAssets.upsert(scope, asset, input.initiator)
  const value: ChainRequest<'assets_extract'> = {
    ...request, chain: 'assets_extract', intent: { script: { documentId: doc.id, version: 1 }, assets: {} },
  }
  const frozen = freezeContext({ ...host, targets: { ...host.targets, storyAssets } }, value)
  const { run } = store.reserve({ ...input, request: value }, sessionId, 'CNY')
  const itemId = brandString<AssetCandidateId>('boat')
  const candidate = {
    chain: 'assets_extract', items: [{ itemId, evidence: '小船', input: { ...asset, id, description: '木船' } }],
  } as const
  store.settle(run.id, { ...compiled, candidate })
  if (action === '删除') storyAssets.delete(id)
  else storyAssets.upsert(scope, { ...asset, id, description: '帆船' }, input.initiator)
  const upsert = vi.spyOn(storyAssets, 'upsert')
  expect(() => applyStoredCandidate(store, frozen, run.id, { kind: 'asset', itemId }, input.initiator))
    .toThrow(expect.objectContaining({ name: 'ChainError', code: 'HUA_CHAIN_STALE_INPUT' }))
  expect(upsert).not.toHaveBeenCalled()
  expect(store.pendingApplications(run.id)).toEqual([])
  expect(store.outcome(run.id)).toMatchObject({ candidate, receipts: [] })
})

function compiledShot(ratio?: string) {
  const { store, database, path } = setup()
  const host = applicationHost()
  const doc = host.targets.documents.create(scope, { kind: 'storyboard', title: '湖', content: '小船', author: 'person' })
  const mediaId = newMediaObjectId()
  const shotId = shotIds[0]!
  const video = { model: ModelKeySchema.parse('video'), params: { seed: 42, durationSeconds: 9, ...(ratio && { ratio }) } }
  const firstFrame = { model: ModelKeySchema.parse('still'), params: { seed: 24 } }
  const value: ChainRequest<'shots_compile'> = {
    ...compile, intent: {
      ...compile.intent, storyboard: { documentId: doc.id, version: 1 }, shotIds: [shotId], uploads: [mediaId], video, firstFrame,
    },
  }
  const result = compilePlanGraph({
    documentId: doc.id, locale: 'zh-Hans', compilerVersion: 'v1', video, firstFrame,
    shots: [{
      shotId, ordinal: 1, title: '湖', body: '小船 @upload_1', keyframe: { prompt: '湖面 @upload_1' },
      aspect: '16:9', duration: { kind: 'seconds', seconds: 6 },
    }],
    snapshot: { assets: [], voices: [], uploads: [{ refKey: 'upload_1', kind: 'image', mediaId, authorized: true }] },
    capabilities: {
      maxReferenceImages: 2, maxReferenceAudio: 0, maxReferenceVideos: 0, maxKeyframeInputs: 1,
      referenceAudioRequiresVisualInput: false, defaultDurationSeconds: 5, durations: { reference_images: [5, 6] },
    },
  })
  if (!result.ok || !result.insertable) throw new Error('未生成可插入计划')
  const insertPlan = vi.fn<ChainTargets['insertPlan']>((canvasId, plan) => ({
    canvasId, seq: 1, orphanNodeIds: [], items: plan.items.map(({ identity, inputFingerprint, nodes }) => ({
      identity, inputFingerprint, nodes: nodes.map(({ key }) => ({ key, action: 'created' as const, nodeId: newNodeId() })),
    })),
  }))
  const resolveBinding = vi.fn<ChainTargets['resolveBinding']>(() => mediaId)
  const frozen = freezeContext({ ...host, targets: { ...host.targets, insertPlan, resolveBinding } }, value)
  const { run } = store.reserve({ ...input, request: value }, sessionId, 'CNY')
  const candidate = { chain: 'shots_compile', graph: result.graph } as const
  const apply = () => applyStoredCandidate(store, frozen, run.id, all, input.initiator)
  return {
    store, database, path, host: frozen, run, candidate, apply, insertPlan, resolveBinding,
    documents: host.targets.documents, generation: host.targets.generation,
  }
}

it.each([undefined, '9:16'])('真实编译图按镜头画幅、请求画幅 %s 和合法单镜时长插入，逐节点核实绑定', ratio => {
  const { store, run, candidate, apply, insertPlan, resolveBinding } = compiledShot(ratio)
  const item = candidate.graph.items[0]!
  expect(item.nodes[1]).toMatchObject({ params: { seed: 42, ratio: ratio ?? '16:9', durationSeconds: 6 } })
  store.settle(run.id, { ...compiled, candidate }, 'v1')
  const receipt = apply()
  expect(receipt.kind).toBe('plan')
  expect(apply()).toEqual(receipt)
  expect(insertPlan).toHaveBeenCalledOnce()
  expect(resolveBinding.mock.calls.map(([, , key, node]) => [key, node.nodeType])).toEqual([
    ['upload_1', 'image_generation'], ['upload_1', 'video_generation'],
  ])
})

it.each(['能力变化', '模型下架', '绑定变化', '时长不符', '画幅不符', '种子不符'])('计划%s时拒绝插入并保留候选', change => {
  const { store, run, candidate, apply, insertPlan, resolveBinding, generation } = compiledShot('9:16')
  const node = candidate.graph.items[0]!.nodes[1]!
  if (node.nodeType !== 'video_generation') throw new Error('缺少视频节点')
  if (change === '时长不符') node.params.durationSeconds = 9
  if (change === '画幅不符') node.params.ratio = '16:9'
  if (change === '种子不符') node.params.seed = 13
  store.settle(run.id, { ...compiled, candidate }, 'v1')
  if (change === '绑定变化') resolveBinding.mockReturnValue(newMediaObjectId())
  if (change === '能力变化') {
    const model = generation.spec(node.model)
    vi.spyOn(generation, 'spec').mockReturnValueOnce({ ...model, capabilities: { ...model.capabilities, maxReferenceImages: 1 } })
  }
  if (change === '模型下架') {
    vi.spyOn(generation, 'spec').mockImplementationOnce(() => { throw new GenerationError('模型下架', 'HUA_GEN_MODEL_NOT_FOUND') })
  }
  const code = change === '模型下架' ? 'HUA_CHAIN_MODEL_UNAVAILABLE' : 'HUA_CHAIN_STALE_INPUT'
  expect(apply).toThrow(expect.objectContaining({ name: 'ChainError', code }))
  expect(insertPlan).not.toHaveBeenCalled()
  expect(store.pendingApplications(run.id)).toEqual([])
  expect(store.outcome(run.id)).toMatchObject({ candidate, receipts: [] })
})

it('分镜文档变版后拒绝插入并保留候选', () => {
  const { store, run, candidate, apply, insertPlan, documents } = compiledShot()
  const source = documents.list(scope)[0]
  if (!source) throw new Error('缺少分镜文档')
  documents.save(source.id, '人工修改的分镜', { expectedVersion: 1, author: 'person' })
  store.settle(run.id, { ...compiled, candidate }, 'v1')

  expect(apply).toThrow('HUA_CHAIN_STALE_INPUT')
  expect(insertPlan).not.toHaveBeenCalled()
  expect(store.pendingApplications(run.id)).toEqual([])
  expect(store.outcome(run.id)).toMatchObject({ candidate, receipts: [] })
  expect(documents.read(source.id).content).toBe('人工修改的分镜')
})

it('画布插入后回执落库中断时仅凭唯一镜头映射补记，未知映射保持待核对', () => {
  const { store, database, path, host, run, candidate, apply, insertPlan } = compiledShot()
  store.settle(run.id, { ...compiled, candidate }, 'v1')
  database.transaction(db => { db.exec(`CREATE TRIGGER refuse_plan_evidence BEFORE UPDATE OF target_json ON chain_applications
    BEGIN SELECT RAISE(ABORT, 'evidence'); END`) })

  expect(apply).toThrow('HUA_CHAIN_OUTCOME_UNKNOWN')
  expect(insertPlan).toHaveBeenCalledOnce()
  const inserted = insertPlan.mock.results[0]
  if (!inserted || inserted.type !== 'return') throw new Error('计划未插入画布')
  const receipt: ApplyReceipt = { kind: 'plan', runId: run.id, result: inserted.value }
  const restored = reopen(database, path).store
  const verify = vi.fn<ChainApplicationHost['verify']>(() => undefined)
  const recoveryHost = { ...host, verify }

  expect(recoverStoredApplications(restored, recoveryHost, run.id)).toEqual([])
  expect(restored.pendingApplications(run.id)).toHaveLength(1)
  verify.mockReturnValueOnce(receipt)
  expect(recoverStoredApplications(restored, recoveryHost, run.id)).toEqual([receipt])
  expect(applyStoredCandidate(restored, recoveryHost, run.id, all, input.initiator)).toEqual(receipt)
  expect(restored.pendingApplications(run.id)).toEqual([])
  expect(restored.outcome(run.id)).toMatchObject({ candidate, receipts: [receipt] })
  expect(insertPlan).toHaveBeenCalledOnce()
})
