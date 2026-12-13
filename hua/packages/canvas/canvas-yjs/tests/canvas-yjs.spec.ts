import { newEdgeId, newNodeId, newSlotItemId } from '@hua/ids'
import { Context } from '@deepseek-ai/cordis'
import * as Y from 'yjs'
import { afterEach, describe, expect, it } from 'vitest'
import { openTestDatabase } from '../../../foundation/db/src/index.ts'
import { apply, CANVAS_MIGRATIONS, CanvasYjsProviderService, type Config } from '../src/index.js'

const config: Config = { snapshotUpdateThreshold: 50, snapshotIdleMs: 30_000 }
const origin = { author: 'person', clientId: 'client-1' } as const

describe('@hua/canvas-yjs', () => {
  const databases: ReturnType<typeof openTestDatabase>[] = []
  const contexts: Context[] = []
  const providers: CanvasYjsProviderService[] = []

  afterEach(async () => {
    for (const context of contexts.splice(0)) await context.fiber.dispose()
    for (const provider of providers.splice(0)) provider.dispose()
    for (const entry of databases.splice(0)) entry.cleanup()
  })

  it('registers the module migration and internal service through the plugin entry', () => {
    const database = openTestDatabase()
    databases.push(database)
    const context = Object.assign(new Context(), { huaDb: database.database })
    contexts.push(context)
    apply(context, config)

    const canvas = context.canvasYjs.create({ title: 'Plugin canvas' })
    expect(canvas.title).toBe('Plugin canvas')
    expect(database.database.read(session => session.get(
      'SELECT name FROM sqlite_master WHERE type = ? AND name = ?',
      ['table', 'canvas_updates'],
    ))?.name).toBe('canvas_updates')
  })

  it('restores an accepted Yjs update after provider restart and snapshot compaction', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: '  Story  ' })
    const node = createTextNodeProjection()
    provider.transact(canvas.id, origin, [{ kind: 'write_node', node }])

    expect(provider.read(canvas.id).nodes[0]?.data).toEqual({ nodeType: 'text', title: 'Notes', text: 'Draft' })
    expect(provider.snapshot(canvas.id).seq).toBe(1)

    provider.dispose()
    const replayed = createProvider(database, providers)
    expect(replayed.read(canvas.id).seq).toBe(1)
    replayed.compact(canvas.id)
    replayed.dispose()

    const restored = createProvider(database, providers)
    expect(restored.read(canvas.id)).toMatchObject({
      id: canvas.id,
      seq: 1,
      nodes: [{
        id: node.id,
        createdBy: 'person',
        data: { nodeType: 'text', title: 'Notes', text: 'Draft' },
        frame: { position: { x: 10, y: 20 } },
      }],
      edges: [],
    })
    expect(database.database.read(session => session.all('SELECT seq FROM canvas_updates WHERE canvas_id = ?', [canvas.id]))).toEqual([])
    expect(database.database.read(session => session.get('SELECT last_seq FROM canvas_snapshots WHERE canvas_id = ?', [canvas.id]))?.last_seq).toBe(1)
    restored.dispose()
  })

  it('rejects an invalid update batch without persisting or publishing it', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Canvas' })
    const invalidEdge = {
      id: newEdgeId(),
      kind: 'media' as const,
      source: newNodeId(),
      target: newNodeId(),
      targetSlot: 'inputImages',
      targetSlotItemId: newSlotItemId(),
    }

    expect(() => provider.transact(canvas.id, origin, [
      { kind: 'write_node', node: createTextNodeProjection() },
      { kind: 'write_edge', edge: invalidEdge },
    ]))
      .toThrow(expect.objectContaining({ code: 'HUA_CANVAS_GRAPH_INVALID' }))
    expect(provider.read(canvas.id).nodes).toEqual([])
    expect(database.database.read(session => session.all('SELECT seq FROM canvas_updates WHERE canvas_id = ?', [canvas.id]))).toEqual([])
    provider.dispose()
  })

  it('rejects changes to a node creation identity without committing the transaction', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Canvas' })
    const original = createTextNodeProjection()
    provider.transact(canvas.id, origin, [{ kind: 'write_node', node: original }])
    const changedIdentity = { ...original, createdBy: 'agent' as const }

    expect(() => provider.transact(canvas.id, origin, [{ kind: 'write_node', node: changedIdentity }]))
      .toThrow(expect.objectContaining({ code: 'HUA_CANVAS_OP_INVALID' }))
    expect(provider.read(canvas.id)).toMatchObject({ seq: 1, nodes: [original] })
    provider.dispose()
  })

  it('returns a Yjs differential update against a replica state vector', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Canvas' })
    provider.transact(canvas.id, origin, [{ kind: 'write_node', node: createTextNodeProjection() }])
    const replica = new Y.Doc()
    const differential = provider.snapshot(canvas.id, Y.encodeStateVector(replica))
    Y.applyUpdate(replica, differential.update)
    expect(differential.seq).toBe(1)
    expect(replica.getMap('nodes').size).toBe(1)
    expect(replica.getMap<Y.Map<unknown>>('nodes').get(provider.read(canvas.id).nodes[0]!.id)?.get('data'))
      .toBeInstanceOf(Y.Map)
    const node = replica.getMap<Y.Map<unknown>>('nodes').get(provider.read(canvas.id).nodes[0]!.id)!
    const data = node.get('data') as Y.Map<unknown>
    expect(data.get('text')).toBeInstanceOf(Y.Text)
    replica.destroy()
    provider.dispose()
  })

  it('reports invalid replica state vectors with a stable sync error', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Canvas' })
    expect(() => provider.snapshot(canvas.id, Uint8Array.from([255])))
      .toThrow(expect.objectContaining({ code: 'HUA_CANVAS_SYNC_INVALID' }))
    provider.dispose()
  })

  it('keeps the room unchanged when SQLite rejects the update transaction', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Canvas' })
    database.database.transaction(session => {
      session.exec('CREATE TRIGGER reject_canvas_updates BEFORE INSERT ON canvas_updates BEGIN SELECT RAISE(ABORT, "disk full"); END')
    })

    expect(() => provider.transact(canvas.id, origin, [{ kind: 'write_node', node: createTextNodeProjection() }]))
      .toThrow(expect.objectContaining({ code: 'HUA_CANVAS_STORAGE_FAILED' }))
    expect(provider.read(canvas.id)).toMatchObject({ seq: 0, nodes: [], edges: [] })
    provider.dispose()
  })

  it('skips a corrupt update during recovery and records its sequence', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Canvas' })
    provider.dispose()
    const invalidUpdate = Uint8Array.from([255])
    database.database.transaction(session => {
      session.run('INSERT INTO canvas_updates (canvas_id, seq, "update", origin_json, created_at) VALUES (?, ?, ?, ?, ?)', [
        canvas.id, 1, invalidUpdate, JSON.stringify(origin), Date.now(),
      ])
    })
    const warnings: unknown[] = []
    const restored = createProvider(database, providers, error => warnings.push(error))

    expect(restored.read(canvas.id)).toMatchObject({ seq: 1, nodes: [], edges: [] })
    expect(warnings).toHaveLength(1)
    restored.dispose()
  })

  it('skips an update with a malformed persisted origin', () => {
    const database = createDatabase(databases)
    const provider = createProvider(database, providers)
    const canvas = provider.create({ title: 'Canvas' })
    provider.dispose()
    database.database.transaction(session => {
      session.run('INSERT INTO canvas_updates (canvas_id, seq, "update", origin_json, created_at) VALUES (?, ?, ?, ?, ?)', [
        canvas.id, 1, Uint8Array.from([0, 0]), '{invalid', Date.now(),
      ])
    })
    const warnings: unknown[] = []
    const restored = createProvider(database, providers, error => warnings.push(error))

    expect(restored.read(canvas.id)).toMatchObject({ seq: 1, nodes: [], edges: [] })
    expect(warnings).toHaveLength(1)
  })
})

function createDatabase(databases: ReturnType<typeof openTestDatabase>[]): ReturnType<typeof openTestDatabase> {
  const database = openTestDatabase()
  databases.push(database)
  database.database.registerMigrations('canvas', CANVAS_MIGRATIONS)
  return database
}

function createProvider(
  database: ReturnType<typeof openTestDatabase>,
  providers: CanvasYjsProviderService[],
  warn?: (error: unknown) => void,
): CanvasYjsProviderService {
  const provider = new CanvasYjsProviderService(database.database, config, warn)
  providers.push(provider)
  return provider
}

function createTextNodeProjection(id = newNodeId()) {
  return {
    id,
    createdBy: 'person' as const,
    data: { nodeType: 'text' as const, title: 'Notes', text: 'Draft' },
    frame: { position: { x: 10, y: 20 } },
  }
}
