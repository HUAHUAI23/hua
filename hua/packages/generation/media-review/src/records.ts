/** 任务占用、备案记录与最后一次释放时间。写事务不等待网络。 */
import { z } from 'zod'
import { GenTaskIdSchema, MediaObjectIdSchema } from '@hua/contracts'
import type { HuaDb, SqliteSession } from '@hua/db'
import { uuidv7, type GenTaskId, type MediaObjectId } from '@hua/ids'
import { ReviewError } from './adapter.ts'
import type { Binding } from './bindings.ts'
import { LIVE_RECORD } from './schema.ts'

const record = z.object({
  id: z.string(), media_id: MediaObjectIdSchema, adapter: z.string(), space: z.string(),
  state: z.enum(['pending', 'submitting', 'processing', 'ready', 'failed', 'rejected', 'deleting']),
  attempts: z.int().nonnegative(), next_at: z.int(), release_at: z.int().nullable(),
  remote_id: z.string().min(1).nullable(), ref: z.string().min(1).nullable(), failure: z.string().nullable(),
})
export type ReviewRecord = z.infer<typeof record>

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
          DO UPDATE SET release_at=NULL,updated_at=excluded.updated_at RETURNING id`,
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
      [now + 600_000, now, String(item.record_id)])
    }
  }

  active(id: string) {
    return this.database.read(db => !!db.get('SELECT 1 FROM media_review_records WHERE id=? AND release_at IS NULL', [id]))
  }

  save(item: ReviewRecord, fields: Partial<ReviewRecord>) {
    const next = { ...item, ...fields }
    this.database.transaction(db => db.run(`UPDATE media_review_records SET state=?,remote_id=?,ref=?,failure=?,attempts=?,next_at=?,updated_at=?
      WHERE id=? AND state=?`, [next.state, next.remote_id, next.ref, next.failure, next.attempts, next.next_at, Date.now(), item.id, item.state]))
  }

  due(adapters: readonly string[]) {
    if (!adapters.length) return []
    return this.database.read(db => db.all(`SELECT * FROM media_review_records WHERE release_at<=?
      AND adapter IN (SELECT value FROM json_each(?)) ORDER BY release_at LIMIT 20`, [Date.now(), JSON.stringify(adapters)])
      .map(row => record.parse(row)))
  }

  claimRemoval(id: string) {
    return this.database.transaction(db => db.run(`UPDATE media_review_records SET state='deleting',updated_at=?
      WHERE id=? AND release_at<=?`, [Date.now(), id, Date.now()]).changes !== 0)
  }

  finishRemoval(id: string, failure?: string) {
    this.database.transaction(db => failure
      ? db.run("UPDATE media_review_records SET release_at=?,failure=?,updated_at=? WHERE id=? AND state='deleting'",
        [Date.now() + 300_000, failure, Date.now(), id])
      : db.run("DELETE FROM media_review_records WHERE id=? AND state='deleting'", [id]))
  }
}
