/** Local run and member transitions. Cancellation blocks task submission in the same transaction. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CanvasOrigin } from '@hua/canvas'
import { CanvasIdSchema, ConnectionIdSchema, GenTaskIdSchema, MediaObjectIdSchema, ModelKeySchema, NodeIdSchema, NodeMediaSlotsSchema, PriceSpecSchema } from '@hua/contracts'
import { consumeTaskRestore, type HuaDb, type SqliteRow, type SqliteSession } from '@hua/db'
import { hasGenerationTask, type GenTasks } from '@hua/gen-tasks'
import { UUID_V7_PATTERN, type CanvasId, type GenTaskId, type MediaObjectId, type NodeId } from '@hua/ids'
import { z } from 'zod'
import {
  FlowError, HUA_FLOW_ERROR_CODES, newFlowRunId,
  type FlowErrorCode, type FlowRunId, type FlowRunRequest, type FlowRunStatus, type FlowRunView, type NodeRunState, type PlannedGeneration,
} from './contract.ts'
import { dependenciesSchema, type Dependencies } from './dependencies.ts'
import type { FlowMember } from './graph.ts'

const reservationBudgetSchema = z.object({
  amount: z.number().nonnegative(),
  currency: z.string().trim().min(1),
})
const jsonParamsSchema = z.record(z.string(), z.unknown())
const plannedInputSchema = z.object({
  selectedServiceId: ConnectionIdSchema.optional(),
  model: ModelKeySchema.optional(),
  params: z.record(z.string(), z.union([z.string(), z.number()])),
  media: z.array(z.object({
    kind: z.enum(['image', 'video', 'audio']),
    role: z.enum(['reference', 'first_frame', 'last_frame', 'input']),
    mediaObjectId: MediaObjectIdSchema.optional(),
  })),
})
const reservedInputSchema = z.object({
  model: ModelKeySchema,
  mediaSlots: NodeMediaSlotsSchema.optional(),
  dependencies: dependenciesSchema.optional(),
  draftParams: jsonParamsSchema,
  realPersonMode: z.boolean().optional(),
  params: jsonParamsSchema,
})
const estimateSchema = reservationBudgetSchema.extend({
  direct: z.literal(true).optional(),
  spec: PriceSpecSchema.optional(),
  byok: reservedInputSchema.optional(),
  cloud: reservedInputSchema.extend({
    accountId: z.string().min(1),
    environment: z.string().min(1),
    priceVersion: z.string().min(1),
    expiresAt: z.number(),
    priceSpec: PriceSpecSchema.optional(),
    metrics: z.record(z.string(), z.number()).optional(),
  }).optional(),
})
/** Budget, inputs and cloud approval terms reserved for one member. */
export type ReservedEstimate = z.infer<typeof estimateSchema>

/** 只统计尚未移交 TSK 的成员。排队取消、上游失败导致跳过和终态都随状态事务释放。 */
export function readFlowReservations(db: SqliteSession, sessionId: string) {
  if (!db.get("SELECT 1 FROM sqlite_master WHERE type='table' AND name='flow_runs'")) return []
  const rows = db.all(`
    SELECT n.run_id, n.node_id, n.status, n.estimate_json
    FROM flow_runs r JOIN flow_node_states n ON n.run_id=r.id
    WHERE r.status='running' AND json_extract(r.origin_json,'$.sessionId')=?
      AND n.status IN ('queued','running') AND n.gen_task_id IS NULL AND n.estimate_json IS NOT NULL`, [sessionId])
  return rows.flatMap(row => {
    if (row.status === 'running' && hasGenerationTask(db, `${runIdSchema.parse(row.run_id)}:${NodeIdSchema.parse(row.node_id)}`)) return []
    return [reservationBudgetSchema.parse(JSON.parse(z.string().parse(row.estimate_json)))]
  })
}

