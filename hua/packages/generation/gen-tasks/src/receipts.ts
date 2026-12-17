/** SQLite 投递租约。每批使用独立令牌，迟到的写回不能覆盖新持有人的结果。 */
import { randomUUID } from 'node:crypto'
import { SessionId } from '@deepseek-ai/dsh-session'
import { GenTaskIdSchema } from '@hua/contracts'
import type { HuaDb } from '@hua/db'
import type { GenTaskId } from '@hua/ids'

/** 一次任务状态通知的持久键。 */
export interface TaskNotice {
  readonly taskId: GenTaskId
  readonly statusVersion: number
}

/** 用于续租和写回同一批通知的所有权凭据。 */
export interface DeliveryLease {
  readonly owner: string
  readonly notices: readonly TaskNotice[]
}

/** 投递方可用的收据操作，租约仅覆盖本次领取的状态版本。 */
export type DeliveryReceipts = Pick<Receipts, 'scan' | 'claim' | 'renew' | 'finish'>

/** 扫描和领取使用同一到期条件，未到期的租约留给原持有人。 */
export class Receipts {
  constructor(private readonly database: HuaDb, private readonly leaseMs: number) {}

  /** 返回有可领取收据的会话及下一次租约到期时间。 */
  scan(now: number): { readonly sessions: ReadonlySet<SessionId>; readonly next: number } {
    const sessions = new Set<SessionId>()
    let next = Infinity
    const rows = this.database.read(db => db.all(`
      SELECT DISTINCT session_id, CASE WHEN state='delivering' THEN lease_until END AS deadline
      FROM gen_task_deliveries WHERE state != 'delivered'`))
    for (const row of rows) {
      if (typeof row.deadline === 'number' && row.deadline > now) {
        next = Math.min(next, row.deadline)
      } else if (typeof row.session_id === 'string' && row.session_id.length > 0) {
        sessions.add(SessionId(row.session_id))
      }
    }
    return { sessions, next }
  }

  /** 在单个写事务内领取会话积压的全部可用版本。 */
  claim(session: SessionId, now: number): DeliveryLease | undefined {
    const owner = randomUUID()
    return this.database.transaction(db => {
      const rows = db.all(`
        UPDATE gen_task_deliveries SET state='delivering', lease_owner=?, lease_until=?
        WHERE session_id=? AND (state IN ('pending','unknown') OR
          (state='delivering' AND (lease_until IS NULL OR lease_until<=?)))
        RETURNING task_id, status_version`, [owner, now + this.leaseMs, session, now])
      if (!rows.length) return undefined
      const notices = rows.map(row => {
        const statusVersion = row.status_version
        if (typeof statusVersion !== 'number' || !Number.isSafeInteger(statusVersion) || statusVersion < 1) {
          throw new Error('Invalid task delivery version')
        }
        return { taskId: GenTaskIdSchema.parse(row.task_id), statusVersion }
      })
      return { owner, notices }
    })
  }

  /** 恢复会话和读取日志可能耗时，入队前需再次确认整批所有权。 */
  renew(lease: DeliveryLease, now: number): boolean {
    const result = this.database.transaction(db => db.run(`
      UPDATE gen_task_deliveries SET lease_until=?
      WHERE state='delivering' AND lease_owner=? AND lease_until>?`, [now + this.leaseMs, lease.owner, now]))
    return Number(result.changes) === lease.notices.length
  }

  /** 仅在存储确认后写入 delivered_at。 */
  finish(lease: DeliveryLease, state: 'pending' | 'unknown' | 'delivered', now: number): void {
    this.database.transaction(db => db.run(`
      UPDATE gen_task_deliveries SET state=?, lease_owner=NULL, lease_until=NULL, delivered_at=?
      WHERE state='delivering' AND lease_owner=?`, [state, state === 'delivered' ? now : null, lease.owner]))
  }
}
