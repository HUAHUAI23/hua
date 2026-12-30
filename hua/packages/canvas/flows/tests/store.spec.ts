import { openTestDatabase } from '@hua/db'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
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

it('reloads each attempt independently and discards planned inputs once a task owns them', () => {
  const { store, database, canvas, node } = setup()
  const start = (prompt: string) => store.start(canvas, { author: 'person', clientId: 'host' }, { nodeId: node },
    undefined, new Map([[node, { params: { prompt }, media: [] }]]))
  const first = start('one')
  store.finish(store.status(first), node, 'failed', 'HUA_FLOW_TAIL_FRAME_FAILED')
  const second = start('two')
  const reopened = new FlowStore(database)
  expect(reopened.status(first).nodes[0]?.plannedInput?.params.prompt).toBe('one')
  expect(reopened.latest(canvas, node)?.plannedInput?.params.prompt).toBe('two')
  reopened.bind(second, node, newGenTaskId())
  expect(store.status(second).nodes[0]?.plannedInput).toBeUndefined()
  database.transaction(db => db.run("UPDATE flow_node_states SET planned_input_json = '{}' WHERE run_id = ?", [first]))
  expect(() => store.status(first)).toThrow()
})

it('keeps the newest invocation per canvas and ignores late terminal transitions', () => {
  const { store, canvas, node, start } = setup()
  const old = start()
  const task = newGenTaskId()
  store.bind(old, node, task)
  expect(store.active({ taskId: task })).toEqual([store.status(old)])
  const current = start()
  expect(store.active({ canvasId: canvas }).map(run => run.id).sort()).toEqual([old, current].sort())
  expect(store.active({ canvasId: newCanvasId() })).toEqual([])
  expect(store.finish(store.status(old), node, 'failed', 'HUA_FLOW_TASK_FAILED')).toBe(true)
  expect(store.finish(store.status(old), node, 'succeeded')).toBe(false)
  expect(store.active({ taskId: task })).toEqual([])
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

it('promotes inputs in completion order and retains the last success across failed attempts', () => {
  const { database, store, canvas, node, start } = setup()
  const source = newNodeId()
  const inputs = () => [{ kind: 'media' as const, source, mediaIds: [newMediaObjectId()] }]
  const first = start()
  const second = start()
  const a = inputs()
  const b = inputs()
  store.recordInputs(first, node, a)
  store.recordInputs(second, node, b)
  expect(store.baselines(canvas).size).toBe(0)
  store.finish(store.status(second), node, 'succeeded')
  expect(store.baselines(canvas).get(node)).toEqual(b)
  store.finish(store.status(first), node, 'succeeded')
  const retry = start()
  store.recordInputs(retry, node, inputs())
  store.finish(store.status(retry), node, 'failed')
  expect(new FlowStore(database).baselines(canvas).get(node)).toEqual(a)
  expect(store.baselines(newCanvasId()).size).toBe(0)
  database.transaction(db => db.run("UPDATE flow_node_states SET inputs_json = '[{}]' WHERE run_id = ?", [first]))
  expect(() => store.baselines(canvas)).toThrow(expect.objectContaining({ code: 'HUA_FLOW_STORAGE_FAILED' }))
})