const identity = z.string().min(1)
const originSchema = z.discriminatedUnion('author', [
  z.strictObject({ author: z.literal('person'), clientId: identity }),
  z.strictObject({ author: z.literal('agent'), sessionId: identity, callId: identity }),
  z.strictObject({ author: z.literal('plan'), planRunId: identity }),
])
const runIdSchema = z.string().regex(UUID_V7_PATTERN).transform(id => brandString<FlowRunId>(id))
const runStatus = z.enum(['running', 'succeeded', 'failed', 'cancelled', 'unknown'])
const timestamps = {
  created_at: z.int(), updated_at: z.int(), settled_at: z.int().nullable(),
}
const runSchema = z.object({
  id: runIdSchema, canvas_id: CanvasIdSchema,
  target_kind: z.enum(['node', 'group']), target_id: NodeIdSchema,
  status: runStatus, origin_json: z.string(), plan_json: z.string().nullable(), ...timestamps,
})
const memberSchema = z.object({
  run_id: runIdSchema, node_id: NodeIdSchema, status: runStatus.or(z.enum(['queued', 'skipped'])),
  planned_input_json: z.string().nullable(),
  gen_task_id: GenTaskIdSchema.nullable(), error_code: z.enum(HUA_FLOW_ERROR_CODES).nullable(),
  error_detail: z.string().nullable(), started_at: z.int().nullable(), ...timestamps,
})
const planSchema = z.array(z.object({ nodeId: NodeIdSchema, predecessors: z.array(NodeIdSchema) }))

type StartTarget = Extract<FlowRunRequest, { nodeId: NodeId }> | { readonly groupId: NodeId; readonly plan: readonly FlowMember[] }
type Outcome = Exclude<FlowRunStatus, 'running'>

function times(row: z.infer<typeof runSchema> | z.infer<typeof memberSchema>) {
  return {
    createdAt: row.created_at, updatedAt: row.updated_at,
    ...(row.settled_at !== null && { settledAt: row.settled_at }),
  }
}

function decodeMember(row: SqliteRow): NodeRunState {
  const node = memberSchema.parse(row)
  return {
    runId: node.run_id, nodeId: node.node_id, status: node.status, ...times(node),
    ...(node.planned_input_json !== null && { plannedInput: plannedInputSchema.parse(JSON.parse(node.planned_input_json)) }),
    ...(node.gen_task_id !== null && { genTaskId: node.gen_task_id }),
    ...(node.error_code !== null && { errorCode: node.error_code }),
    ...(node.error_detail !== null && { errorDetail: node.error_detail }),
    ...(node.started_at !== null && { startedAt: node.started_at }),
  }
}

function members(db: SqliteSession, id: FlowRunId): NodeRunState[] {
  return db.all('SELECT * FROM flow_node_states WHERE run_id = ? ORDER BY rowid', [id]).map(decodeMember)
}

function decodeRun(db: SqliteSession, row: SqliteRow): FlowRunView {
  const run = runSchema.parse(row)
  return {
    id: run.id, canvasId: run.canvas_id, origin: originSchema.parse(JSON.parse(run.origin_json)),
    target: run.target_kind === 'node' ? { nodeId: run.target_id } : { groupId: run.target_id },
    status: run.status, ...times(run), nodes: members(db, run.id),
  }
}

function readPlan(db: SqliteSession, id: FlowRunId, nodes: readonly NodeRunState[]): FlowMember[] {
  const json = db.get('SELECT plan_json FROM flow_runs WHERE id = ?', [id])?.plan_json
  const plan = planSchema.parse(JSON.parse(z.string().parse(json)))
  const unmatched = new Set(nodes.map(node => node.nodeId))
  const seen = new Set<NodeId>()
  for (const { nodeId, predecessors } of plan) {
    if (!unmatched.delete(nodeId) || predecessors.some(source => !seen.has(source))) {
      throw new Error('Flow plan does not match its member states or dependency order')
    }
    seen.add(nodeId)
  }
  if (unmatched.size || !plan.length) throw new Error('Flow plan is missing members')
  return plan
}

function storage<T>(operation: () => T): T {
  try {
    return operation()
  } catch (cause) {
    throw new FlowError('HUA_FLOW_STORAGE_FAILED', { cause })
  }
}

function updateRun(db: SqliteSession, id: FlowRunId, now: number): void {
  const nodes = members(db, id)
  let status: FlowRunStatus = 'running'
  if (nodes.every(node => node.settledAt !== undefined)) {
    if (nodes.some(node => node.status === 'unknown')) status = 'unknown'
    else if (nodes.some(node => node.status === 'cancelled')) status = 'cancelled'
    else status = nodes.every(node => node.status === 'succeeded') ? 'succeeded' : 'failed'
  }
  db.run('UPDATE flow_runs SET status = ?, updated_at = ?, settled_at = ? WHERE id = ?',
    [status, now, status === 'running' ? null : now, id])
}

