import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { Config, HuaDatabase, openTestDatabase, type HuaDb, type SyncableRow } from '@hua/db'
import { uuidv7 } from '@hua/ids'
import * as playbooks from '@hua/playbooks'
import { expect, it, onTestFinished } from 'vitest'

const delivery = { stageId: 'draft', stepId: 'write' }
const definition = {
  formatVersion: 1, name: '全剧写作', language: 'zh-Hans', delivery,
  stages: [{
    id: delivery.stageId, title: '初稿',
    steps: [{ id: delivery.stepId, title: '剧本', instruction: '写全剧', scope: 'series', context: [{ kind: 'source' }] }],
  }],
}
const localOnly = /not registered for backup writes/

async function fixture() {
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  const plugin = ctx.plugin(playbooks)
  await plugin

  const scope = { scope_kind: 'project', scope_id: uuidv7() }
  const method = {
    ...scope, id: uuidv7(), name: definition.name, definition_json: JSON.stringify(definition), fingerprint: 'a'.repeat(64),
  }
  const script = {
    ...scope, id: uuidv7(), title: '相遇', method_id: method.id, source_document_id: uuidv7(), source_version: 1,
    episodes_json: JSON.stringify([{ episode: 1, title: '车站' }]), revision: 1,
  }
  const checkpoint = {
    id: uuidv7(), script_id: script.id, stage_id: delivery.stageId, step_id: delivery.stepId, episode_no: 0,
    seq: 1, parent_id: null, document_id: uuidv7(), version: 1, author: 'person',
    inputs_json: JSON.stringify([{ documentId: script.source_document_id, version: 1, position: null }]),
  }
  database.transaction(db => {
    db.writeSyncable('script_methods', method)
    db.writeSyncable('scripts', script)
  })
  function write(table: string, row: SyncableRow) {
    database.transaction(db => { db.writeSyncable(table, row) })
  }
  function run(state: playbooks.RunState, scriptId = script.id, request = uuidv7(), chain: string | null = null) {
    const id = uuidv7()
    database.transaction(db => db.run(`
      INSERT INTO script_runs (id, created_at, updated_at, script_id, request_id, request_hash,
        position_json, inputs_json, target_json, state, chain_run_id)
      VALUES (?, 1, 1, ?, ?, ?, ?, ?, ?, ?, ?)
    `, [
      id, scriptId, request, 'b'.repeat(64), JSON.stringify({ ...delivery, episode: null }),
      checkpoint.inputs_json, JSON.stringify({ kind: 'create', title: '初稿' }), state, chain,
    ]))
    return id
  }
  return { database, path, plugin, method, script, checkpoint, write, run }
}

function outbox(database: HuaDb) {
  return database.read(db => db.all('SELECT entity_type, entity_id, rev, op FROM cloud_outbox ORDER BY rowid'))
}

it('reopens the migrated database with the accepted version, local receipt and only three backed-up entities', async () => {
  const { database, path, plugin, method, script, checkpoint, run, write } = await fixture()
  const runId = run('applying')
  expect(() => { write('script_runs', { id: runId, deleted: true }) }).toThrow(localOnly)
  expect(() => { write('script_auto_writes', { id: uuidv7(), deleted: true }) }).toThrow(localOnly)
  database.transaction(db => {
    db.writeSyncable('script_checkpoints', checkpoint)
    db.writeSyncable('scripts', { id: script.id, revision: 2 })
    db.run("UPDATE script_runs SET state = 'adopted', checkpoint_id = ? WHERE id = ?", [checkpoint.id, runId])
  })
  await plugin.dispose()
  database.close()
  const reopened = HuaDatabase.open({ ...Config({}), path, backupDirectory: join(dirname(path), 'backups') })
  onTestFinished(() => { reopened.close() })
  reopened.registerMigrations('playbooks', playbooks.PLAYBOOK_MIGRATIONS)
  reopened.transaction(db => {
    for (const migration of playbooks.PLAYBOOK_MIGRATIONS.slice(3)) migration.up(db)
  })
  reopened.read(db => {
    expect(db.all("SELECT version FROM hua_migrations WHERE module = 'playbooks'")).toEqual([{ version: 1 }, { version: 2 }, { version: 3 }, { version: 4 }, { version: 5 }, { version: 6 }, { version: 7 }, { version: 8 }, { version: 9 }, { version: 10 }, { version: 11 }, { version: 12 }, { version: 13 }, { version: 14 }, { version: 15 }, { version: 16 }])
    const common = { deleted_at: null, origin_device_id: reopened.deviceId }
    expect(db.get('SELECT * FROM script_methods')).toMatchObject({ ...method, ...common, rev: 1 })
    expect(db.get('SELECT * FROM scripts')).toMatchObject({ ...script, ...common, revision: 2, rev: 2, supplements_json: '[]', creative_notes: '' })
    expect(db.get('SELECT * FROM script_checkpoints')).toMatchObject({ ...checkpoint, ...common, rev: 1 })
    expect(db.get('SELECT * FROM script_runs')).toMatchObject({ id: runId, state: 'adopted', checkpoint_id: checkpoint.id, dispatch_started: 1, auto_origin_json: null, author_request_hash: null })
  })
  expect(outbox(reopened)).toEqual([
    { entity_type: 'script_method', entity_id: method.id, rev: 1, op: 'upsert' },
    { entity_type: 'script', entity_id: script.id, rev: 1, op: 'upsert' },
    { entity_type: 'script_checkpoint', entity_id: checkpoint.id, rev: 1, op: 'upsert' },
    { entity_type: 'script', entity_id: script.id, rev: 2, op: 'upsert' },
  ])
})

