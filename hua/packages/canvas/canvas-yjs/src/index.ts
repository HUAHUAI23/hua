/**
 * Host Y.Doc rooms and SQLite persistence for @hua/canvas.
 *
 * @module @hua/canvas-yjs
 */

import type { Context } from '@deepseek-ai/cordis'
import { Service } from '@deepseek-ai/cordis'
import Schema from '@deepseek-ai/schemastery'
import type { CanvasMeta, CanvasOrigin, CanvasSnapshot } from '@hua/canvas'
import { CanvasError } from '@hua/canvas'
import { CanvasEdgeSchema, CanvasIdSchema, CanvasNodeSchema, ProjectIdSchema } from '@hua/contracts'
import type { CanvasEdge, CanvasNode } from '@hua/contracts'
import type { CanvasId, NodeId, ProjectId } from '@hua/ids'
import { newCanvasId } from '@hua/ids'
import type { HuaDb, ModuleMigration, SqliteRow } from '@hua/db'
import * as Y from 'yjs'

/** Provider settings for update-log compaction. */
export interface Config {
  /** Number of un-compacted updates that triggers a snapshot. */
  readonly snapshotUpdateThreshold: number
  /** Time without room activity before a snapshot is written. */
  readonly snapshotIdleMs: number
}

/** Schemastery configuration for the Host canvas provider. */
export const Config = Schema.object({
  snapshotUpdateThreshold: Schema.natural().min(1).default(500),
  snapshotIdleMs: Schema.natural().min(1_000).default(30_000),
})

/** Plugin name used by the Host profile. */
export const name = 'hua-canvas-yjs'

/** Forward-only schema owned by the canvas module. */
export const CANVAS_MIGRATIONS: readonly ModuleMigration[] = [{
  version: 1,
  up(session) {
    session.exec(
      'CREATE TABLE canvases (id TEXT PRIMARY KEY NOT NULL, title TEXT NOT NULL, project_id TEXT, session_id TEXT, created_at INTEGER NOT NULL, updated_at INTEGER NOT NULL, deleted_at INTEGER);' +
      'CREATE TABLE canvas_updates (canvas_id TEXT NOT NULL REFERENCES canvases(id), seq INTEGER NOT NULL, "update" BLOB NOT NULL, origin_json TEXT NOT NULL, created_at INTEGER NOT NULL, PRIMARY KEY (canvas_id, seq));' +
      'CREATE TABLE canvas_snapshots (canvas_id TEXT PRIMARY KEY NOT NULL REFERENCES canvases(id), state BLOB NOT NULL, state_vector BLOB NOT NULL, last_seq INTEGER NOT NULL, created_at INTEGER NOT NULL);' +
      'CREATE INDEX canvases_project_updated ON canvases(project_id, updated_at DESC);',
    )
  },
}]

/** Internal methods shared by the Canvas service and sync implementation. */
export interface CanvasYjsProvider {
  /** Creates canvas metadata and an empty Host-owned room. */
  create(input: { readonly title: string; readonly projectId?: ProjectId }): CanvasMeta
  /** Lists non-deleted canvas metadata. */
  list(filter?: { readonly projectId?: ProjectId }): readonly CanvasMeta[]
  /** Reads and validates the current canvas projection. */
  read(id: CanvasId): CanvasSnapshot
  /** Returns a full state or differential update and its durable sequence. */
  snapshot(id: CanvasId, stateVector?: Uint8Array): { readonly seq: number; readonly update: Uint8Array }
  /** Persists a validated Host transaction before publishing it to the room. */
  transact(id: CanvasId, origin: CanvasOrigin, writes: readonly CanvasWrite[]): number
  /** Writes a compacted snapshot and removes update rows covered by it. */
  compact(id: CanvasId): void
}

/** Validated internal writes that pass through the provider's single-node writer. */
export type CanvasWrite =
  | { readonly kind: 'write_node'; readonly node: CanvasNode }
  | { readonly kind: 'remove_node'; readonly nodeId: NodeId }
  | { readonly kind: 'write_edge'; readonly edge: CanvasEdge }
  | { readonly kind: 'remove_edge'; readonly edgeId: CanvasEdge['id'] }

interface CanvasRoom {
  readonly doc: Y.Doc
  seq: number
  lastActivityAt: number
}

