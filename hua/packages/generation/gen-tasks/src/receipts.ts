/** SQLite 投递租约。每批使用独立令牌，迟到的写回不能覆盖新持有人的结果。 */
import { randomUUID } from 'node:crypto'
import { brandString } from '@deepseek-ai/dsh-brand'
import { SessionId } from '@deepseek-ai/dsh-session'
import { GenTaskIdSchema } from '@hua/contracts'
import type { HuaDb } from '@hua/db'
import { isUuidV7, type GenTaskId } from '@hua/ids'
import { parseLocalTaskScope, type LocalTaskScope, type LocalTaskId } from './local.ts'

const tables = ['gen_task_deliveries', 'local_task_deliveries'] as const

/** 生成通知沿用既有 Session 记录。本地通知按项目回查，独立于生成任务的 ID 空间。 */
export type TaskNotice =
  | { readonly kind?: 'generation'; readonly taskId: GenTaskId; readonly statusVersion: number }
  | { readonly kind: 'compose'; readonly projectId: LocalTaskScope; readonly taskId: LocalTaskId; readonly statusVersion: number }

/** 用于续租和写回同一批通知的所有权凭据。 */
export interface DeliveryLease {
  readonly owner: string
  readonly notices: readonly TaskNotice[]
}

/** 投递方可用的收据操作，租约仅覆盖本次领取的状态版本。 */
export type DeliveryReceipts = Pick<Receipts, 'scan' | 'undelivered' | 'claim' | 'renew' | 'finish'>

/** 扫描和领取使用同一到期条件，未到期的租约留给原持有人。 */
export class Receipts {
  constructor(private readonly database: HuaDb, private readonly leaseMs: number) {}

  /** 返回有可领取收据的会话及下一次租约到期时间。 */
  scan(now: number): { readonly sessions: ReadonlySet<SessionId>; readonly next: number } {
    const sessions = new Set<SessionId>()
    let next = Infinity
    const rows = this.database.read(db => tables.flatMap(table => db.all(`
      SELECT DISTINCT session_id, CASE WHEN state='delivering' THEN lease_until END AS deadline
      FROM ${table} WHERE state != 'delivered'`)))
    for (const row of rows) {
      if (typeof row.deadline === 'number' && row.deadline > now) {
        next = Math.min(next, row.deadline)
      } else if (typeof row.session_id === 'string' && row.session_id.length > 0) {
        sessions.add(SessionId(row.session_id))
      }
    }
    return { sessions, next }
  }

  /** 会话是否还有未确认送达的结果，包含正由其他持有人投递的。 */
  undelivered(session: SessionId): boolean {
    return this.database.read(db => tables.some(table =>
      db.get(`SELECT 1 FROM ${table} WHERE session_id=? AND state != 'delivered' LIMIT 1`, [session]) !== undefined))
  }

  /** 在单个写事务内领取会话积压的全部可用版本。 */
  claim(session: SessionId, now: number): DeliveryLease | undefined {
    const owner = randomUUID()
    return this.database.transaction(db => {
      const notices: TaskNotice[] = []
      for (const table of tables) {
        const project = table === 'local_task_deliveries'
          ? '(SELECT project_id FROM local_tasks WHERE task_id=local_task_deliveries.task_id)'
          : 'NULL'
        const rows = db.all(`
          UPDATE ${table} SET state='delivering', lease_owner=?, lease_until=?
          WHERE session_id=? AND (state IN ('pending','unknown') OR
            (state='delivering' AND (lease_until IS NULL OR lease_until<=?)))
          RETURNING task_id, status_version, ${project} AS project_id`, [owner, now + this.leaseMs, session, now])
        for (const row of rows) {
          const statusVersion = row.status_version
          if (typeof statusVersion !== 'number' || !Number.isSafeInteger(statusVersion) || statusVersion < 1) {
            throw new Error('Invalid task delivery version')
          }
          if (table === 'gen_task_deliveries') {
            notices.push({ taskId: GenTaskIdSchema.parse(row.task_id), statusVersion })
          } else {
            const id = row.task_id
            if (typeof id !== 'string' || !isUuidV7(id)) throw new Error('Invalid local task delivery ID')
            notices.push({ kind: 'compose', projectId: parseLocalTaskScope(row.project_id), taskId: brandString<LocalTaskId>(id), statusVersion })
          }
        }
      }
      return notices.length ? { owner, notices } : undefined
    })
  }

  /** 恢复会话和读取日志可能耗时，入队前需再次确认整批所有权。 */
  renew(lease: DeliveryLease, now: number): boolean {
    return this.database.transaction(db => {
      let count = 0
      for (const table of tables) {
        const result = db.run(`
          UPDATE ${table} SET lease_until=?
          WHERE state='delivering' AND lease_owner=? AND lease_until>?`, [now + this.leaseMs, lease.owner, now])
        count += Number(result.changes)
      }
      return count === lease.notices.length
    })
  }

  /** 仅在存储确认后写入 delivered_at。 */
  finish(lease: DeliveryLease, state: 'pending' | 'unknown' | 'delivered', now: number): void {
    this.database.transaction(db => {
      for (const table of tables) {
        db.run(`
          UPDATE ${table} SET state=?, lease_owner=NULL, lease_until=NULL, delivered_at=?
          WHERE state='delivering' AND lease_owner=?`, [state, state === 'delivered' ? now : null, lease.owner])
      }
    })
  }
}
