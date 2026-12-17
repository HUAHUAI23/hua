/** 目标服务在两次本机事务之间执行。结果不明时保留待核对的应用记录。 */
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { InsertPlanResultSchema, isPlanItemBlocked, TaskInitiatorSchema, type TaskInitiator } from '@hua/contracts'
import type { SqliteRow, SqliteSession } from '@hua/db'
import { uuidv7 } from '@hua/ids'
import type { AssetId } from '@hua/story-assets'
import type { StyleProfileId } from '@hua/style-profiles'
import { z } from 'zod'
import type { PlaybookRunId } from './contract.ts'
import { ChainError } from './errors.ts'
import type { ChainRequest, ChainRunId } from './requests.ts'
import type { ApplyReceipt, AssetCandidateId, ChainCompletion, Selection } from './results.ts'
import type { StoredChainRun } from './store.ts'
import { basis, runId, style, uuid } from './stored-input.ts'

/** 一次确认的唯一凭据，释放后不能用于提交下一次确认。 */
export type ChainApplicationId = Branded<'HuaChainApplicationId'>

/** 目标由冻结的请求与所选候选项确定，重启后据此核对目标服务。 */
export interface PendingApplication {
  readonly state: 'pending'
  readonly id: ChainApplicationId
  readonly runId: ChainRunId
  readonly selection: Selection
  readonly origin: TaskInitiator
}

/** 只有 pending 结果允许首次写目标。 */
export type ApplicationReservation = PendingApplication | { readonly state: 'applied'; readonly receipt: ApplyReceipt }

const itemId = z.string().min(1).transform(value => brandString<AssetCandidateId>(value))
const target = z.strictObject({
  selection: z.discriminatedUnion('kind', [
    z.strictObject({ kind: z.literal('all') }),
    z.strictObject({ kind: z.literal('asset'), itemId }),
  ]),
  origin: TaskInitiatorSchema,
})
const saved = z.strictObject({
  seq: z.int().positive(),
  receipt: z.discriminatedUnion('kind', [
    basis.extend({ kind: z.literal('document'), runId }),
    style.extend({ id: uuid.transform(value => brandString<StyleProfileId>(value)), kind: z.literal('style'), runId }),
    z.strictObject({ kind: z.literal('asset'), runId, itemId, assetId: uuid.transform(value => brandString<AssetId>(value)), refKey: z.string().min(1) }),
    z.strictObject({ kind: z.literal('plan'), runId, result: InsertPlanResultSchema }),
  ]),
})

function key(item: Selection | ApplyReceipt): string {
  return item.kind === 'asset' ? `asset:${item.itemId}` : 'all'
}

function matchesTarget(request: ChainRequest, receipt: ApplyReceipt): boolean {
  return (receipt.kind === 'document' && (request.chain === 'screenplay' || request.chain === 'storyboard')
    && (request.intent.target.kind === 'create' || request.intent.target.documentId === receipt.documentId))
    || (receipt.kind === 'style' && request.chain === 'style' && (!request.intent.current || request.intent.current.id === receipt.id))
    || (receipt.kind === 'asset' && request.chain === 'assets_extract')
    || (receipt.kind === 'plan' && request.chain === 'shots_compile' && receipt.result.canvasId === request.intent.canvasId)
}

function receiptFrom(row: SqliteRow, request: ChainRequest): ApplyReceipt {
  const { receipt } = saved.parse(JSON.parse(z.string().parse(row.receipt_json)))
  if (row.run_id !== receipt.runId || row.item_key !== key(receipt) || !matchesTarget(request, receipt)) {
    throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
  }
  return receipt
}

/** 回执按实际提交顺序排列，与申请顺序无关。 */
export function receipts(db: SqliteSession, entry: StoredChainRun): ApplyReceipt[] {
  return db.all(`SELECT run_id, item_key, receipt_json FROM chain_applications
    WHERE run_id=? AND state='applied' ORDER BY json_extract(receipt_json, '$.seq')`, [entry.run.id]).map(row => receiptFrom(row, entry.request))
}

/** 核对目标后可补记回执，只有确认未写入才能释放。 */
export function pending(db: SqliteSession, id: ChainRunId): PendingApplication[] {
  return db.all("SELECT * FROM chain_applications WHERE run_id=? AND state='pending' ORDER BY rowid", [id]).map(row => {
    const value = target.parse(JSON.parse(z.string().parse(row.target_json)))
    if (row.item_key !== key(value.selection)) throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
    return { ...value, id: brandString<ChainApplicationId>(uuid.parse(row.id)), runId: id, state: 'pending' }
  })
}

/** 与执行器分离，事务内只检查候选和登记意图。 */
export function begin(
  db: SqliteSession, entry: StoredChainRun, result: ChainCompletion | undefined,
  selection: Selection, origin: TaskInitiator, owner?: PlaybookRunId,
): ApplicationReservation {
  if (entry.playbookRunId !== owner || entry.run.application === 'none') throw new ChainError('HUA_CHAIN_FORBIDDEN')
  if (result?.status !== 'succeeded') throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  const { candidate } = result
  if (selection.kind === 'asset'
    ? candidate.chain !== 'assets_extract' || !candidate.items.some(item => item.itemId === selection.itemId)
    : candidate.chain === 'assets_extract') throw new ChainError('HUA_CHAIN_INVALID_INPUT')
  if (candidate.chain === 'shots_compile' && candidate.graph.items.some(isPlanItemBlocked)) {
    throw new ChainError('HUA_CHAIN_PLAN_BLOCKED')
  }
  const runId = entry.run.id
  const item = key(selection)
  const prior = db.get('SELECT * FROM chain_applications WHERE run_id=? AND item_key=?', [runId, item])
  if (prior?.state === 'applied') return { state: 'applied', receipt: receiptFrom(prior, entry.request) }
  if (prior) throw new ChainError('HUA_CHAIN_WRITE_CONFLICT')
  const id = brandString<ChainApplicationId>(uuidv7())
  const now = Date.now()
  db.run(`INSERT INTO chain_applications (id, created_at, updated_at, run_id, item_key, state, target_json)
    VALUES (?, ?, ?, ?, ?, 'pending', ?)`, [id, now, now, runId, item, JSON.stringify({ selection, origin })])
  return { state: 'pending', id, runId, selection, origin }
}

/** 同一意图只能完成一次，回执与运行序号一起提交。 */
export function commit(db: SqliteSession, id: ChainApplicationId, entry: StoredChainRun, receipt: ApplyReceipt): ApplyReceipt {
  const row = db.get('SELECT * FROM chain_applications WHERE id=? AND run_id=? AND item_key=?', [id, receipt.runId, key(receipt)])
  if (!row) throw new ChainError('HUA_CHAIN_WRITE_CONFLICT')
  if (row.state === 'applied') return receiptFrom(row, entry.request)
  if (!matchesTarget(entry.request, receipt)) throw new ChainError('HUA_CHAIN_OUTPUT_INVALID')
  const now = Date.now()
  const value = saved.parse({ seq: entry.seq + 1, receipt })
  db.run("UPDATE chain_runs SET seq=seq+1, updated_at=? WHERE id=? AND state='succeeded'", [now, receipt.runId])
  db.run(`UPDATE chain_applications SET state='applied', updated_at=?, receipt_json=?
    WHERE id=? AND state='pending'`, [now, JSON.stringify(value), id])
  return receipt
}