/** Registers canvas tables and the internal Host provider service. */
export function apply(ctx: Context, config: Config): void {
  const disposeMigrations = ctx.huaDb.registerMigrations('canvas', CANVAS_MIGRATIONS)

  const provider = new CanvasYjsProviderService(ctx.huaDb, config, error => {
    ctx.logger('canvas-yjs').warn('Canvas update was skipped during recovery', { error })
  })
  new CanvasYjsService(ctx, provider)
  ctx.effect(() => {
    const timer = setInterval(() => provider.compactIdle(), config.snapshotIdleMs)
    timer.unref()
    return () => {
      clearInterval(timer)
      provider.dispose()
      disposeMigrations()
    }
  }, 'canvas-yjs.lifecycle')
}

declare module '@deepseek-ai/cordis' {
  interface Context {
    /** Internal Host provider for canvas rooms and persisted Yjs updates. */
    canvasYjs: CanvasYjsProvider
  }
}

/** Cordis provider exposing internal canvas persistence methods. */
export class CanvasYjsService extends Service implements CanvasYjsProvider {
  private readonly provider: CanvasYjsProviderService

  constructor(ctx: Context, provider: CanvasYjsProviderService) {
    super(ctx, 'canvasYjs')
    this.provider = provider
  }

  /** Creates canvas metadata and an empty Host-owned room. */
  create(input: { readonly title: string; readonly projectId?: ProjectId }): CanvasMeta {
    return this.provider.create(input)
  }

  /** Lists non-deleted canvas metadata. */
  list(filter?: { readonly projectId?: ProjectId }): readonly CanvasMeta[] {
    return this.provider.list(filter)
  }

  /** Reads and validates the current canvas projection. */
  read(id: CanvasId): CanvasSnapshot {
    return this.provider.read(id)
  }

  /** Returns a full state or differential update and its durable sequence. */
  snapshot(id: CanvasId, stateVector?: Uint8Array): { readonly seq: number; readonly update: Uint8Array } {
    return this.provider.snapshot(id, stateVector)
  }

  /** Persists a validated Host transaction before publishing it to the room. */
  transact(id: CanvasId, origin: CanvasOrigin, writes: readonly CanvasWrite[]): number {
    return this.provider.transact(id, origin, writes)
  }

  /** Writes a compacted snapshot and removes update rows covered by it. */
  compact(id: CanvasId): void {
    this.provider.compact(id)
  }
}

/** SQLite-backed room collection, also usable with a temporary database in tests. */
export class CanvasYjsProviderService implements CanvasYjsProvider {
  readonly #database: HuaDb
  readonly #config: Config
  readonly #rooms = new Map<CanvasId, CanvasRoom>()
  readonly #warn: (error: unknown) => void

  constructor(database: HuaDb, config: Config, warn: (error: unknown) => void = () => {}) {
    this.#database = database
    this.#config = config
    this.#warn = warn
  }

