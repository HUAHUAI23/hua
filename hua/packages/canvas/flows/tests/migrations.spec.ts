import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { Config, HuaDatabase, openTestDatabase, type HuaDb } from '@hua/db'
import { newCanvasId, newGenTaskId, newNodeId } from '@hua/ids'
import { createFakeRestartGuard } from '@hua/restart-guard'
import { expect, it, onTestFinished } from 'vitest'
import * as flows from '@hua/flows'

function databaseFixture() {
  const fixture = openTestDatabase()
  onTestFinished(fixture.cleanup)
  return fixture
}

function insertRun(database: HuaDb) {
  const runId = flows.newFlowRunId()
  const canvasId = newCanvasId()
  const nodeId = newNodeId()
  const taskId = newGenTaskId()
  const origin = JSON.stringify({ author: 'person', clientId: 'local' })
  database.transaction(db => {
    db.run(`INSERT INTO flow_runs (id, canvas_id, target_kind, target_id, status, origin_json, created_at, updated_at)
      VALUES (?, ?, 'node', ?, 'running', ?, 10, 11)`, [runId, canvasId, nodeId, origin])
    db.run(`INSERT INTO flow_node_states (run_id, node_id, status, gen_task_id, created_at, updated_at, started_at)
      VALUES (?, ?, 'running', ?, 10, 11, 11)`, [runId, nodeId, taskId])
  })
  return { runId, canvasId, nodeId, taskId, origin }
}

it('counts running person-initiated flows across canvases independently of their nodes', async () => {
  const { database } = databaseFixture()
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const guard = createFakeRestartGuard()
  ctx.provide('huaDb', database)
  ctx.provide('restartGuard', guard)
  const plugin = ctx.plugin(flows)
  await plugin
  expect(guard.inspect()).toEqual([])
  const { runId } = insertRun(database)
  insertRun(database)
  expect(guard.inspect()).toEqual([{ kind: 'flow', count: 2 }])
  for (const status of ['succeeded', 'failed', 'cancelled', 'unknown']) {
    database.transaction(db => db.run('UPDATE flow_runs SET status=? WHERE id=?', [status, runId]))
    expect(guard.inspect(), status).toEqual([{ kind: 'flow', count: 1 }])
  }
  await plugin.dispose()
  expect(guard.inspect()).toEqual([])
})

it('installs both local tables on an empty Host and releases the registration on unload', async () => {
  const { database } = databaseFixture()
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  const plugin = ctx.plugin(flows)
  await plugin
  const { runId } = insertRun(database)
  for (const table of ['flow_runs', 'flow_node_states']) {
    expect(() => {
      database.transaction(db => { db.writeSyncable(table, { id: runId }) })
    }).toThrow(expect.objectContaining({ code: 'HUA_DB_TABLE_NOT_SYNCABLE' }))
  }
  expect(database.read(db => db.all('SELECT * FROM cloud_outbox'))).toEqual([])
  await plugin.dispose()
  database.registerMigrations('flows', flows.FLOW_MIGRATIONS)()
  expect(database.read(db => db.all("SELECT version FROM hua_migrations WHERE module = 'flows' ORDER BY version")))
    .toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }, { version: 6 }, { version: 7 }])
  expect(database.read(db => db.get('SELECT run_id FROM flow_node_states'))).toEqual({ run_id: runId })
})

it('adds lookup indexes after restart without losing a running member or its task binding', () => {
  const { database, path } = databaseFixture()
  database.registerMigrations('flows', flows.FLOW_MIGRATIONS.slice(0, 1))
  const { runId, canvasId, nodeId, taskId, origin } = insertRun(database)
  database.close()

  const reopened = HuaDatabase.open({ ...Config({}), path, backupDirectory: join(dirname(path), 'backups') })
  onTestFinished(() => { reopened.close() })
  reopened.registerMigrations('flows', flows.FLOW_MIGRATIONS)
  reopened.read(db => {
    expect(db.get('SELECT * FROM flow_runs WHERE id = ?', [runId])).toEqual({
      id: runId, canvas_id: canvasId, target_kind: 'node', target_id: nodeId, status: 'running',
      origin_json: origin, created_at: 10, updated_at: 11, settled_at: null, plan_json: null, cancel_requested: 0,
    })
    expect(db.get('SELECT * FROM flow_node_states WHERE gen_task_id = ?', [taskId])).toEqual({
      run_id: runId, node_id: nodeId, inputs_json: null, estimate_json: null, planned_input_json: null, status: 'running', gen_task_id: taskId, error_code: null,
      error_detail: null, created_at: 10, updated_at: 11, started_at: 11, settled_at: null,
    })
    expect(db.all("SELECT name FROM sqlite_master WHERE type = 'index' AND name LIKE 'flow_%' ORDER BY name"))
      .toEqual(['flow_node_states_inputs', 'flow_node_states_node', 'flow_node_states_task', 'flow_runs_canvas_created', 'flow_runs_status'].map(name => ({ name })))
  })
})

it('enforces valid targets, states, origins and one member per run, with no orphan members', () => {
  const { database } = databaseFixture()
  database.registerMigrations('flows', flows.FLOW_MIGRATIONS)
  const { runId, nodeId } = insertRun(database)
  const write = (sql: string) => database.transaction(db => db.run(sql))
  expect(() => write("UPDATE flow_runs SET target_kind = 'edge'")).toThrow(/CHECK/)
  expect(() => write("UPDATE flow_runs SET status = 'skipped'")).toThrow(/CHECK/)
  expect(() => write("UPDATE flow_runs SET origin_json = 'broken'")).toThrow(/CHECK/)
  expect(() => write("UPDATE flow_node_states SET status = 'broken'")).toThrow(/CHECK/)
  expect(() => write("UPDATE flow_node_states SET inputs_json = 'broken'")).toThrow(/CHECK/)
  expect(() => write('INSERT INTO flow_node_states SELECT * FROM flow_node_states')).toThrow(/UNIQUE/)
  expect(() => write("UPDATE flow_node_states SET run_id = 'missing'")).toThrow(/FOREIGN KEY/)
  database.transaction(db => db.run('DELETE FROM flow_runs WHERE id = ?', [runId]))
  expect(database.read(db => db.get('SELECT * FROM flow_node_states WHERE node_id = ?', [nodeId]))).toBeUndefined()
})
