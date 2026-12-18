import { SessionId } from '@deepseek-ai/dsh-session'
import type { HuaDb } from '@hua/db'
import { newGenTaskId } from '@hua/ids'
import { GEN_TASK_MIGRATIONS, LOCAL_TASK_MIGRATIONS } from '../../../generation/gen-tasks/src/schema.ts'
import { origin } from '../../../generation/gen-tasks/tests/fixture.ts'

export const session = SessionId('wake-test')

export function migrate(database: HuaDb) {
  database.registerMigrations('gen_tasks', GEN_TASK_MIGRATIONS)
  database.registerMigrations('local_tasks', LOCAL_TASK_MIGRATIONS)
}

export function settle(database: HuaDb, status = 'cancelled', owner = session) {
  const taskId = newGenTaskId()
  const initiator = { author: 'agent', sessionId: owner, callId: 'call' }
  database.transaction(db => {
    db.run(`INSERT INTO gen_tasks(id,origin_json,idempotency_key,model_key,draft_json,config_json,
      connection_source,status,status_version,attempt,deadline_at,cost_estimate_json,created_at,updated_at)
      VALUES(?,?,?,'image/test/demo','{}','{}','byok',?,2,1,1,'{}',1,1)`,
    [taskId, JSON.stringify({ ...origin, initiator }), taskId, status])
    db.run("INSERT INTO gen_task_deliveries(task_id,status_version,session_id,state) VALUES(?,2,?,'pending')", [taskId, owner])
  })
  return { taskId, statusVersion: 2 }
}