  /** Creates canvas metadata and an empty Host-owned room. */
  create(input: { readonly title: string; readonly projectId?: ProjectId }): CanvasMeta {
    const title = input.title.trim()
    if (title.length === 0 || title.length > 200) {
      throw new CanvasError('Canvas title must contain 1 to 200 characters', 'HUA_CANVAS_OP_INVALID')
    }
    const projectId = input.projectId
    const id = newCanvasId()
    const timestamp = Date.now()
    try {
      this.#database.transaction(session => {
        session.run(
          'INSERT INTO canvases (id, title, project_id, session_id, created_at, updated_at) VALUES (?, ?, ?, NULL, ?, ?)',
          [id, title, projectId ?? null, timestamp, timestamp],
        )
      })
    } catch (error) {
      throw storageError('Canvas metadata could not be created', error)
    }
    this.#rooms.set(id, { doc: createDocument(), seq: 0, lastActivityAt: timestamp })
    return { id, title, ...(projectId === undefined ? {} : { projectId }), createdAt: timestamp, updatedAt: timestamp }
  }

  /** Lists non-deleted canvas metadata, optionally filtered by project. */
  list(filter: { readonly projectId?: ProjectId } = {}): readonly CanvasMeta[] {
    let rows: SqliteRow[]
    try {
      rows = this.#database.read(session => filter.projectId === undefined
        ? session.all('SELECT id, title, project_id, session_id, created_at, updated_at FROM canvases WHERE deleted_at IS NULL ORDER BY updated_at DESC')
        : session.all('SELECT id, title, project_id, session_id, created_at, updated_at FROM canvases WHERE deleted_at IS NULL AND project_id = ? ORDER BY updated_at DESC', [filter.projectId]))
    } catch (error) {
      throw storageError('Canvas metadata could not be listed', error)
    }
    return rows.map(readCanvasRow)
  }

  /** Reads the current validated room projection. */
  read(id: CanvasId): CanvasSnapshot {
    return readSnapshot(id, this.getRoom(id))
  }

  /** Returns a Yjs full-state or differential update and its durable sequence. */
  snapshot(id: CanvasId, stateVector?: Uint8Array): { readonly seq: number; readonly update: Uint8Array } {
    const room = this.getRoom(id)
    try {
      return { seq: room.seq, update: Y.encodeStateAsUpdate(room.doc, stateVector) }
    } catch (error) {
      throw new CanvasError('Canvas state vector is invalid', 'HUA_CANVAS_SYNC_INVALID', { cause: error })
    }
  }

  /** Validates and atomically persists a Host transaction before publishing it to the room. */
  transact(id: CanvasId, origin: CanvasOrigin, writes: readonly CanvasWrite[]): number {
    validateOrigin(origin)
    const room = this.getRoom(id)
    const nextDoc = cloneDocument(room.doc)
    const beforeVector = Y.encodeStateVector(nextDoc)
    try {
      nextDoc.transact(() => applyWrites(nextDoc, writes), origin)
      readSnapshot(id, { doc: nextDoc, seq: room.seq, lastActivityAt: room.lastActivityAt })
    } catch (error) {
      nextDoc.destroy()
      if (error instanceof CanvasError) throw error
      throw new CanvasError('Canvas update is invalid', 'HUA_CANVAS_OP_INVALID', { cause: error })
    }

    const update = Y.encodeStateAsUpdate(nextDoc, beforeVector)
    if (update.byteLength === 2) {
      nextDoc.destroy()
      return room.seq
    }
    const seq = room.seq + 1
    const timestamp = Date.now()
    try {
      this.#database.transaction(session => {
        session.run('INSERT INTO canvas_updates (canvas_id, seq, "update", origin_json, created_at) VALUES (?, ?, ?, ?, ?)', [
          id, seq, update, JSON.stringify(origin), timestamp,
        ])
        session.run('UPDATE canvases SET updated_at = ? WHERE id = ?', [timestamp, id])
      })
    } catch (error) {
      nextDoc.destroy()
      throw new CanvasError('Canvas update could not be persisted', 'HUA_CANVAS_STORAGE_FAILED', { cause: error })
    }

    room.doc.destroy()
    this.#rooms.set(id, { doc: nextDoc, seq, lastActivityAt: timestamp })
    let updateCount: number
    try {
      updateCount = this.updateCount(id)
    } catch (error) {
      this.#warn(error)
      return seq
    }
    if (updateCount < this.#config.snapshotUpdateThreshold) return seq
    try {
      this.compact(id)
    } catch (error) {
      this.#warn(error)
    }
    return seq
  }

  /** Replaces the latest snapshot and removes only updates it covers. */
  compact(id: CanvasId): void {
    const room = this.getRoom(id)
    const state = Y.encodeStateAsUpdate(room.doc)
    const stateVector = Y.encodeStateVector(room.doc)
    const timestamp = Date.now()
    try {
      this.#database.transaction(session => {
        session.run(
          'INSERT INTO canvas_snapshots (canvas_id, state, state_vector, last_seq, created_at) VALUES (?, ?, ?, ?, ?) ' +
          'ON CONFLICT(canvas_id) DO UPDATE SET state = excluded.state, state_vector = excluded.state_vector, last_seq = excluded.last_seq, created_at = excluded.created_at',
          [id, state, stateVector, room.seq, timestamp],
        )
        session.run('DELETE FROM canvas_updates WHERE canvas_id = ? AND seq <= ?', [id, room.seq])
      })
    } catch (error) {
      throw new CanvasError('Canvas snapshot could not be persisted', 'HUA_CANVAS_STORAGE_FAILED', { cause: error })
    }
  }

  /** Compacts active rooms after they have been idle for the configured interval. */
  compactIdle(now = Date.now()): void {
    for (const [id, room] of this.#rooms) {
      if (room.seq === 0 || now - room.lastActivityAt < this.#config.snapshotIdleMs) continue
      try {
        this.compact(id)
      } catch (error) {
        this.#warn(error)
      }
    }
  }

  /** Destroys cached Y.Doc rooms when the provider stops. */
  dispose(): void {
    for (const room of this.#rooms.values()) room.doc.destroy()
    this.#rooms.clear()
  }

  private updateCount(id: CanvasId): number {
    const row = this.#database.read(session => session.get('SELECT COUNT(*) AS count FROM canvas_updates WHERE canvas_id = ?', [id]))
    if (typeof row?.count !== 'number') throw new CanvasError('Canvas update count is invalid', 'HUA_CANVAS_STORAGE_FAILED')
    return row.count
  }

  private getRoom(id: CanvasId): CanvasRoom {
    const cached = this.#rooms.get(id)
    if (cached) return cached
    let exists: SqliteRow | undefined
    try {
      exists = this.#database.read(session => session.get('SELECT id FROM canvases WHERE id = ? AND deleted_at IS NULL', [id]))
    } catch (error) {
      throw storageError('Canvas metadata could not be read', error)
    }
    if (exists === undefined) throw new CanvasError('Canvas was not found', 'HUA_CANVAS_NOT_FOUND')

    let doc = createDocument()
    let seq = 0
    try {
      this.#database.read(session => {
        const snapshot = session.get('SELECT state, last_seq FROM canvas_snapshots WHERE canvas_id = ?', [id])
        if (snapshot !== undefined) {
          Y.applyUpdate(doc, readBlob(snapshot.state, 'snapshot state'))
          validateDocument(doc)
          seq = readInteger(snapshot.last_seq, 'snapshot sequence')
        }
        const rows = session.all('SELECT seq, "update" AS "update", origin_json FROM canvas_updates WHERE canvas_id = ? AND seq > ? ORDER BY seq', [id, seq])
        for (const row of rows) {
          const updateSeq = readInteger(row.seq, 'update sequence')
          if (updateSeq !== seq + 1) {
            throw new CanvasError('Canvas update log has a sequence gap', 'HUA_CANVAS_STORAGE_FAILED')
          }
          try {
            parseStoredOrigin(row.origin_json)
          } catch (error) {
            this.#warn(error)
            seq = updateSeq
            continue
          }
          const candidate = cloneDocument(doc)
          try {
            Y.applyUpdate(candidate, readBlob(row.update, 'update'))
            validateDocument(candidate)
            doc.destroy()
            doc = candidate
            seq = updateSeq
          } catch (error) {
            candidate.destroy()
            this.#warn(error)
            seq = updateSeq
          }
        }
      })
    } catch (error) {
      doc.destroy()
      if (error instanceof CanvasError) throw error
      throw new CanvasError('Canvas state could not be restored from SQLite', 'HUA_CANVAS_STORAGE_FAILED', { cause: error })
    }
    const room = { doc, seq, lastActivityAt: Date.now() }
    this.#rooms.set(id, room)
    return room
  }
}

