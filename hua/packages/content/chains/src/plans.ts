/** 一个编译运行对应一份计划；图按原顺序拆分，报告独立保留。 */
import {
  isPlanItemBlocked, planItemIdentityKey, PlanGraphSchema, type PlanGraph,
} from '@hua/contracts'
import type { SqliteSession } from '@hua/db'
import { uuidv7 } from '@hua/ids'
import { z } from 'zod'
import { ChainError } from './errors.ts'
import type { ChainRequest, ChainRunId } from './requests.ts'

function matches(graph: PlanGraph, { storyboard, shotIds }: ChainRequest<'shots_compile'>['intent']) {
  const selected = new Set(shotIds)
  return graph.items.length === shotIds.length && graph.items.every(({ identity }) =>
    identity.documentId === storyboard.documentId && selected.has(identity.shotId))
}

/** 终态和整批调整均在运行事务内写入，重编保留计划和各镜的 ID。 */
export function writePlan(
  db: SqliteSession, id: ChainRunId, request: ChainRequest, value: PlanGraph, version: string | undefined, now: number, replaceBlocked = false,
): void {
  const parsed = PlanGraphSchema.safeParse(value)
  if (request.chain !== 'shots_compile' || !version?.trim() || !parsed.success || !matches(parsed.data, request.intent)) {
    throw new ChainError('HUA_CHAIN_OUTPUT_INVALID')
  }
  const status = parsed.data.items.some(isPlanItemBlocked) ? 'blocked' : 'ready'
  let planId: string
  if (replaceBlocked) {
    const plan = db.get("SELECT id FROM plans WHERE run_id=? AND compiler_version=? AND status='blocked'", [id, version])
    if (!plan || typeof plan.id !== 'string') throw new ChainError('HUA_CHAIN_STALE_INPUT')
    planId = plan.id
    db.run('UPDATE plans SET updated_at=?, status=? WHERE id=?', [now, status, planId])
  } else {
    planId = uuidv7()
    db.run(`INSERT INTO plans (id, created_at, updated_at, run_id, canvas_id, compiler_version, status)
      VALUES (?, ?, ?, ?, ?, ?, ?)`, [planId, now, now, id, request.intent.canvasId, version, status])
  }
  for (const [ordinal, item] of parsed.data.items.entries()) {
    const { inputFingerprint, report, ...graph } = item
    db.run(`INSERT INTO plan_items (id, created_at, updated_at, plan_id, ordinal, identity_key,
      fingerprint, status, graph_json, report_json) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      ON CONFLICT(plan_id, ordinal) DO UPDATE SET updated_at=excluded.updated_at, fingerprint=excluded.fingerprint,
        status=excluded.status, graph_json=excluded.graph_json, report_json=excluded.report_json`, [
      uuidv7(), now, now, planId, ordinal, planItemIdentityKey(item.identity), inputFingerprint,
      isPlanItemBlocked(item) ? 'blocked' : 'ready', JSON.stringify(graph), JSON.stringify(report),
    ])
  }
}

/** 按 ordinal 重建整图并校验跨镜依赖、身份和阻塞状态。 */
export function readPlan(db: SqliteSession, id: ChainRunId, intent: ChainRequest<'shots_compile'>['intent']): PlanGraph {
  const rows = db.all(`SELECT i.*, p.status AS plan_status FROM plan_items i JOIN plans p ON p.id=i.plan_id
    WHERE p.run_id=? AND p.canvas_id=? ORDER BY i.ordinal`, [id, intent.canvasId])
  const items = rows.map(row => {
    const part: unknown = JSON.parse(z.string().parse(row.graph_json))
    const report: unknown = JSON.parse(z.string().parse(row.report_json))
    if (!part || typeof part !== 'object' || Array.isArray(part)) throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
    return { ...part, inputFingerprint: row.fingerprint, report }
  })
  const graph = PlanGraphSchema.parse({ items })
  if (!matches(graph, intent) || graph.items.some((item, index) => {
    const row = rows[index]
    return !row || row.ordinal !== index || row.identity_key !== planItemIdentityKey(item.identity)
      || (row.status === 'blocked') !== isPlanItemBlocked(item)
  }) || (rows[0]?.plan_status === 'blocked') !== graph.items.some(isPlanItemBlocked)) {
    throw new ChainError('HUA_CHAIN_OUTCOME_UNKNOWN')
  }
  return graph
}
