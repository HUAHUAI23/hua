/** 目标服务在两次本机事务之间执行。结果不明时保留待核对的应用记录。 */
import { isDeepStrictEqual } from 'node:util'
import { brandString, type Branded } from '@deepseek-ai/dsh-brand'
import { InsertPlanResultSchema, isPlanItemBlocked, TaskInitiatorSchema, type TaskInitiator } from '@hua/contracts'
import type { SqliteRow, SqliteSession } from '@hua/db'
import { uuidv7 } from '@hua/ids'
import type { DocumentId } from '@hua/documents'
import type { NodeId } from '@hua/ids'
import type { AssetId } from '@hua/story-assets'
import type { StyleProfileId } from '@hua/style-profiles'
import { z } from 'zod'
import type { PlaybookRunId } from './contract.ts'
import { ChainError } from './errors.ts'
import type { ChainRequest, ChainRunId, ChainScope } from './requests.ts'
import type { ApplyReceipt, AssetCandidateId, ChainCandidate, ChainCompletion, Selection } from './results.ts'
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
  readonly evidence?: ApplyReceipt
}

/** 只有 pending 结果允许首次写目标。 */
export type ApplicationReservation = PendingApplication | { readonly state: 'applied'; readonly receipt: ApplyReceipt }

const itemId = z.string().min(1).transform(value => brandString<AssetCandidateId>(value))
const receiptSchema = z.discriminatedUnion('kind', [
  basis.extend({ kind: z.literal('document'), runId }),
  style.extend({ id: uuid.transform(value => brandString<StyleProfileId>(value)), kind: z.literal('style'), runId }),
  z.strictObject({ kind: z.literal('asset'), runId, itemId, assetId: uuid.transform(value => brandString<AssetId>(value)), refKey: z.string().min(1) }),
  z.strictObject({ kind: z.literal('plan'), runId, result: InsertPlanResultSchema }),
])
export const selectionSchema = z.discriminatedUnion('kind', [
  z.strictObject({ kind: z.literal('all') }),
  z.strictObject({ kind: z.literal('asset'), itemId }),
])
const target = z.strictObject({
  selection: selectionSchema,
  origin: TaskInitiatorSchema,
  evidence: receiptSchema.optional(),
})
const saved = z.strictObject({ seq: z.int().positive(), receipt: receiptSchema })

function isSameReceipt(left: ApplyReceipt, right: ApplyReceipt): boolean {
  return isDeepStrictEqual(left, right)
}

function key(item: Selection | ApplyReceipt): string {
  return item.kind === 'asset' ? `asset:${item.itemId}` : 'all'
}

function matchesCandidate(
  request: ChainRequest, candidate: ChainCandidate, selection: Selection, receipt: ApplyReceipt,
): boolean {
  if (selection.kind === 'asset') {
    if (candidate.chain !== 'assets_extract' || receipt.kind !== 'asset') return false
    const item = candidate.items.find(value => value.itemId === selection.itemId)
    return item?.itemId === receipt.itemId && (item.input.id === undefined || item.input.id === receipt.assetId)
  }
  if (receipt.kind === 'document' && candidate.chain === request.chain
    && (request.chain === 'screenplay' || request.chain === 'storyboard')) {
    const target = request.intent.target
    return target.kind === 'create'
      ? receipt.version === 1
      : receipt.documentId === target.documentId && receipt.version === target.expectedVersion + 1
  }
  if (receipt.kind === 'style' && candidate.chain === 'style' && request.chain === 'style') {
    const current = request.intent.current
    if (candidate.unchanged) return current !== undefined && receipt.id === current.id && receipt.rev === current.rev
    return current ? receipt.id === current.id && receipt.rev === current.rev + 1 : receipt.rev === 1
  }
  if (receipt.kind === 'plan' && candidate.chain === 'shots_compile' && request.chain === 'shots_compile'
    && receipt.result.canvasId === request.intent.canvasId
    && receipt.result.items.length === candidate.graph.items.length) {
    return candidate.graph.items.every((item, index) => {
      const applied = receipt.result.items[index]
      return applied !== undefined
        && applied.identity.documentId === item.identity.documentId
        && applied.identity.shotId === item.identity.shotId
        && applied.inputFingerprint === item.inputFingerprint
    })
  }
  return false
}

function receiptFrom(row: SqliteRow, request: ChainRequest, candidate: ChainCandidate): ApplyReceipt {
  const { receipt } = saved.parse(JSON.parse(z.string().parse(row.receipt_json)))
  const { selection } = target.parse(JSON.parse(z.string().parse(row.target_json)))
  if (row.run_id !== receipt.runId || row.item_key !== key(receipt) || !matchesCandidate(request, candidate, selection, receipt)) {
    throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
  }
  return receipt
}

/** 回执按实际提交顺序排列，与申请顺序无关。 */
export function receipts(db: SqliteSession, entry: StoredChainRun, candidate: ChainCandidate): ApplyReceipt[] {
  return db.all(`SELECT run_id, item_key, target_json, receipt_json FROM chain_applications
    WHERE run_id=? AND state='applied' ORDER BY json_extract(receipt_json, '$.seq')`, [entry.run.id])
    .map(row => receiptFrom(row, entry.request, candidate))
}