function createDocument(): Y.Doc {
  const doc = new Y.Doc()
  doc.getMap('nodes')
  doc.getMap('nodeFrames')
  doc.getMap('edges')
  doc.getMap('meta')
  return doc
}

function cloneDocument(doc: Y.Doc): Y.Doc {
  const clone = createDocument()
  Y.applyUpdate(clone, Y.encodeStateAsUpdate(doc))
  return clone
}

function applyWrites(doc: Y.Doc, writes: readonly CanvasWrite[]): void {
  for (const write of writes) {
    switch (write.kind) {
      case 'write_node':
        writeNode(doc, write.node)
        break
      case 'remove_node':
        writeNode(doc, write.nodeId)
        break
      case 'write_edge':
        writeEdge(doc, write.edge)
        break
      case 'remove_edge':
        writeEdge(doc, write.edgeId)
        break
    }
  }
}

function writeNode(doc: Y.Doc, nodeOrId: CanvasNode | NodeId): void {
  const nodes = doc.getMap<Y.Map<unknown>>('nodes')
  const frames = doc.getMap<Y.Map<unknown>>('nodeFrames')
  if (typeof nodeOrId === 'string') {
    nodes.delete(nodeOrId)
    frames.delete(nodeOrId)
    return
  }
  const parsed = CanvasNodeSchema.parse(nodeOrId)
  const node = parsed
  const stored = nodes.get(node.id) ?? new Y.Map<unknown>()
  if (stored.get('id') !== undefined &&
      (stored.get('createdBy') !== node.createdBy || getStoredNodeType(stored) !== node.data.nodeType)) {
    throw new CanvasError('Canvas node identity fields cannot be changed', 'HUA_CANVAS_OP_INVALID')
  }
  const storedData = stored.get('data') instanceof Y.Map ? stored.get('data') as Y.Map<unknown> : new Y.Map<unknown>()
  stored.set('id', node.id)
  stored.set('createdBy', node.createdBy)
  writeNodeData(storedData, node.data)
  stored.set('data', storedData)
  nodes.set(node.id, stored)

  const frame = frames.get(node.id) ?? new Y.Map<unknown>()
  frame.set('position', node.frame.position)
  if (node.frame.size === undefined) frame.delete('size')
  else frame.set('size', node.frame.size)
  frames.set(node.id, frame)
}

