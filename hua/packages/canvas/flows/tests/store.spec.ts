import { openTestDatabase } from '@hua/db'
import { newCanvasId, newGenTaskId, newNodeId } from '@hua/ids'
import { expect, it, onTestFinished } from 'vitest'
import { FLOW_MIGRATIONS } from '../src/migrations.ts'
import { FlowStore } from '../src/store.ts'

function setup() {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  database.registerMigrations('flows', FLOW_MIGRATIONS)
  const store = new FlowStore(database)
  const canvas = newCanvasId()
  const node = newNodeId()
  const start = () => store.start(canvas, { author: 'person', clientId: 'host' }, { nodeId: node })
  return { database, store, canvas, node, start }
}

it('keeps the newest invocation per canvas and ignores late terminal transitions', () => {
  const { store, canvas, node, start } = setup()
  const old = start()
  const task = newGenTaskId()
  store.bind(old, node, task)
  expect(store.active(task)).toEqual([store.status(old)])
  const current = start()
  expect(store.finish(store.status(old), node, 'failed', 'HUA_FLOW_TASK_FAILED')).toBe(true)
  expect(store.finish(store.status(old), node, 'succeeded')).toBe(false)
  expect(store.active(task)).toEqual([])
  expect(store.status(old).nodes[0]).toMatchObject({ genTaskId: task, status: 'failed', errorCode: 'HUA_FLOW_TASK_FAILED' })
  expect(store.latest(canvas, node)?.runId).toBe(current)
  expect(store.latest(newCanvasId(), node)).toBeUndefined()
})

it('rolls back a partial settlement and rejects corrupt durable origins', () => {
  const { database, store, node, start } = setup()
  const id = start()
  database.transaction(db => { db.exec("CREATE TRIGGER block BEFORE UPDATE ON flow_node_states BEGIN SELECT RAISE(ABORT, 'blocked'); END") })
  expect(() => store.finish(store.status(id), node, 'cancelled')).toThrow(expect.objectContaining({ code: 'HUA_FLOW_STORAGE_FAILED' }))
  expect(store.status(id).status).toBe('running')
  database.transaction(db => db.run("UPDATE flow_runs SET origin_json = '{}'"))
  expect(() => store.status(id)).toThrow(expect.objectContaining({ code: 'HUA_FLOW_STORAGE_FAILED' }))
})
