/** Local single-node runs. The task service and Y.Doc each own a separate transaction. */
import { brandString } from '@deepseek-ai/dsh-brand'
import type { CanvasOrigin } from '@hua/canvas'
import { CanvasIdSchema, GenTaskIdSchema, NodeIdSchema } from '@hua/contracts'
import type { HuaDb, SqliteRow, SqliteSession } from '@hua/db'
import { UUID_V7_PATTERN, type CanvasId, type GenTaskId, type NodeId } from '@hua/ids'
import { z } from 'zod'
import {
  FlowError, HUA_FLOW_ERROR_CODES, newFlowRunId,
  type FlowErrorCode, type FlowRunId, type FlowRunStatus, type FlowRunView,
} from './contract.ts'

const identity = z.string().min(1)
const originSchema = z.discriminatedUnion('author', [
  z.strictObject({ author: z.literal('person'), clientId: identity }),
  z.strictObject({ author: z.literal('agent'), sessionId: identity, callId: identity }),
  z.strictObject({ author: z.literal('plan'), planRunId: identity }),
])
const runIdSchema = z.string().regex(UUID_V7_PATTERN).transform(id => brandString<FlowRunId>(id))
const rowSchema = z.object({
  id: runIdSchema, canvas_id: CanvasIdSchema, target_id: NodeIdSchema,
  status: z.enum(['running', 'succeeded', 'failed', 'cancelled', 'unknown']),
  origin_json: z.string(), gen_task_id: GenTaskIdSchema.nullable(),
  error_code: z.enum(HUA_FLOW_ERROR_CODES).nullable(),
  created_at: z.int(), updated_at: z.int(), started_at: z.int().nullable(), settled_at: z.int().nullable(),
})

const select = `SELECT r.*, n.gen_task_id, n.started_at, n.error_code
  FROM flow_runs r JOIN flow_node_states n ON n.run_id = r.id AND n.node_id = r.target_id
  WHERE r.target_kind = 'node'`

function decode(row: SqliteRow): FlowRunView {
  const data = rowSchema.parse(row)
  const times = {
    createdAt: data.created_at, updatedAt: data.updated_at,
    ...(data.settled_at !== null && { settledAt: data.settled_at }),
  }
  return {
    id: data.id, canvasId: data.canvas_id, target: { nodeId: data.target_id },
    origin: originSchema.parse(JSON.parse(data.origin_json)), status: data.status, ...times,
    nodes: [{
      runId: data.id, nodeId: data.target_id, status: data.status, ...times,
      ...(data.gen_task_id && { genTaskId: data.gen_task_id }),
      ...(data.started_at !== null && { startedAt: data.started_at }),
      ...(data.error_code && { errorCode: data.error_code }),
    }],
  }
}

function storage<T>(operation: () => T): T {
  try {
    return operation()
  } catch (cause) {
    throw new FlowError('HUA_FLOW_STORAGE_FAILED', { cause })
  }
}

/** Persists matching run and member transitions together, before event publication. */
export class SingleNodeStore {
  constructor(private readonly database: HuaDb) {}

  private write<T>(callback: (db: SqliteSession) => T): T {
    return storage(() => this.database.transaction(callback))
  }

  /** Reserve the idempotency key before starting any billable work. */
  start(canvasId: CanvasId, nodeId: NodeId, origin: CanvasOrigin): FlowRunId {
    const id = newFlowRunId()
    const now = Date.now()
    this.write(db => {
      db.run(`INSERT INTO flow_runs (id, canvas_id, target_kind, target_id, status, origin_json, created_at, updated_at)
        VALUES (?, ?, 'node', ?, 'running', ?, ?, ?)`, [id, canvasId, nodeId, JSON.stringify(originSchema.parse(origin)), now, now])
      db.run(`INSERT INTO flow_node_states (run_id, node_id, status, created_at, updated_at, started_at)
        VALUES (?, ?, 'running', ?, ?, ?)`, [id, nodeId, now, now, now])
    })
    return id
  }

  /** A member cannot switch tasks once bound. */
  bind(id: FlowRunId, taskId: GenTaskId): void {
    this.write(db => {
      const result = db.run(`UPDATE flow_node_states SET gen_task_id = ?
        WHERE run_id = ? AND status = 'running' AND gen_task_id IS NULL`, [taskId, id])
      if (!result.changes) throw new Error('Flow task binding conflict')
    })
  }

  /** Only the first terminal transition publishes a new snapshot. */
  finish(id: FlowRunId, status: Exclude<FlowRunStatus, 'running'>, error?: FlowErrorCode): boolean {
    const now = Date.now()
    return this.write(db => {
      const result = db.run(`UPDATE flow_runs SET status = ?, updated_at = ?, settled_at = ?
        WHERE id = ? AND target_kind = 'node' AND status = 'running'`, [status, now, now, id])
      if (!result.changes) return false
      const member = db.run(`UPDATE flow_node_states SET status = ?, updated_at = ?, settled_at = ?, error_code = ?
        WHERE run_id = ? AND status = 'running'`, [status, now, now, error ?? null, id])
      if (!member.changes) throw new Error('Flow member state conflict')
      return true
    })
  }

  status(id: FlowRunId): FlowRunView {
    const view = storage(() => this.database.read(db => {
      const row = db.get(`${select} AND r.id = ?`, [id])
      return row && decode(row)
    }))
    if (!view) throw new FlowError('HUA_FLOW_RUN_NOT_FOUND')
    return view
  }

  latest(canvasId: CanvasId, nodeId: NodeId) {
    return storage(() => this.database.read(db => {
      const row = db.get(`${select} AND r.canvas_id = ? AND r.target_id = ?
        ORDER BY r.created_at DESC, r.rowid DESC LIMIT 1`, [canvasId, nodeId])
      return row && decode(row).nodes[0]
    }))
  }

  active(taskId?: GenTaskId): FlowRunView[] {
    return storage(() => this.database.read(db => db.all(
      `${select} AND r.status = 'running'${taskId ? ' AND n.gen_task_id = ?' : ''}`, taskId ? [taskId] : [],
    ).map(decode)))
  }
}