function writeNodeData(stored: Y.Map<unknown>, data: CanvasNode['data']): void {
  for (const field of Array.from(stored.keys())) {
    if (!(field in data)) stored.delete(field)
  }
  for (const [field, value] of Object.entries(data)) {
    if (field === 'prompt' || field === 'text') {
      const text = stored.get(field) instanceof Y.Text ? stored.get(field) as Y.Text : new Y.Text()
      if (text.toString() !== value) {
        if (text.length > 0) text.delete(0, text.length)
        if (value.length > 0) text.insert(0, value)
      }
      stored.set(field, text)
    } else {
      stored.set(field, value)
    }
  }
}

function writeEdge(doc: Y.Doc, edgeOrId: CanvasEdge | CanvasEdge['id']): void {
  if (typeof edgeOrId === 'string') {
    doc.getMap('edges').delete(edgeOrId)
    return
  }
  const edge = CanvasEdgeSchema.parse(edgeOrId)
  const stored = new Y.Map<unknown>()
  for (const [field, value] of Object.entries(edge)) stored.set(field, value)
  doc.getMap('edges').set(edge.id, stored)
}

function getStoredNodeType(node: Y.Map<unknown>): unknown {
  const data = node.get('data')
  return data instanceof Y.Map ? data.get('nodeType') : undefined
}

function readSnapshot(id: CanvasId, room: CanvasRoom): CanvasSnapshot {
  const { nodes, edges } = readDocument(room.doc)
  return { id, seq: room.seq, nodes, edges }
}

function readDocument(doc: Y.Doc): { readonly nodes: readonly CanvasNode[]; readonly edges: readonly CanvasEdge[] } {
  const nodesMap = doc.getMap<Y.Map<unknown>>('nodes')
  const framesMap = doc.getMap<Y.Map<unknown>>('nodeFrames')
  const edgesMap = doc.getMap<Y.Map<unknown>>('edges')
  if (framesMap.size !== nodesMap.size) throw graphError('Canvas node frames do not match the node set')
  for (const key of framesMap.keys()) {
    if (!nodesMap.has(key)) throw graphError('Canvas contains a frame without a node')
  }
  const nodes = Array.from(nodesMap.entries(), ([key, node]) => readNode(key, node, framesMap.get(key)))
  const edges = Array.from(edgesMap.entries(), ([key, edge]) => readEdge(key, edge))
  validateGraph(nodes, edges)
  return { nodes, edges }
}

function validateDocument(doc: Y.Doc): void {
  readDocument(doc)
}