it('rolls back the receipt, new checkpoint, script revision and outbox on a duplicate sequence', async () => {
  const { database, script, checkpoint, run } = await fixture()
  const runId = run('applying')
  const before = outbox(database)
  expect(() => { database.transaction(db => {
    db.writeSyncable('script_checkpoints', checkpoint)
    db.writeSyncable('scripts', { id: script.id, revision: 2 })
    db.run("UPDATE script_runs SET state = 'adopted', checkpoint_id = ? WHERE id = ?", [checkpoint.id, runId])
    db.writeSyncable('script_checkpoints', { ...checkpoint, id: uuidv7() })
  }) }).toThrow(/UNIQUE/)
  database.read(db => {
    expect(db.all('SELECT id FROM script_checkpoints')).toEqual([])
    expect(db.get('SELECT revision, rev FROM scripts')).toEqual({ revision: 1, rev: 1 })
    expect(db.get('SELECT state, checkpoint_id FROM script_runs')).toEqual({ state: 'applying', checkpoint_id: null })
  })
  expect(outbox(database)).toEqual(before)
})

it('retains tombstones without advancing the script revision and unregisters the tables on unload', async () => {
  const { database, method, script, checkpoint, write, plugin } = await fixture()
  write('script_checkpoints', checkpoint)
  const entities = [
    ['script_checkpoints', checkpoint.id], ['scripts', script.id], ['script_methods', method.id],
  ] as const
  for (const [table, id] of entities) {
    write(table, { id, deleted: true })
    const tombstone = database.read(db => db.get(`SELECT deleted_at, rev FROM ${table}`))
    expect(tombstone?.deleted_at).toBeTypeOf('number')
    expect(tombstone?.rev).toBe(2)
  }
  expect(database.read(db => db.get('SELECT revision FROM scripts'))).toEqual({ revision: 1 })
  expect(outbox(database).slice(3)).toEqual(entities.map(([table, id]) => ({
    entity_type: table.slice(0, -1), entity_id: id, rev: 2, op: 'delete',
  })))
  expect(() => { write('script_checkpoints', { ...checkpoint, id: uuidv7() }) }).toThrow(/UNIQUE/)
  await plugin.dispose()
  database.registerMigrations('playbooks', playbooks.PLAYBOOK_MIGRATIONS)()
  for (const [table, id] of entities) expect(() => { write(table, { id }) }).toThrow(localOnly)
})

it('reserves one slot per script through uncertainty and releases it in every terminal state', async () => {
  const { database, script, run, write } = await fixture()
  const other = uuidv7()
  write('scripts', { ...script, id: other })
  run('queued', other)
  const before = outbox(database)
  const id = run('queued')
  const transition = (state: playbooks.RunState) => {
    database.transaction(db => db.run('UPDATE script_runs SET state = ? WHERE id = ?', [state, id]))
  }
  expect(() => { run('queued') }).toThrow(/UNIQUE/)
  for (const state of ['running', 'awaiting_checkpoint', 'applying', 'unknown'] as const) {
    transition(state)
    expect(() => { run('queued') }).toThrow(/UNIQUE/)
  }
  transition('cancelled')
  for (const state of ['adopted', 'rejected', 'failed', 'interrupted'] as const) run(state)
  run('queued')
  expect(() => { transition('running') }).toThrow(/UNIQUE/)
  expect(outbox(database)).toEqual(before)
})

