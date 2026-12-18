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
const localOnly = expect.objectContaining({ code: 'HUA_DB_TABLE_NOT_SYNCABLE' })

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
  expect(() => write('script_runs', { id: runId, deleted: true })).toThrow(localOnly)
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
  reopened.read(db => {
    expect(db.all("SELECT version FROM hua_migrations WHERE module = 'playbooks'")).toEqual([{ version: 1 }])
    const common = { deleted_at: null, origin_device_id: reopened.deviceId }
    expect(db.get('SELECT * FROM script_methods')).toMatchObject({ ...method, ...common, rev: 1 })
    expect(db.get('SELECT * FROM scripts')).toMatchObject({ ...script, ...common, revision: 2, rev: 2 })
    expect(db.get('SELECT * FROM script_checkpoints')).toMatchObject({ ...checkpoint, ...common, rev: 1 })
    expect(db.get('SELECT * FROM script_runs')).toMatchObject({ id: runId, state: 'adopted', checkpoint_id: checkpoint.id })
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
  expect(() => database.transaction(db => {
    db.writeSyncable('script_checkpoints', checkpoint)
    db.writeSyncable('scripts', { id: script.id, revision: 2 })
    db.run("UPDATE script_runs SET state = 'adopted', checkpoint_id = ? WHERE id = ?", [checkpoint.id, runId])
    db.writeSyncable('script_checkpoints', { ...checkpoint, id: uuidv7() })
  })).toThrow(/UNIQUE/)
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
    expect(database.read(db => db.get(`SELECT deleted_at, rev FROM ${table}`)))
      .toEqual({ deleted_at: expect.any(Number), rev: 2 })
  }
  expect(database.read(db => db.get('SELECT revision FROM scripts'))).toEqual({ revision: 1 })
  expect(outbox(database).slice(3)).toEqual(entities.map(([table, id]) => ({
    entity_type: table.slice(0, -1), entity_id: id, rev: 2, op: 'delete',
  })))
  expect(() => write('script_checkpoints', { ...checkpoint, id: uuidv7() })).toThrow(/UNIQUE/)
  await plugin.dispose()
  database.registerMigrations('playbooks', playbooks.PLAYBOOK_MIGRATIONS)()
  for (const [table, id] of entities) expect(() => write(table, { id })).toThrow(localOnly)
})