function readNode(key: string, value: unknown, frameValue: unknown): CanvasNode {
  if (!(value instanceof Y.Map) || !(frameValue instanceof Y.Map)) {
    throw graphError('Canvas nodes and frames must use nested Y.Maps')
  }
  const data = value.get('data')
  if (!(data instanceof Y.Map)) throw graphError('Canvas node data must use a nested Y.Map')
  const nodeType = data.get('nodeType')
  const textField = nodeType === 'image_generation' ? 'prompt' : nodeType === 'text' ? 'text' : undefined
  if (textField !== undefined && !(data.get(textField) instanceof Y.Text)) {
    throw graphError('Canvas prompt and text fields must use Y.Text')
  }
  const parsed = CanvasNodeSchema.safeParse({
    id: value.get('id'),
    createdBy: value.get('createdBy'),
    data: Object.fromEntries(Array.from(data.entries(), ([field, entry]) => [field, readText(entry)])),
    frame: {
      position: frameValue.get('position'),
      ...(frameValue.get('size') === undefined ? {} : { size: frameValue.get('size') }),
    },
  })
  if (!parsed.success) throw new CanvasError('Stored canvas node is invalid', 'HUA_CANVAS_GRAPH_INVALID', { cause: parsed.error })
  if (parsed.data.id !== key) throw graphError('Canvas node key and id differ')
  return parsed.data
}

function readEdge(key: string, value: unknown): CanvasEdge {
  if (!(value instanceof Y.Map)) throw graphError('Canvas edges must use nested Y.Maps')
  const parsed = CanvasEdgeSchema.safeParse(Object.fromEntries(value.entries()))
  if (!parsed.success) throw new CanvasError('Stored canvas edge is invalid', 'HUA_CANVAS_GRAPH_INVALID', { cause: parsed.error })
  if (parsed.data.id !== key) throw graphError('Canvas edge key and id differ')
  return parsed.data
}

function readText(value: unknown): unknown {
  return value instanceof Y.Text ? value.toString() : value
}

function validateGraph(nodes: readonly CanvasNode[], edges: readonly CanvasEdge[]): void {
  const nodeById = new Map(nodes.map(node => [node.id, node]))
  const edgeBySlot = new Map<string, CanvasEdge>()
  const downstream = new Map<string, string[]>()

  for (const edge of edges) {
    const source = nodeById.get(edge.source)
    const target = nodeById.get(edge.target)
    if (source === undefined || target === undefined) throw graphError('Canvas edge references a missing node')
    if (edgeBySlot.has(edge.targetSlotItemId)) throw graphError('Canvas edges reuse a media-slot item')
    edgeBySlot.set(edge.targetSlotItemId, edge)
    const items = target.data.nodeType === 'image_generation' ? target.data.mediaSlots[edge.targetSlot] : undefined
    const item = items?.find(candidate => candidate.id === edge.targetSlotItemId)
    if (item?.source.type !== 'node_output' || item.source.nodeId !== edge.source) {
      throw graphError('Canvas edge and target media-slot item differ')
    }
    const neighbours = downstream.get(edge.source) ?? []
    neighbours.push(edge.target)
    downstream.set(edge.source, neighbours)
  }

  for (const node of nodes) {
    if (node.data.nodeType !== 'image_generation') continue
    for (const [slotName, items] of Object.entries(node.data.mediaSlots)) {
      for (const item of items ?? []) {
        if (item.source.type !== 'node_output') continue
        const edge = edgeBySlot.get(item.id)
        if (edge === undefined || edge.target !== node.id || edge.targetSlot !== slotName || edge.source !== item.source.nodeId) {
          throw graphError('Node output slot has no matching canvas edge')
        }
      }
    }
  }

  const visiting = new Set<string>()
  const visited = new Set<string>()
  const visit = (nodeId: string): void => {
    if (visiting.has(nodeId)) throw graphError('Canvas media edges contain a cycle')
    if (visited.has(nodeId)) return
    visiting.add(nodeId)
    for (const next of downstream.get(nodeId) ?? []) visit(next)
    visiting.delete(nodeId)
    visited.add(nodeId)
  }
  for (const node of nodes) visit(node.id)
}

function validateOrigin(origin: CanvasOrigin): void {
  const validPerson = origin.author === 'person' && typeof origin.clientId === 'string' && origin.clientId.length > 0
  const validAgent = origin.author === 'agent' && typeof origin.sessionId === 'string' && origin.sessionId.length > 0 &&
    typeof origin.callId === 'string' && origin.callId.length > 0
  const validPlan = origin.author === 'plan' && typeof origin.planRunId === 'string' && origin.planRunId.length > 0
  if (!validPerson && !validAgent && !validPlan) {
    throw new CanvasError('Canvas update origin is invalid', 'HUA_CANVAS_OP_INVALID')
  }
}