function settleQueuedDescendants(db: SqliteSession, id: FlowRunId, nodeId: NodeId, now: number, status: 'cancelled' | 'skipped') {
  const nodes = members(db, id)
  const queued = new Set(nodes.filter(node => node.status === 'queued').map(node => node.nodeId))
  const blocked = new Set([nodeId])
  let changed = false
  for (const member of readPlan(db, id, nodes)) {
    if (!member.predecessors.some(source => blocked.has(source))) continue
    blocked.add(member.nodeId)
    if (!queued.has(member.nodeId)) continue
    db.run(`UPDATE flow_node_states SET status = ?, updated_at = ?, settled_at = ?, error_code = ?
      WHERE run_id = ? AND node_id = ? AND status = 'queued'`,
    [status, now, now, status === 'skipped' ? 'HUA_FLOW_UPSTREAM_FAILED' : null, id, member.nodeId])
    changed = true
  }
  return changed
}

/** Member changes, dependency skips and aggregate status commit before publication. */
export class FlowStore {
  constructor(private readonly database: HuaDb) {}

  private write<T>(callback: (db: SqliteSession) => T): T {
    return storage(() => this.database.transaction(callback))
  }

  /** 备份之后可能已提交尚未绑定任务的成员。已绑定成员仍按任务 ID 对账。 */
  settleRestoredReservations(): FlowRunId[] {
    return this.write(db => {
      if (!consumeTaskRestore(db, 'flows')) return []
      const now = Date.now()
      const rows = db.all(`UPDATE flow_node_states
        SET status = 'unknown', updated_at = ?, settled_at = ?, inputs_json = NULL
        WHERE status IN ('queued', 'running') AND gen_task_id IS NULL
        RETURNING run_id`, [now, now])
      const ids = new Set(rows.map(row => runIdSchema.parse(row.run_id)))
      for (const id of ids) updateRun(db, id, now)
      return [...ids]
    })
  }

  /** Reserve member idempotency keys and, for a group, freeze the dependency order. */
  start(canvasId: CanvasId, origin: CanvasOrigin, target: StartTarget,
    reservations?: ReadonlyMap<NodeId, ReservedEstimate>, planned: ReadonlyMap<NodeId, PlannedGeneration> = new Map()): FlowRunId {
    const id = newFlowRunId()
    const now = Date.now()
    const group = 'groupId' in target
    this.write(db => {
      const plan = group ? target.plan : target.predecessorRuns?.map(runId => {
        const row = db.get(`SELECT n.gen_task_id FROM flow_node_states n JOIN flow_runs r ON r.id=n.run_id
          WHERE r.id=? AND r.canvas_id=? AND r.target_kind='node' AND n.status='succeeded'`, [runId, canvasId])
        return GenTaskIdSchema.parse(row?.gen_task_id)
      })
      db.run(`INSERT INTO flow_runs (id, canvas_id, target_kind, target_id, status, origin_json, created_at, updated_at, plan_json)
        VALUES (?, ?, ?, ?, 'running', ?, ?, ?, ?)`,
      [id, canvasId, group ? 'group' : 'node', group ? target.groupId : target.nodeId,
        JSON.stringify(originSchema.parse(origin)), now, now, plan ? JSON.stringify(plan) : null])
      for (const nodeId of group ? target.plan.map(member => member.nodeId) : [target.nodeId]) {
        const input = planned.get(nodeId)
        const estimate = reservations && estimateSchema.parse(reservations.get(nodeId))
        db.run(`INSERT INTO flow_node_states (run_id, node_id, status, created_at, updated_at, started_at, estimate_json, planned_input_json)
          VALUES (?, ?, ?, ?, ?, ?, ?, ?)`, [id, nodeId, group ? 'queued' : 'running', now, now, group ? null : now,
          estimate ? JSON.stringify(estimate) : null, input ? JSON.stringify(input) : null])
      }
    })
    return id
  }

  plan(run: FlowRunView): FlowMember[] {
    return storage(() => this.database.read(db => readPlan(db, run.id, run.nodes)))
  }