it('每部作品只能由一条带批次清单的运行决定待办', async () => {
  const { database, script, run, write } = await fixture()
  const other = uuidv7()
  write('scripts', { ...script, id: other })
  function select(id: string) {
    database.transaction(db => {
      db.run('UPDATE script_runs SET candidate_json=?, sync_current=1 WHERE id=?', [
        JSON.stringify({ syncDrafts: [uuidv7()], runId: null, previousRequests: [], authorEdits: [] }), id,
      ])
    })
  }
  const first = run('rejected')
  expect(() => database.transaction(db => db.run('UPDATE script_runs SET sync_current=1 WHERE id=?', [first]))).toThrow(/CHECK/)
  select(first)
  select(run('rejected', other))
  const next = run('awaiting_checkpoint')
  expect(() => { select(next) }).toThrow(/UNIQUE/)
})

it('scopes request IDs to the script and reserves non-null chain IDs even after completion', async () => {
  const { script, run, write } = await fixture()
  const other = uuidv7()
  write('scripts', { ...script, id: other })
  const request = uuidv7()
  const chain = uuidv7()
  run('failed', script.id, request, chain)
  run('failed', other, request)
  expect(() => { run('failed', script.id, request) }).toThrow(/UNIQUE/)
  expect(() => { run('failed', other, uuidv7(), chain) }).toThrow(/UNIQUE/)
  expect(() => { run('queued', uuidv7()) }).toThrow(/FOREIGN KEY/)
})

it('restricts methods to their scope, checkpoint parents to their position and receipts to their script', async () => {
  const { database, script, checkpoint, write, run } = await fixture()
  for (const patch of [{ scope_kind: 'canvas' }, { scope_id: uuidv7() }, { method_id: uuidv7() }]) {
    expect(() => { write('scripts', { ...script, id: uuidv7(), ...patch }) }).toThrow(/FOREIGN KEY/)
  }
  const other = uuidv7()
  write('scripts', { ...script, id: other })
  write('script_checkpoints', checkpoint)
  const child = { ...checkpoint, id: uuidv7(), seq: 2, parent_id: checkpoint.id, version: 2 }
  for (const patch of [{ script_id: other }, { stage_id: 'next' }, { step_id: 'next' }, { episode_no: 1 }]) {
    expect(() => { write('script_checkpoints', { ...child, ...patch }) }).toThrow(/FOREIGN KEY/)
  }
  write('script_checkpoints', child)
  const id = run('applying', other)
  expect(() => { database.transaction(db => db.run('UPDATE script_runs SET checkpoint_id = ? WHERE id = ?', [child.id, id])) }).toThrow(/FOREIGN KEY/)
})

it('rejects invalid IDs, versions, position numbers, run states and malformed stored JSON', async () => {
  const { database, script, method, checkpoint, write, run } = await fixture()
  for (const patch of [{ id: 'bad' }, { definition_json: '{}' }, { definition_json: JSON.stringify({ ...definition, formatVersion: 0 }) }]) {
    expect(() => { write('script_methods', { ...method, ...patch }) }).toThrow(/CHECK/)
  }
  for (const patch of [{ source_version: 0 }, { revision: 0 }, { episodes_json: '{}' }]) {
    expect(() => { write('scripts', { ...script, ...patch }) }).toThrow(/CHECK/)
  }
  for (const patch of [{ episode_no: -1 }, { seq: 0 }, { version: 0 }, { inputs_json: '{}' }, { inputs_json: '[' }]) {
    expect(() => { write('script_checkpoints', { ...checkpoint, ...patch }) }).toThrow(/CHECK/)
  }
  run('queued')
  for (const assignment of ["state = 'other'", "position_json = '{}'", "target_json = '[]'", "inputs_json = 'null'"]) {
    expect(() => { database.transaction(db => db.run(`UPDATE script_runs SET ${assignment}`)) }).toThrow(/CHECK/)
  }
})