function parseStoredOrigin(value: unknown): CanvasOrigin {
  if (typeof value !== 'string') throw storageError('Canvas update origin is not text', new TypeError('Expected a string'))
  let parsed: unknown
  try {
    parsed = JSON.parse(value)
  } catch (error) {
    throw storageError('Canvas update origin is invalid JSON', error)
  }
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) {
    throw storageError('Canvas update origin is not an object', new TypeError('Expected an object'))
  }
  const keys = Object.keys(parsed).sort()
  const author = getOwnProperty(parsed, 'author')
  if (author === 'person' && keys.join(',') === 'author,clientId') {
    const clientId = getOwnProperty(parsed, 'clientId')
    if (typeof clientId !== 'string' || clientId.length === 0) {
      throw storageError('Canvas update origin has an invalid client id', new TypeError('Expected a non-empty client id'))
    }
    return { author: 'person', clientId }
  }
  if (author === 'agent' && keys.join(',') === 'author,callId,sessionId') {
    const sessionId = getOwnProperty(parsed, 'sessionId')
    const callId = getOwnProperty(parsed, 'callId')
    if (typeof sessionId !== 'string' || sessionId.length === 0 ||
        typeof callId !== 'string' || callId.length === 0) {
      throw storageError('Canvas update origin has invalid agent identifiers', new TypeError('Expected non-empty session and call ids'))
    }
    return { author: 'agent', sessionId, callId }
  }
  if (author === 'plan' && keys.join(',') === 'author,planRunId') {
    const planRunId = getOwnProperty(parsed, 'planRunId')
    if (typeof planRunId !== 'string' || planRunId.length === 0) {
      throw storageError('Canvas update origin has an invalid plan run id', new TypeError('Expected a non-empty plan run id'))
    }
    return { author: 'plan', planRunId }
  }
  throw storageError('Canvas update origin has unsupported fields', new TypeError('Invalid origin fields'))
}

function getOwnProperty(value: object, key: string): unknown {
  return Object.getOwnPropertyDescriptor(value, key)?.value
}

function readCanvasRow(row: SqliteRow): CanvasMeta {
  if (typeof row.id !== 'string' || typeof row.title !== 'string' ||
      typeof row.created_at !== 'number' || typeof row.updated_at !== 'number') {
    throw new CanvasError('Canvas metadata row is invalid', 'HUA_CANVAS_STORAGE_FAILED')
  }
  const id = CanvasIdSchema.safeParse(row.id)
  if (!id.success) throw new CanvasError('Canvas metadata contains an invalid id', 'HUA_CANVAS_STORAGE_FAILED', { cause: id.error })
  const projectId = row.project_id === null ? undefined : ProjectIdSchema.safeParse(row.project_id)
  if (projectId !== undefined && !projectId.success) {
    throw new CanvasError('Canvas metadata contains an invalid project id', 'HUA_CANVAS_STORAGE_FAILED', { cause: projectId.error })
  }
  return {
    id: id.data,
    title: row.title,
    ...(projectId === undefined ? {} : { projectId: projectId.data }),
    ...(typeof row.session_id === 'string' ? { sessionId: row.session_id } : {}),
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  }
}

function readBlob(value: unknown, field: string): Uint8Array {
  if (!(value instanceof Uint8Array)) throw new CanvasError('Canvas ' + field + ' is not a BLOB', 'HUA_CANVAS_STORAGE_FAILED')
  return value
}

function readInteger(value: unknown, field: string): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) {
    throw new CanvasError('Canvas ' + field + ' is invalid', 'HUA_CANVAS_STORAGE_FAILED')
  }
  return value
}

function graphError(message: string): CanvasError {
  return new CanvasError(message, 'HUA_CANVAS_GRAPH_INVALID')
}

function storageError(message: string, cause: unknown): CanvasError {
  return new CanvasError(message, 'HUA_CANVAS_STORAGE_FAILED', { cause })
}