/** 核对目标后可补记回执，只有确认未写入才能释放。 */
export function pending(db: SqliteSession, id: ChainRunId): PendingApplication[] {
  return db.all("SELECT * FROM chain_applications WHERE run_id=? AND state='pending' ORDER BY rowid", [id]).map(row => {
    const value = target.parse(JSON.parse(z.string().parse(row.target_json)))
    if (row.item_key !== key(value.selection)) throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
    return {
      selection: value.selection,
      origin: value.origin,
      ...(value.evidence ? { evidence: value.evidence } : {}),
      id: brandString<ChainApplicationId>(uuid.parse(row.id)),
      runId: id,
      state: 'pending',
    }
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
  if (prior?.state === 'applied') {
    return { state: 'applied', receipt: receiptFrom(prior, entry.request, candidate) }
  }
  if (prior) throw new ChainError('HUA_CHAIN_WRITE_CONFLICT')
  const id = brandString<ChainApplicationId>(uuidv7())
  const now = Date.now()
  db.run(`INSERT INTO chain_applications (id, created_at, updated_at, run_id, item_key, state, target_json)
    VALUES (?, ?, ?, ?, ?, 'pending', ?)`, [id, now, now, runId, item, JSON.stringify({ selection, origin })])
  return { state: 'pending', id, runId, selection, origin }
}

/** 先持久化目标服务刚返回的实际标识，供提交中断后的精确恢复。 */
export function recordEvidence(
  db: SqliteSession, id: ChainApplicationId, entry: StoredChainRun, candidate: ChainCandidate, receipt: ApplyReceipt,
): void {
  const row = db.get('SELECT * FROM chain_applications WHERE id=? AND run_id=? AND item_key=?', [id, receipt.runId, key(receipt)])
  if (!row || row.state !== 'pending') throw new ChainError('HUA_CHAIN_WRITE_CONFLICT')
  const value = target.parse(JSON.parse(z.string().parse(row.target_json)))
  if (!matchesCandidate(entry.request, candidate, value.selection, receipt)
    || (value.evidence && !isSameReceipt(value.evidence, receipt))) {
    throw new ChainError('HUA_CHAIN_OUTPUT_INVALID')
  }
  db.run('UPDATE chain_applications SET updated_at=?, target_json=? WHERE id=? AND state=\'pending\'', [
    Date.now(), JSON.stringify(target.parse({ ...value, evidence: receipt })), id,
  ])
}

/** 应用提交后的刷新通知，不包含候选正文。 */
export interface ChainAppliedEvent {
  readonly scope: ChainScope
  readonly runId: ChainRunId
  readonly seq: number
  readonly itemKey: string
  readonly targetIds: readonly (DocumentId | StyleProfileId | AssetId | NodeId)[]
  readonly warnings: readonly string[]
}

declare module '@deepseek-ai/cordis' {
  interface Events {
    /**
     * 目标回执与运行序号已提交。
     * @mode emit
     * @param event - 可由 get 和 outcome 补读的应用通知。
     */
    'hua/chains/applied'(event: ChainAppliedEvent): void
  }
}

function applied(scope: ChainScope, seq: number, receipt: ApplyReceipt): ChainAppliedEvent {
  const event = { scope, seq, runId: receipt.runId, itemKey: key(receipt), warnings: [] }
  switch (receipt.kind) {
    case 'document': return { ...event, targetIds: [receipt.documentId] }
    case 'asset': return { ...event, targetIds: [receipt.assetId] }
    case 'style': return { ...event, targetIds: [receipt.id] }
    case 'plan': {
      const nodes = receipt.result.items.flatMap(item => item.nodes)
      const warnings = new Set<string>()
      for (const node of nodes) {
        if (node.action === 'created') continue
        if (node.skipReason === 'prompt_edited') warnings.add(node.skipReason)
        if (node.staleOutput) warnings.add('stale_output')
      }
      if (receipt.result.orphanNodeIds.length) warnings.add('orphan_nodes')
      return { ...event, targetIds: nodes.map(node => node.nodeId), warnings: [...warnings] }
    }
  }
}

/** 同一意图只能完成一次，回执与运行序号一起提交。 */
export function commit(
  db: SqliteSession, id: ChainApplicationId, entry: StoredChainRun, candidate: ChainCandidate, receipt: ApplyReceipt,
): { receipt: ApplyReceipt; event?: ChainAppliedEvent } {
  const row = db.get('SELECT * FROM chain_applications WHERE id=? AND run_id=? AND item_key=?', [id, receipt.runId, key(receipt)])
  if (!row) throw new ChainError('HUA_CHAIN_WRITE_CONFLICT')
  if (row.state === 'applied') return { receipt: receiptFrom(row, entry.request, candidate) }
  const value = target.parse(JSON.parse(z.string().parse(row.target_json)))
  if (!matchesCandidate(entry.request, candidate, value.selection, receipt)
    || (value.evidence && !isSameReceipt(value.evidence, receipt))) {
    throw new ChainError('HUA_CHAIN_OUTPUT_INVALID')
  }
  const now = Date.now()
  const savedReceipt = saved.parse({ seq: entry.seq + 1, receipt })
  db.run("UPDATE chain_runs SET seq=seq+1, updated_at=? WHERE id=? AND state='succeeded'", [now, receipt.runId])
  db.run(`UPDATE chain_applications SET state='applied', updated_at=?, receipt_json=?
    WHERE id=? AND state='pending'`, [now, JSON.stringify(savedReceipt), id])
  return { receipt, event: applied(entry.run.scope, savedReceipt.seq, receipt) }
}