  /** 单节点向下重跑的前驱在运行开始时已确定，组内前驱在本节点就绪时才有任务 ID。 */
  upstreamTasks(run: FlowRunView, nodeId: NodeId): GenTaskId[] {
    return storage(() => this.database.read(db => {
      if ('nodeId' in run.target) {
        const json = db.get('SELECT plan_json FROM flow_runs WHERE id=?', [run.id])?.plan_json
        return json === null ? [] : z.array(GenTaskIdSchema).parse(JSON.parse(z.string().parse(json)))
      }
      const member = readPlan(db, run.id, run.nodes).find(node => node.nodeId === nodeId)
      if (!member) throw new Error('Flow plan is missing the requested member')
      const tasks = new Map(run.nodes.map(node => [node.nodeId, node.genTaskId]))
      return member.predecessors.map(id => GenTaskIdSchema.parse(tasks.get(id)))
    }))
  }

  /** Mark a queued member as starting before attempting task creation. */
  activate(id: FlowRunId, nodeId: NodeId): boolean {
    const now = Date.now()
    return this.write(db => !!db.run(`UPDATE flow_node_states SET status = 'running', started_at = ?, updated_at = ?
      WHERE run_id = ? AND node_id = ? AND status = 'queued'`, [now, now, id, nodeId]).changes)
  }

  /** Refresh resolved upstream outputs when a group member starts preparing its task. */
  updatePlannedInput(id: FlowRunId, nodeId: NodeId, input: PlannedGeneration): void {
    this.write(db => db.run(`UPDATE flow_node_states SET planned_input_json = ?
      WHERE run_id = ? AND node_id = ? AND status = 'running' AND gen_task_id IS NULL`,
    [JSON.stringify(input), id, nodeId]))
  }

  /** Direct cloud members retain their permission while queued or restored. */
  direct(id: FlowRunId, nodeId: NodeId): boolean {
    return storage(() => this.database.read(db => db.get(
      "SELECT json_extract(estimate_json, '$.direct') AS direct FROM flow_node_states WHERE run_id = ? AND node_id = ?",
      [id, nodeId],
    )?.direct === 1))
  }

  /** Save the resolved sources before TSK can commit a task, even if binding is interrupted. */
  recordInputs(id: FlowRunId, nodeId: NodeId, inputs: Dependencies, firstFrame?: MediaObjectId) {
    return this.write(db => {
      // A continuation always reserves the first slot for its derived frame.
      const result = db.get(`UPDATE flow_node_states SET inputs_json = ?,
        planned_input_json = CASE WHEN ? IS NULL THEN planned_input_json
          ELSE json_set(planned_input_json, '$.media[0].mediaObjectId', ?) END
        WHERE run_id = ? AND node_id = ? AND status = 'running' AND gen_task_id IS NULL RETURNING estimate_json`,
      [JSON.stringify(inputs), firstFrame ?? null, firstFrame ?? null, id, nodeId])
      if (!result) throw new Error('Flow input reservation conflict')
      return result.estimate_json === null ? undefined : estimateSchema.parse(JSON.parse(z.string().parse(result.estimate_json)))
    })
  }

  /** Only the last successful completion per node owns a comparison snapshot. */
  baselines(canvasId: CanvasId): Map<NodeId, Dependencies> {
    return storage(() => this.database.read(db => {
      const rows = db.all(`SELECT n.node_id, n.inputs_json FROM flow_node_states n JOIN flow_runs r ON n.run_id = r.id
        WHERE r.canvas_id = ? AND n.status = 'succeeded' AND n.inputs_json IS NOT NULL`, [canvasId])
      return new Map(rows.map(row => [
        NodeIdSchema.parse(row.node_id), dependenciesSchema.parse(JSON.parse(z.string().parse(row.inputs_json))),
      ]))
    }))
  }

  /** A member cannot switch tasks once bound. */
  bind(id: FlowRunId, nodeId: NodeId, taskId: GenTaskId): void {
    const now = Date.now()
    this.write(db => {
      const result = db.run(`UPDATE flow_node_states SET gen_task_id = ?, planned_input_json = NULL, updated_at = ?
        WHERE run_id = ? AND node_id = ? AND status = 'running' AND gen_task_id IS NULL`, [taskId, now, id, nodeId])
      if (!result.changes) throw new Error('Flow task binding conflict')
      db.run('UPDATE flow_runs SET updated_at = ? WHERE id = ?', [now, id])
    })
  }

