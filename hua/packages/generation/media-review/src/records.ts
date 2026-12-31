/** 任务占用、备案记录与最后一次释放时间。写事务不等待网络。 */
import { z } from 'zod'
import { GenTaskIdSchema, MediaObjectIdSchema } from '@hua/contracts'
import type { HuaDb, SqliteSession } from '@hua/db'
import { uuidv7, type GenTaskId, type MediaObjectId } from '@hua/ids'
import { failures, ReviewError, type ReviewFailure } from './adapter.ts'
import type { Binding } from './bindings.ts'
import { LIVE_RECORD } from './schema.ts'

const graceMs = 600_000

const record = z.object({
  id: z.string(), media_id: MediaObjectIdSchema, adapter: z.string(), space: z.string(),
  state: z.enum(['pending', 'submitting', 'processing', 'ready', 'failed', 'rejected', 'deleting']),
  attempts: z.int().nonnegative(), next_at: z.int(), release_at: z.int().nullable(),
  remote_id: z.string().min(1).nullable(), ref: z.string().min(1).nullable(), failure: failures.nullable(),
})
export type ReviewRecord = z.infer<typeof record>

/** @param item 持久化备案。@returns 仅在删除阶段阻止自动重试的厂商错误。 */
export function deletionRefusal(item: ReviewRecord) {
  return item.state === 'deleting' && (item.failure === 'auth_failed' || item.failure === 'permission_denied')
    ? item.failure : null
}

const uses = `SELECT r.* FROM media_review_records r JOIN media_review_uses u ON r.id=u.record_id WHERE u.task_id=?`

export class Records {
  constructor(readonly database: HuaDb) {}

  used(taskId: GenTaskId) {
    return this.database.read(db => db.all(uses, [taskId]).map(row => record.parse(row)))
  }

  list() {
    return this.database.read(db => db.all('SELECT * FROM media_review_records ORDER BY created_at').map(row => {
      const item = record.parse(row)
      const tasks = db.all('SELECT task_id FROM media_review_uses WHERE record_id=?', [item.id])
      return { ...item, tasks: tasks.map(task => GenTaskIdSchema.parse(task.task_id)) }
    }))
  }

  attach(taskId: GenTaskId, binding: Binding, media: readonly MediaObjectId[]) {
    this.database.transaction(db => {
      const now = Date.now()
      for (const id of media) {
        const item = db.get(`INSERT INTO media_review_records(id,adapter,space,media_id,state,next_at,created_at,updated_at)
          VALUES(?,?,?,?,'pending',?,?,?) ON CONFLICT(adapter,space,media_id) WHERE ${LIVE_RECORD}
          DO UPDATE SET manual=0,release_at=NULL,updated_at=excluded.updated_at RETURNING id`,
        [uuidv7(), binding.adapter, binding.space, id, now, now, now])
        if (!item) throw new ReviewError('space_unavailable')
        db.run('INSERT INTO media_review_uses VALUES(?,?,?,?) ON CONFLICT DO NOTHING', [taskId, String(item.id), now, now])
      }
    })
  }

  release(db: SqliteSession, taskId: GenTaskId) {
    const now = Date.now()
    const removed = db.all('DELETE FROM media_review_uses WHERE task_id=? RETURNING record_id', [taskId])
    for (const item of removed) {
      db.run(`UPDATE media_review_records SET release_at=?,updated_at=?
        WHERE id=? AND NOT EXISTS(SELECT 1 FROM media_review_uses WHERE record_id=media_review_records.id)`,
      [now + graceMs, now, String(item.record_id)])
    }
  }

  get(id: string) {
    const row = this.database.read(db => db.get('SELECT * FROM media_review_records WHERE id=?', [id]))
    if (!row) throw new ReviewError('space_unavailable')
    return record.parse(row)
  }

