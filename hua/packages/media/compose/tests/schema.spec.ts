/** CMP 迁移只扩展任务，重放时保留已有快照。 */
import { COMPOSE_MIGRATIONS } from '@hua/compose'
import { openTestDatabase } from '@hua/db'
import { LOCAL_TASK_MIGRATIONS } from '@hua/gen-tasks'
import { newMediaObjectId, newProjectId, uuidv7 } from '@hua/ids'
import { MEDIA_MIGRATIONS } from '@hua/media-store'
import { expect, it, onTestFinished } from 'vitest'

it('重放 compose v1 保留快照和输入，拒绝无主任务、重复输入、非正时长和不存在的输出', () => {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  database.registerMigrations('media', MEDIA_MIGRATIONS)
  database.registerMigrations('local_tasks', LOCAL_TASK_MIGRATIONS)
  const dispose = database.registerMigrations('compose', COMPOSE_MIGRATIONS)
  const taskId = uuidv7()
  const projectId = newProjectId()
  const insert = (duration: number) => database.transaction(db => db.run(`
    INSERT INTO compose_jobs(task_id,project_id,edl_json,edl_hash,duration_ms,created_at,updated_at)
    VALUES(?,?,'{}','digest',?,1,1)`, [taskId, projectId, duration]))
  expect(() => insert(1000)).toThrow(/FOREIGN KEY/)
  database.transaction(db => db.run(`
    INSERT INTO local_tasks(task_id,kind,project_id,initiator_json,idempotency_key,input_digest,status,
      status_version,generation,cancel_requested,progress_json,created_at,updated_at)
    VALUES(?,'compose',?,'{}','key','digest','queued',1,0,0,'{}',1,1)`, [taskId, projectId]))
  expect(() => insert(0)).toThrow(/CHECK/)
  const mediaId = newMediaObjectId()
  const addInput = () => database.transaction(db => db.run(`
    INSERT INTO compose_job_inputs(task_id,media_id,created_at,updated_at)
    VALUES(?,?,1,1)`, [taskId, mediaId]))
  expect(addInput).toThrow(/FOREIGN KEY/)
  insert(1000)
  addInput()
  expect(addInput).toThrow(/UNIQUE/)
  dispose()
  database.registerMigrations('compose', COMPOSE_MIGRATIONS)
  expect(database.read(db => db.all('SELECT task_id, duration_ms FROM compose_jobs')))
    .toEqual([{ task_id: taskId, duration_ms: 1000 }])
  expect(database.read(db => db.all('SELECT task_id, media_id FROM compose_job_inputs')))
    .toEqual([{ task_id: taskId, media_id: mediaId }])
  expect(() => database.transaction(db => db.run('UPDATE compose_jobs SET output_media_id=?', [newMediaObjectId()])))
    .toThrow(/FOREIGN KEY/)
})