  /** Skip every queued descendant of an unsuccessful member in the same transaction. */
  finish(run: FlowRunView, nodeId: NodeId, status: Outcome, error?: FlowErrorCode, detail?: string): boolean {
    const now = Date.now()
    const group = 'groupId' in run.target
    return this.write(db => {
      const result = db.run(`UPDATE flow_node_states SET status = ?, updated_at = ?, settled_at = ?, error_code = ?, error_detail = ?
        WHERE run_id = ? AND node_id = ? AND status = 'running'`, [status, now, now, error ?? null, detail ?? null, run.id, nodeId])
      if (!result.changes) return false
      if (status === 'succeeded') {
        db.run(`UPDATE flow_node_states SET inputs_json = NULL
          WHERE node_id = ? AND status = 'succeeded' AND inputs_json IS NOT NULL AND run_id <> ?
          AND run_id IN (SELECT id FROM flow_runs WHERE canvas_id = ?)`, [nodeId, run.id, run.canvasId])
      } else {
        db.run('UPDATE flow_node_states SET inputs_json = NULL WHERE run_id = ? AND node_id = ?', [run.id, nodeId])
      }
      if (group && status !== 'succeeded') settleQueuedDescendants(db, run.id, nodeId, now, 'skipped')
      updateRun(db, run.id, now)
      return true
    })
  }

  /** 上游取消尚待确认时，先释放排队后继的预留，保留所有在途任务。 */
  cancelQueuedDescendants(id: FlowRunId, nodeId: NodeId): boolean {
    const now = Date.now()
    return this.write(db => {
      if (!settleQueuedDescendants(db, id, nodeId, now, 'cancelled')) return false
      updateRun(db, id, now)
      return true
    })
  }

  cancellationRequested(id: FlowRunId): boolean {
    return storage(() => this.database.read(db =>
      db.get('SELECT cancel_requested FROM flow_runs WHERE id = ?', [id])?.cancel_requested === 1))
  }

  /** Persist intent even when every member is already active. Returns whether queued members changed. */
  requestCancellation(id: FlowRunId, tasks: Pick<GenTasks, 'blockSubmission'>): boolean {
    const now = Date.now()
    return this.write(db => {
      db.run("UPDATE flow_runs SET cancel_requested = 1, updated_at = ? WHERE id = ? AND status = 'running' AND cancel_requested = 0", [now, id])
      for (const member of members(db, id)) {
        tasks.blockSubmission(db, `${id}:${member.nodeId}`)
      }
      const result = db.run(`UPDATE flow_node_states SET status = 'cancelled', updated_at = ?, settled_at = ?
        WHERE run_id = ? AND status = 'queued'`, [now, now, id])
      if (!result.changes) return false
      updateRun(db, id, now)
      return true
    })
  }

  status(id: FlowRunId): FlowRunView {
    const view = storage(() => this.database.read(db => {
      const row = db.get('SELECT * FROM flow_runs WHERE id = ?', [id])
      return row && decodeRun(db, row)
    }))
    if (!view) throw new FlowError('HUA_FLOW_RUN_NOT_FOUND')
    return view
  }

  latest(canvasId: CanvasId, nodeId: NodeId): NodeRunState | undefined {
    return storage(() => this.database.read(db => {
      const row = db.get(`SELECT n.* FROM flow_node_states n JOIN flow_runs r ON r.id = n.run_id
        WHERE n.node_id = ? AND r.canvas_id = ? ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1`, [nodeId, canvasId])
      return row && decodeMember(row)
    }))
  }

  active(filter?: { taskId: GenTaskId } | { canvasId: CanvasId }): FlowRunView[] {
    return storage(() => this.database.read(db => {
      const rows = filter && 'taskId' in filter
        ? db.all(`SELECT r.* FROM flow_runs r JOIN flow_node_states n ON r.id = n.run_id
            WHERE n.gen_task_id = ? AND r.status = 'running'`, [filter.taskId])
        : db.all("SELECT * FROM flow_runs WHERE status = 'running' AND (? IS NULL OR canvas_id = ?)",
          [filter?.canvasId ?? null, filter?.canvasId ?? null])
      return rows.map(row => decodeRun(db, row))
    }))
  }
}