  retry(item: ReviewRecord) {
    return this.database.transaction(db => {
      const now = Date.now()
      if (item.release_at === null || (item.state !== 'failed' && item.state !== 'rejected')
        || db.get(`SELECT 1 FROM media_review_records WHERE adapter=? AND space=? AND media_id=? AND ${LIVE_RECORD}`,
          [item.adapter, item.space, item.media_id])) throw new ReviewError('space_unavailable')
      if (item.state === 'rejected') {
        // 已拒绝的副本独立回收，换用新的上传名称。
        db.run("UPDATE media_review_records SET state='deleting',failure=NULL,release_at=?,updated_at=? WHERE id=?", [now, now, item.id])
        const id = uuidv7()
        db.run(`INSERT INTO media_review_records(id,adapter,space,media_id,state,manual,next_at,release_at,created_at,updated_at)
          VALUES(?,?,?,?,'pending',1,?,?,?,?)`, [id, item.adapter, item.space, item.media_id, now, now + graceMs, now, now])
        return id
      }
      // 提交结果未知时保留名称，先按名称找回再决定是否上传。
      db.run(`UPDATE media_review_records SET state=CASE WHEN remote_id IS NULL THEN 'submitting' ELSE 'processing' END,
        manual=1,failure=NULL,attempts=0,next_at=?,release_at=?,updated_at=?
        WHERE id=?`, [now, now + graceMs, now, item.id])
      db.run('UPDATE media_review_routes SET refresh=1 WHERE review_id=?', [item.id])
      return item.id
    })
  }

  manual() {
    const now = Date.now()
    return this.database.read(db => db.all(`SELECT * FROM media_review_records WHERE manual=1 AND next_at<=? AND release_at>?
      AND state IN ('pending','submitting','processing')`, [now, now]).map(row => record.parse(row)))
  }

  active(id: string) {
    return this.database.read(db => !!db.get(`SELECT 1 FROM media_review_records
      WHERE id=? AND (release_at IS NULL OR (manual=1 AND release_at>? AND state!='deleting'))`, [id, Date.now()]))
  }

  save(item: ReviewRecord, fields: Partial<ReviewRecord>) {
    const next = { ...item, ...fields }
    this.database.transaction(db => {
      const result = db.run(`UPDATE media_review_records SET state=?,remote_id=?,ref=?,failure=?,attempts=?,next_at=?,updated_at=?
        WHERE id=? AND state=?`, [next.state, next.remote_id, next.ref, next.failure, next.attempts, next.next_at, Date.now(), item.id, item.state])
      if (result.changes && (next.state === 'ready' || next.state === 'rejected')) {
        db.run('UPDATE media_review_routes SET cleanup=1 WHERE review_id=?', [item.id])
      }
    })
  }

  due(bindings: readonly Binding[]) {
    if (!bindings.length) return []
    return this.database.read(db => db.all(`SELECT * FROM media_review_records WHERE release_at<=?
      AND (state!='deleting' OR failure IS NULL OR failure NOT IN ('auth_failed','permission_denied'))
      AND (adapter,space) IN (SELECT json_extract(value,'$[0]'),json_extract(value,'$[1]') FROM json_each(?))
      ORDER BY release_at LIMIT 20`, [Date.now(), JSON.stringify(bindings.map(row => [row.adapter, row.space]))])
      .map(row => record.parse(row)))
  }

  claimRemoval(item: ReviewRecord, immediate: boolean, remote: boolean) {
    return this.database.transaction(db => {
      const claimed = db.run(`UPDATE media_review_records SET state='deleting',manual=0,release_at=?,updated_at=?,
        failure=CASE WHEN state='deleting' THEN failure END
        WHERE id=? AND state=? AND release_at=? AND (release_at<=? OR ?=1)`,
      [Date.now(), Date.now(), item.id, item.state, item.release_at, Date.now(), Number(immediate)])
      if (!claimed.changes) return false
      db.run('UPDATE media_review_routes SET cleanup=1 WHERE review_id=?', [item.id])
      // 仅清理本机时不能留下可在插件恢复后触发厂商删除的记录。
      if (!remote) db.run('DELETE FROM media_review_records WHERE id=?', [item.id])
      return true
    })
  }

  finishRemoval(id: string, failure?: ReviewFailure) {
    this.database.transaction(db => failure
      ? db.run("UPDATE media_review_records SET release_at=?,failure=?,updated_at=? WHERE id=? AND state='deleting'",
        [Date.now() + 300_000, failure, Date.now(), id])
      : db.run("DELETE FROM media_review_records WHERE id=? AND state='deleting'", [id]))
  }
}
