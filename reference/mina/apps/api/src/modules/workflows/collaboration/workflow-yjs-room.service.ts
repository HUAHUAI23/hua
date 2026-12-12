import * as awarenessProtocol from 'y-protocols/awareness'
import * as syncProtocol from 'y-protocols/sync'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as Y from 'yjs'

import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { repairSectionParents } from '@mina/contracts/modules/canvas/plan-projection'
import { resolveShotBindings, type ShotBindings } from '@mina/contracts/modules/canvas/shot-bindings'
import type { Workflow, WorkflowSummary } from '@mina/contracts/modules/workflows'

import {
  createWorkflowYDoc,
  exportWorkflowSnapshotFromYDoc,
  importWorkflowSnapshotToYDoc,
  writeWorkflowNode,
  type WorkflowYDocHandles,
} from './workflow-yjs-document'
import { HttpError } from '../../../lib/http/http-error'
import {
  canvasMediaReferencesFrom,
  type CanvasMediaReferenceProjector,
} from '../../storage/canvas-media-references'
import { appLogger, type AppLogger } from '../../../lib/logger/logger'
import type { WorkflowYjsRepository, WorkflowYjsUpdateRecord } from './workflow-yjs-repository'
import { validateCanvas } from '../validation'
import { normalizeWorkflowEdge, normalizeWorkflowNode } from '../repositories/workflow-mappers'
import { PendingWork } from '../../../lib/process/pending-work'
import type { RealtimeBridge } from '../../../lib/realtime/realtime-bridge'

const messageSync = 0
const messageAwareness = 1
const messageQueryAwareness = 3
const snapshotCompactionThreshold = 50
const maxMessageBytes = 2 * 1024 * 1024
const roomIdleCleanupMs = 30_000
/** Origin of changes relayed from another replica; they are never relayed again. */
const relayOrigin = Symbol('mina-yjs-relay')
// Catches updates a peer persisted between this room's load and its relay subscription.
const relayCatchUpMs = 1_000

type RelayMessage =
  | { t: 'u'; d: string }
  | { t: 'a'; d: string }
  /** `reload`: the snapshot dropped rejected updates a peer may hold; otherwise merge. */
  | { t: 's'; v: number; reload: boolean }

const toBase64 = (bytes: Uint8Array): string => Buffer.from(bytes).toString('base64')
const fromBase64 = (text: string): Uint8Array => new Uint8Array(Buffer.from(text, 'base64'))

export type WorkflowYjsRoomMessage = string | Blob | ArrayBufferLike | Uint8Array

type WorkflowRoomConnection = {
  close(code?: number, reason?: string): void
  readyState: number
  send(source: string | ArrayBuffer | Uint8Array): void
}

interface WorkflowCollaborationRoom {
  awareness: awarenessProtocol.Awareness
  awarenessOwners: Map<number, WorkflowRoomConnection>
  cleanupTimer: ReturnType<typeof setTimeout> | undefined
  connections: Set<WorkflowRoomConnection>
  persistedUpdatesSinceSnapshot: number
  snapshotVersion: number
  y: WorkflowYDocHandles
  workflowId: string
  destroyed: boolean
  stopRelay?: () => void
}

interface WorkflowCompactionResult {
  rejectedUpdateIds: string[]
}

export interface WorkflowYjsSnapshot {
  edges: Workflow['edges']
  nodes: Workflow['nodes']
  shotBindings: ShotBindings
  version: number
  workflowId: string
  yjsStateVector: Uint8Array
}

const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`

const toUint8Array = async (value: WorkflowYjsRoomMessage): Promise<Uint8Array> => {
  if (typeof value === 'string') {
    return new TextEncoder().encode(value)
  }
  if (value instanceof Uint8Array) {
    return new Uint8Array(value)
  }
  if (value instanceof Blob) {
    return new Uint8Array(await value.arrayBuffer())
  }
  return new Uint8Array(value)
}

const sendBinary = (connection: WorkflowRoomConnection, data: Uint8Array): void => {
  if (connection.readyState === 1) {
    connection.send(new Uint8Array(data))
  }
}

const encodeSyncStep1 = (doc: Y.Doc): Uint8Array => {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, messageSync)
  syncProtocol.writeSyncStep1(encoder, doc)
  return encoding.toUint8Array(encoder)
}

const encodeSyncUpdate = (update: Uint8Array): Uint8Array => {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, messageSync)
  syncProtocol.writeUpdate(encoder, update)
  return encoding.toUint8Array(encoder)
}

const readSyncMessage = (
  decoder: decoding.Decoder,
  encoder: encoding.Encoder,
  doc: Y.Doc,
): { syncMessageType: number; update?: Uint8Array | undefined } => {
  const syncMessageType = decoding.readVarUint(decoder)
  if (syncMessageType === syncProtocol.messageYjsSyncStep1) {
    syncProtocol.readSyncStep1(decoder, encoder, doc)
    return { syncMessageType }
  }
  if (syncMessageType === syncProtocol.messageYjsSyncStep2) {
    const update = decoding.readVarUint8Array(decoder)
    return { syncMessageType, update }
  }
  if (syncMessageType === syncProtocol.messageYjsUpdate) {
    const update = decoding.readVarUint8Array(decoder)
    return { syncMessageType, update }
  }
  throw new Error('Unknown Yjs sync message type.')
}

const encodeAwareness = (
  awareness: awarenessProtocol.Awareness,
  clientIds: number[],
): Uint8Array => {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, messageAwareness)
  encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, clientIds))
  return encoding.toUint8Array(encoder)
}

const broadcast = (
  room: WorkflowCollaborationRoom,
  data: Uint8Array,
  except?: WorkflowRoomConnection,
): void => {
  for (const connection of room.connections) {
    if (connection !== except) {
      sendBinary(connection, data)
    }
  }
}

const normalizeSnapshot = (snapshot: {
  edges: unknown[]
  nodes: unknown[]
  shotBindings?: ShotBindings | undefined
}): Pick<WorkflowYjsSnapshot, 'edges' | 'nodes' | 'shotBindings'> => {
  const nodes = snapshot.nodes.map((node) => normalizeWorkflowNode(node as Workflow['nodes'][number]))
  return {
    edges: snapshot.edges.map((edge) => normalizeWorkflowEdge(edge as Workflow['edges'][number])),
    nodes,
    shotBindings: resolveShotBindings(nodes, snapshot.shotBindings),
  }
}

const workflowVersionConflict = (): HttpError =>
  new HttpError(409, 'WORKFLOW_VERSION_CONFLICT', {
    fallbackMessage: 'Workflow snapshot version has changed. Reload the latest workflow and retry.',
    messageKey: 'api_error_workflow_version_conflict',
  })

interface WorkflowYjsRoomServiceOptions {
  roomIdleCleanupMs?: number
  /**
   * Refreshes the projection of which nodes point at which stored file. It runs
   * after a snapshot commits rather than on every update: the projection is
   * only used to warn someone before they delete a file, so lagging the live
   * document by one compaction costs nothing and keeps writes off the hot path.
   */
  canvasMediaReferenceProjector?: CanvasMediaReferenceProjector
  onSnapshotSaved?: (input: {
    reason: string
    timestamp: string
    version: number
    workflowId: string
  }) => Promise<void> | void
  /**
   * Present with several replicas. Each replica holding a canvas room persists the updates
   * its own sockets send and relays them, with awareness, to replicas holding the same room.
   */
  relay?: Pick<RealtimeBridge, 'publish' | 'subscribe' | 'onResubscribed'>
}

export class WorkflowYjsRoomService {
  readonly #rooms = new Map<string, Promise<WorkflowCollaborationRoom>>()
  readonly #workflowLocks = new Map<string, Promise<void>>()
  readonly #roomAccess = new Map<string, number>()
  readonly #cleanupWork = new PendingWork()
  #closing = false
  #closePromise: Promise<void> | undefined

  constructor(
    private readonly repository: WorkflowYjsRepository,
    private readonly logger: Pick<AppLogger, 'error' | 'info'> = appLogger,
    private readonly options: WorkflowYjsRoomServiceOptions = {},
  ) {
    // Relayed updates sent while the subscription was down are lost; persistence has them.
    options.relay?.onResubscribed(() => {
      for (const pending of this.#rooms.values()) {
        void pending.then(room => this.#catchUpFromPersistence(room), () => undefined)
      }
    })
  }

  async connect(input: {
    connection: WorkflowRoomConnection
    workflow: WorkflowSummary
  }): Promise<() => void> {
    const room = await this.#getRoom(input.workflow)
    if (this.#closing) { input.connection.close(1012, 'Server restarting.'); throw this.#closedError() }
    this.#clearRoomCleanup(room)
    room.connections.add(input.connection)

    sendBinary(input.connection, encodeSyncStep1(room.y.ydoc))
    if (room.awareness.getStates().size > 0) {
      sendBinary(input.connection, encodeAwareness(room.awareness, Array.from(room.awareness.getStates().keys())))
    }

    return () => {
      if (room.destroyed) return
      room.connections.delete(input.connection)
      const clientIds = [...room.awarenessOwners]
        .filter(([, connection]) => connection === input.connection)
        .map(([clientId]) => clientId)
      awarenessProtocol.removeAwarenessStates(room.awareness, clientIds, 'connection closed')
      if (room.connections.size === 0) {
        this.#scheduleRoomCleanup(room)
      }
    }
  }

  async handleMessage(input: {
    connection: WorkflowRoomConnection
    message: WorkflowYjsRoomMessage
    workflow: WorkflowSummary
    /** Read-only (viewer) connections may receive state but never mutate it. */
    canWrite: boolean
  }): Promise<void> {
    const message = await toUint8Array(input.message)
    if (message.byteLength > maxMessageBytes) {
      input.connection.close(1009, 'Yjs update exceeds room message limit.')
      return
    }

    const room = await this.#getRoom(input.workflow)
    const decoder = decoding.createDecoder(message)
    const encoder = encoding.createEncoder()
    const messageType = decoding.readVarUint(decoder)

    if (messageType === messageSync) {
      encoding.writeVarUint(encoder, messageSync)
      const { syncMessageType, update } = readSyncMessage(decoder, encoder, room.y.ydoc)
      if (encoding.length(encoder) > 1) {
        sendBinary(input.connection, encoding.toUint8Array(encoder))
      }
      if (
        (syncMessageType === syncProtocol.messageYjsUpdate ||
          syncMessageType === syncProtocol.messageYjsSyncStep2) &&
        update &&
        update.byteLength > 0
      ) {
        // Read-only (viewer) connections may receive document state but never
        // mutate it: drop their inbound updates without persisting/broadcasting.
        // The server never fabricates a correction op; the next syncStep1 realigns them.
        if (!input.canWrite) {
          return
        }
        await this.#withWorkflowLock(room.workflowId, async () => {
          const updateId = await this.#persistUpdate(room, update)
          Y.applyUpdate(room.y.ydoc, update, input.connection)
          let currentUpdateRejected = false
          if (room.persistedUpdatesSinceSnapshot >= snapshotCompactionThreshold) {
            const compaction = await this.#compactRoomWithoutLock(room, 'update_threshold', { throwOnConflict: false })
            currentUpdateRejected = compaction.rejectedUpdateIds.includes(updateId)
          }
          if (currentUpdateRejected) {
            return
          }
          broadcast(room, encodeSyncUpdate(update), input.connection)
          this.#relay(room.workflowId, { t: 'u', d: toBase64(update) })
        })
      }
      return
    }

    if (messageType === messageQueryAwareness) {
      sendBinary(input.connection, encodeAwareness(room.awareness, Array.from(room.awareness.getStates().keys())))
      return
    }

    if (messageType === messageAwareness) {
      if (!room.connections.has(input.connection)) return
      const update = decoding.readVarUint8Array(decoder)
      awarenessProtocol.applyAwarenessUpdate(room.awareness, update, input.connection)
    }
  }

  async ensureEmptyWorkflow(workflow: WorkflowSummary): Promise<void> {
    if (!await this.repository.getSnapshot(workflow.id)) await this.initializeWorkflow(workflow, { nodes: [], edges: [] })
  }

  async initializeWorkflow(
    workflow: WorkflowSummary,
    snapshot: Pick<WorkflowYjsSnapshot, 'edges' | 'nodes'> & { shotBindings?: ShotBindings | undefined },
  ): Promise<WorkflowYjsSnapshot> {
    const existing = await this.repository.getSnapshot(workflow.id)
    if (existing) {
      throw new Error('Workflow Yjs snapshot already exists.')
    }
    const normalized = normalizeSnapshot(snapshot)
    validateCanvas(normalized.nodes, normalized.edges)
    const y = createWorkflowYDoc()
    try {
      importWorkflowSnapshotToYDoc(y, normalized, 'mina-server-initialize')
      const stateVector = Y.encodeStateVector(y.ydoc)
      await this.repository.saveSnapshot({
        snapshotBin: Y.encodeStateAsUpdate(y.ydoc), stateVector, version: workflow.version, workflowId: workflow.id,
      })
      return { ...normalized, version: workflow.version, workflowId: workflow.id, yjsStateVector: stateVector }
    } finally { y.ydoc.destroy() }
  }

  async snapshotForWorkflow(workflow: WorkflowSummary): Promise<WorkflowYjsSnapshot> {
    const room = await this.#getRoom(workflow)
    this.#clearRoomCleanup(room)
    const result = await this.#withWorkflowLock(room.workflowId, async () => {
      await this.#syncRoomFromPersistence(room)
      const snapshot = normalizeSnapshot(exportWorkflowSnapshotFromYDoc(room.y))
      return {
        ...snapshot,
        version: room.snapshotVersion,
        workflowId: workflow.id,
        yjsStateVector: Y.encodeStateVector(room.y.ydoc),
      }
    })
    if (room.connections.size === 0) {
      this.#scheduleRoomCleanup(room)
    }
    return result
  }

  async getSnapshotVersion(workflowId: string): Promise<number | undefined> {
    const existing = this.#rooms.get(workflowId)
    if (existing) {
      return (await existing).snapshotVersion
    }
    return (await this.repository.getSnapshot(workflowId))?.version
  }

  async replaceSnapshotForWorkflow(
    workflow: WorkflowSummary,
    snapshot: Pick<WorkflowYjsSnapshot, 'edges' | 'nodes'> & { shotBindings?: ShotBindings | undefined },
    reason: string,
  ): Promise<WorkflowYjsSnapshot> {
    const normalized = normalizeSnapshot(snapshot)
    validateCanvas(normalized.nodes, normalized.edges)
    const room = await this.#getRoom(workflow)
    this.#clearRoomCleanup(room)
    const result = await this.#withWorkflowLock(workflow.id, async () => {
      const replacedUpdateIds = (await this.repository.listUpdates(workflow.id)).map((update) => update.id)
      importWorkflowSnapshotToYDoc(room.y, normalized, 'mina-server-replace')
      const stateVector = Y.encodeStateVector(room.y.ydoc)
      const snapshotBin = Y.encodeStateAsUpdate(room.y.ydoc)
      const nextSnapshotVersion = Math.max(room.snapshotVersion + 1, workflow.version + 1)
      const saved = await this.repository.saveSnapshot({
        expectedVersion: room.snapshotVersion,
        snapshotBin,
        stateVector,
        version: nextSnapshotVersion,
        workflowId: workflow.id,
      })
      if (!saved) {
        await this.#reloadRoomFromPersistedSnapshot(room)
        throw workflowVersionConflict()
      }
      await this.repository.deleteUpdates(workflow.id, replacedUpdateIds)
      await this.#notifySnapshotSaved(workflow.id, nextSnapshotVersion, reason)
      room.persistedUpdatesSinceSnapshot = 0
      room.snapshotVersion = nextSnapshotVersion
      await this.#applyPersistedUpdates(room)
      this.logger.info(
        {
          edgeCount: normalized.edges.length,
          nodeCount: normalized.nodes.length,
          reason,
          snapshotBytes: snapshotBin.byteLength,
          stateVectorBytes: stateVector.byteLength,
          workflowId: workflow.id,
          workflowVersion: nextSnapshotVersion,
        },
        'Workflow Yjs snapshot replaced.',
      )
      return {
        ...normalized,
        version: nextSnapshotVersion,
        workflowId: workflow.id,
        yjsStateVector: stateVector,
      }
    })
    if (room.connections.size === 0) {
      this.#scheduleRoomCleanup(room)
    }
    return result
  }

  async compactWorkflow(
    workflow: WorkflowSummary,
    reason: string,
  ): Promise<WorkflowYjsSnapshot> {
    const startedAt = Date.now()
    const timings: Record<string, number> = {}
    let lockWaitMs = 0
    let nodeCount = 0
    let edgeCount = 0
    let snapshotBytes = 0
    let stateVectorBytes = 0
    const finishTiming = (name: string, phaseStartedAt: number): void => {
      timings[name] = Date.now() - phaseStartedAt
    }
    this.logger.info(
      {
        workflowId: workflow.id,
        workflowVersion: workflow.version,
        reason,
      },
      'Workflow Yjs compaction started.',
    )
    const roomStartedAt = Date.now()
    const room = await this.#getRoom(workflow)
    finishTiming('getRoomMs', roomStartedAt)
    this.#clearRoomCleanup(room)
    try {
      const result = await this.#withWorkflowLock(
        workflow.id,
        async () => {
          const loadUpdatesStartedAt = Date.now()
          let compactedUpdateIds = await this.#applyPersistedUpdates(room)
          let rejectedUpdateIds: string[] = []
          finishTiming('loadPersistedUpdatesMs', loadUpdatesStartedAt)

          const exportStartedAt = Date.now()
          let snapshot = normalizeSnapshot(exportWorkflowSnapshotFromYDoc(room.y))
          nodeCount = snapshot.nodes.length
          edgeCount = snapshot.edges.length
          finishTiming('exportSnapshotMs', exportStartedAt)

          const validateStartedAt = Date.now()
          try {
            validateCanvas(snapshot.nodes, snapshot.edges)
          } catch (error) {
            const recovery = await this.#recoverInvalidPersistedUpdates(room)
            if (recovery.rejectedUpdateIds.length === 0) {
              throw error
            }
            compactedUpdateIds = recovery.acceptedUpdateIds
            rejectedUpdateIds = recovery.rejectedUpdateIds
            snapshot = normalizeSnapshot(exportWorkflowSnapshotFromYDoc(room.y))
            validateCanvas(snapshot.nodes, snapshot.edges)
          }
          finishTiming('validateCanvasMs', validateStartedAt)

          const repaired = repairSectionParents(snapshot.nodes)
          if (repaired.repairedNodeIds.length) {
            room.y.ydoc.transact(() => {
              const prior = new Map(snapshot.nodes.map(node => [node.id, node]))
              for (const node of repaired.nodes) {
                if (node === prior.get(node.id)) continue
                writeWorkflowNode(room.y.nodes, node)
                room.y.nodeFrames.set(node.id, { position: node.position, parentId: node.parentId, extent: node.extent, width: node.width, height: node.height })
                if (!prior.has(node.id)) room.y.nodeOrder.push([node.id])
              }
            }, 'mina-server')
            snapshot = { ...snapshot, nodes: repaired.nodes }
            this.logger.info({ workflowId: workflow.id, repairedNodeIds: repaired.repairedNodeIds }, 'Moved shared asset nodes back to the asset section and shot videos out of it.')
          }

          const encodeStateVectorStartedAt = Date.now()
          const stateVector = Y.encodeStateVector(room.y.ydoc)
          stateVectorBytes = stateVector.byteLength
          finishTiming('encodeStateVectorMs', encodeStateVectorStartedAt)

          const encodeSnapshotStartedAt = Date.now()
          const snapshotBin = Y.encodeStateAsUpdate(room.y.ydoc)
          snapshotBytes = snapshotBin.byteLength
          finishTiming('encodeSnapshotMs', encodeSnapshotStartedAt)

          const nextSnapshotVersion = compactedUpdateIds.length > 0 || repaired.repairedNodeIds.length > 0
            ? Math.max(room.snapshotVersion + 1, workflow.version)
            : Math.max(room.snapshotVersion, workflow.version)
          const saveSnapshotStartedAt = Date.now()
          const saved = await this.repository.saveSnapshot({
            expectedVersion: room.snapshotVersion,
            snapshotBin,
            stateVector,
            version: nextSnapshotVersion,
            workflowId: workflow.id,
          })
          if (!saved) {
            await this.#reloadRoomFromPersistedSnapshot(room)
            throw workflowVersionConflict()
          }
          finishTiming('saveYjsSnapshotMs', saveSnapshotStartedAt)
          await this.#notifySnapshotSaved(workflow.id, nextSnapshotVersion, reason, rejectedUpdateIds.length > 0)
          room.persistedUpdatesSinceSnapshot = 0
          room.snapshotVersion = nextSnapshotVersion

          const pruneStartedAt = Date.now()
          await this.repository.deleteUpdates(workflow.id, [...compactedUpdateIds, ...rejectedUpdateIds])
          await this.#applyPersistedUpdates(room)
          finishTiming('pruneUpdatesMs', pruneStartedAt)

          return {
            ...snapshot,
            version: nextSnapshotVersion,
            workflowId: workflow.id,
            yjsStateVector: stateVector,
          }
        },
        (waitMs) => {
          lockWaitMs = waitMs
        },
      )
      this.logger.info(
        {
          edgeCount,
          lockWaitMs,
          nodeCount,
          roomConnections: room.connections.size,
          snapshotBytes,
          stateVectorBytes,
          timings,
          totalMs: Date.now() - startedAt,
          workflowId: workflow.id,
          workflowVersion: result.version,
          reason,
        },
        'Workflow Yjs compaction completed.',
      )
      if (room.connections.size === 0) {
        this.#scheduleRoomCleanup(room)
      }
      return result
    } catch (error) {
      this.logger.error(
        {
          edgeCount,
          error,
          lockWaitMs,
          nodeCount,
          roomConnections: room.connections.size,
          snapshotBytes,
          stateVectorBytes,
          timings,
          totalMs: Date.now() - startedAt,
          workflowId: workflow.id,
          workflowVersion: workflow.version,
          reason,
        },
        'Workflow Yjs compaction failed.',
      )
      throw error
    }
  }

  async #getRoom(workflow: WorkflowSummary): Promise<WorkflowCollaborationRoom> {
    if (this.#closing) throw this.#closedError()
    this.#roomAccess.set(workflow.id, (this.#roomAccess.get(workflow.id) ?? 0) + 1)
    const existing = this.#rooms.get(workflow.id)
    if (existing) {
      return existing
    }
    const created = this.#createRoom(workflow).catch(error => {
      // A transient read failure must not poison this workflow for the process lifetime.
      if (this.#rooms.get(workflow.id) === created) {
        this.#rooms.delete(workflow.id)
        this.#roomAccess.delete(workflow.id)
      }
      throw error
    })
    this.#rooms.set(workflow.id, created)
    return created
  }

  async #createRoom(workflow: WorkflowSummary): Promise<WorkflowCollaborationRoom> {
    const y = createWorkflowYDoc()
    try {
      const persistedSnapshot = await this.repository.getSnapshot(workflow.id)
      if (!persistedSnapshot) throw new Error('Workflow Yjs snapshot not found.')
      Y.applyUpdate(y.ydoc, persistedSnapshot.snapshotBin, 'mina-server-load')
      const updates = await this.repository.listUpdates(workflow.id)
      for (const update of updates) Y.applyUpdate(y.ydoc, update.updateBin, 'mina-server-load')

      const room: WorkflowCollaborationRoom = {
        awareness: new awarenessProtocol.Awareness(y.ydoc),
        awarenessOwners: new Map(),
        cleanupTimer: undefined,
        connections: new Set(),
        persistedUpdatesSinceSnapshot: updates.length,
        snapshotVersion: persistedSnapshot.version,
        workflowId: workflow.id,
        destroyed: false,
        y,
      }
      room.awareness.setLocalState(null)
      this.#watchAwareness(room)
      if (this.options.relay) {
        room.stopRelay = this.options.relay.subscribe(this.#relayChannel(workflow.id), payload => this.#receiveRelay(room, payload as RelayMessage))
        setTimeout(() => this.#catchUpFromPersistence(room), relayCatchUpMs).unref?.()
      }
      return room
    } catch (error) { y.ydoc.destroy(); throw error }
  }

  #watchAwareness(room: WorkflowCollaborationRoom): void {
    room.awarenessOwners.clear()
    room.awareness.on('update', ({ added, updated, removed }: {
      added: number[]; updated: number[]; removed: number[]
    }, origin: unknown) => {
      const connection = room.connections.has(origin as WorkflowRoomConnection) ? origin as WorkflowRoomConnection : undefined
      if (connection) {
        for (const clientId of [...added, ...updated]) {
          // A browser may relay another tab's awareness. Do not transfer an
          // existing session to that relay's socket. Reconnects may be updates.
          if (!room.awarenessOwners.has(clientId)) room.awarenessOwners.set(clientId, connection)
        }
      }
      for (const clientId of removed) room.awarenessOwners.delete(clientId)
      // Includes explicit disconnects and awareness timeouts, not just inbound messages.
      // Echo heartbeats too: providers use incoming traffic to detect dead sockets.
      const changed = [...added, ...updated, ...removed]
      broadcast(room, encodeAwareness(room.awareness, changed))
      if (origin !== relayOrigin) {
        this.#relay(room.workflowId, { t: 'a', d: toBase64(awarenessProtocol.encodeAwarenessUpdate(room.awareness, changed)) })
      }
    })
  }

  #clearRoomCleanup(room: WorkflowCollaborationRoom): void {
    if (!room.cleanupTimer) {
      return
    }
    clearTimeout(room.cleanupTimer)
    room.cleanupTimer = undefined
  }

  #scheduleRoomCleanup(room: WorkflowCollaborationRoom): void {
    if (this.#closing || room.destroyed || room.cleanupTimer) {
      return
    }
    room.cleanupTimer = setTimeout(() => {
      room.cleanupTimer = undefined
      const access = this.#roomAccess.get(room.workflowId)
      void this.#cleanupWork.track(this.#withWorkflowLock(room.workflowId, async () => {
        if (room.destroyed || this.#closing || room.connections.size > 0 || this.#roomAccess.get(room.workflowId) !== access) return
        try {
          await this.#compactRoomWithoutLock(room, 'idle_cleanup', { throwOnConflict: false })
        } catch (error) {
          this.logger.error(
            { error, workflowId: room.workflowId },
            'Workflow Yjs idle cleanup compaction failed.',
          )
        } finally {
          // A connect/read can arrive during the asynchronous save. Keep the room
          // if anyone acquired it, even when that caller has not added a socket yet.
          if (!this.#closing && room.connections.size === 0 && this.#roomAccess.get(room.workflowId) === access) this.#destroyRoom(room)
          else if (room.connections.size === 0) this.#scheduleRoomCleanup(room)
        }
      })).catch(error => this.logger.error({ error, workflowId: room.workflowId }, 'Workflow Yjs cleanup failed.'))
    }, this.options.roomIdleCleanupMs ?? roomIdleCleanupMs)
    ;(room.cleanupTimer as { unref?: () => void }).unref?.()
  }

  #closedError(): HttpError { return new HttpError(503, 'SERVER_DRAINING', 'Server is restarting. Retry shortly.') }

  #destroyRoom(room: WorkflowCollaborationRoom): void {
    if (room.destroyed) return
    room.destroyed = true
    room.stopRelay?.()
    this.#clearRoomCleanup(room)
    for (const connection of room.connections) {
      try { connection.close(1012, 'Server restarting.') } catch { /* Continue releasing the other sockets. */ }
    }
    room.connections.clear()
    room.awareness.destroy()
    room.y.ydoc.destroy()
    this.#rooms.delete(room.workflowId)
    this.#roomAccess.delete(room.workflowId)
  }

  /** Call after HTTP and socket handlers have drained; persisted updates survive a failed compaction. */
  close(): Promise<void> {
    if (this.#closePromise) return this.#closePromise
    this.#closing = true
    this.#closePromise = this.#closeRooms()
    return this.#closePromise
  }

  async #closeRooms(): Promise<void> {
    const rooms = await Promise.allSettled([...this.#rooms.values()])
    for (const result of rooms) if (result.status === 'fulfilled') this.#clearRoomCleanup(result.value)
    await this.#cleanupWork.settled()
    // Sequential compaction bounds shutdown's database load even with thousands of rooms.
    const errors: unknown[] = []
    for (const result of rooms) {
      if (result.status === 'rejected') { errors.push(result.reason); continue }
      const room = result.value
      if (room.destroyed) continue
      await this.#withWorkflowLock(room.workflowId, async () => {
        try { await this.#compactRoomWithoutLock(room, 'shutdown', { throwOnConflict: true }) }
        catch (error) { errors.push(error) }
        finally { this.#destroyRoom(room) }
      })
    }
    if (errors.length) throw new AggregateError(errors, 'Some workflow rooms could not be compacted during shutdown.')
  }

  async #persistUpdate(room: WorkflowCollaborationRoom, update: Uint8Array): Promise<string> {
    const id = createId('workflow_yjs_update')
    await this.repository.appendUpdate({
      id,
      updateBin: update,
      workflowId: room.workflowId,
    })
    room.persistedUpdatesSinceSnapshot += 1
    return id
  }

  async #compactRoomWithoutLock(
    room: WorkflowCollaborationRoom,
    reason: string,
    options: { throwOnConflict: boolean },
  ): Promise<WorkflowCompactionResult> {
    if (room.persistedUpdatesSinceSnapshot === 0 && reason !== 'idle_cleanup') {
      return { rejectedUpdateIds: [] }
    }
    let compactedUpdateIds = await this.#applyPersistedUpdates(room)
    let rejectedUpdateIds: string[] = []
    if (compactedUpdateIds.length === 0 && reason !== 'idle_cleanup') {
      return { rejectedUpdateIds: [] }
    }
    let snapshot = normalizeSnapshot(exportWorkflowSnapshotFromYDoc(room.y))
    try {
      validateCanvas(snapshot.nodes, snapshot.edges)
    } catch (error) {
      const recovery = await this.#recoverInvalidPersistedUpdates(room)
      if (recovery.rejectedUpdateIds.length === 0) {
        if (options.throwOnConflict) {
          throw error
        }
        await this.#reloadRoomFromPersistedSnapshot(room)
        return { rejectedUpdateIds: [] }
      }
      compactedUpdateIds = recovery.acceptedUpdateIds
      rejectedUpdateIds = recovery.rejectedUpdateIds
      snapshot = normalizeSnapshot(exportWorkflowSnapshotFromYDoc(room.y))
      validateCanvas(snapshot.nodes, snapshot.edges)
    }
    const snapshotBin = Y.encodeStateAsUpdate(room.y.ydoc)
    const stateVector = Y.encodeStateVector(room.y.ydoc)
    const nextSnapshotVersion = compactedUpdateIds.length > 0
      ? room.snapshotVersion + 1
      : room.snapshotVersion
    const saved = await this.repository.saveSnapshot({
      expectedVersion: room.snapshotVersion,
      snapshotBin,
      stateVector,
      version: nextSnapshotVersion,
      workflowId: room.workflowId,
    })
    if (!saved) {
      if (options.throwOnConflict) {
        throw workflowVersionConflict()
      }
      await this.#reloadRoomFromPersistedSnapshot(room)
      this.logger.info(
        {
          reason,
          workflowId: room.workflowId,
        },
        'Workflow Yjs room compaction skipped because the persisted snapshot version changed.',
      )
      return { rejectedUpdateIds: [] }
    }
    await this.repository.deleteUpdates(room.workflowId, [...compactedUpdateIds, ...rejectedUpdateIds])
    await this.#projectCanvasMediaReferences(room.workflowId, snapshot.nodes)
    await this.#notifySnapshotSaved(room.workflowId, nextSnapshotVersion, reason, rejectedUpdateIds.length > 0)
    room.persistedUpdatesSinceSnapshot = 0
    room.snapshotVersion = nextSnapshotVersion
    await this.#applyPersistedUpdates(room)
    this.logger.info(
      {
        reason,
        snapshotBytes: snapshotBin.byteLength,
        stateVectorBytes: stateVector.byteLength,
        workflowId: room.workflowId,
        workflowVersion: room.snapshotVersion,
      },
      'Workflow Yjs room compacted.',
    )
    return { rejectedUpdateIds }
  }

  async #applyPersistedUpdates(room: WorkflowCollaborationRoom): Promise<string[]> {
    const updates = await this.repository.listUpdates(room.workflowId)
    for (const update of updates) {
      Y.applyUpdate(room.y.ydoc, update.updateBin, 'mina-server-load')
    }
    room.persistedUpdatesSinceSnapshot = updates.length
    return updates.map((update) => update.id)
  }

  async #syncRoomFromPersistence(room: WorkflowCollaborationRoom): Promise<void> {
    const persistedSnapshot = await this.repository.getSnapshot(room.workflowId)
    if (!persistedSnapshot) {
      throw new Error('Workflow Yjs snapshot not found.')
    }
    const vector = Y.encodeStateVector(room.y.ydoc)
    let changed = false
    const markChanged = () => { changed = true }
    const observed = room.y.ydoc
    observed.on('update', markChanged)
    try {
      if (persistedSnapshot.version > room.snapshotVersion) {
        await this.#reloadRoomFromPersistedSnapshot(room, persistedSnapshot)
        changed = true
      } else {
        await this.#applyPersistedUpdates(room)
      }
      const snapshot = normalizeSnapshot(exportWorkflowSnapshotFromYDoc(room.y))
      try {
        validateCanvas(snapshot.nodes, snapshot.edges)
      } catch (error) {
        const recovery = await this.#recoverInvalidPersistedUpdates(room)
        if (recovery.rejectedUpdateIds.length === 0) {
          throw error
        }
        await this.repository.deleteUpdates(room.workflowId, recovery.rejectedUpdateIds)
      }
    } finally {
      observed.off('update', markChanged)
    }
    if (!changed) return
    const update = Y.encodeStateAsUpdate(room.y.ydoc, vector)
    broadcast(room, encodeSyncUpdate(update))
    // A write committed outside any room (a server-side canvas sync) is otherwise seen only by this
    // replica's sockets; peers apply relayed updates without relaying them again.
    this.#relay(room.workflowId, { t: 'u', d: toBase64(update) })
  }

  async #recoverInvalidPersistedUpdates(room: WorkflowCollaborationRoom): Promise<{
    acceptedUpdateIds: string[]
    rejectedUpdateIds: string[]
  }> {
    const persistedSnapshot = await this.repository.getSnapshot(room.workflowId)
    if (!persistedSnapshot) {
      throw new Error('Workflow Yjs snapshot not found.')
    }
    const updates = await this.repository.listUpdates(room.workflowId)
    let current = createWorkflowYDoc()
    Y.applyUpdate(current.ydoc, persistedSnapshot.snapshotBin, 'mina-server-recover')
    const baseSnapshot = normalizeSnapshot(exportWorkflowSnapshotFromYDoc(current))
    validateCanvas(baseSnapshot.nodes, baseSnapshot.edges)

    const acceptedUpdates: WorkflowYjsUpdateRecord[] = []
    const rejectedUpdateIds: string[] = []

    for (const update of updates) {
      const candidate = createWorkflowYDoc()
      Y.applyUpdate(candidate.ydoc, Y.encodeStateAsUpdate(current.ydoc), 'mina-server-recover')
      Y.applyUpdate(candidate.ydoc, update.updateBin, 'mina-server-recover')
      try {
        const snapshot = normalizeSnapshot(exportWorkflowSnapshotFromYDoc(candidate))
        validateCanvas(snapshot.nodes, snapshot.edges)
        current.ydoc.destroy()
        current = candidate
        acceptedUpdates.push(update)
      } catch {
        candidate.ydoc.destroy()
        rejectedUpdateIds.push(update.id)
      }
    }

    room.y.ydoc.destroy()
    room.y = current
    room.awareness.destroy()
    room.awareness = new awarenessProtocol.Awareness(room.y.ydoc)
    room.awareness.setLocalState(null)
    this.#watchAwareness(room)
    room.snapshotVersion = persistedSnapshot.version
    room.persistedUpdatesSinceSnapshot = acceptedUpdates.length

    return {
      acceptedUpdateIds: acceptedUpdates.map((update) => update.id),
      rejectedUpdateIds,
    }
  }

  async #reloadRoomFromPersistedSnapshot(
    room: WorkflowCollaborationRoom,
    persistedSnapshot?: Awaited<ReturnType<WorkflowYjsRepository['getSnapshot']>>,
  ): Promise<void> {
    persistedSnapshot ??= await this.repository.getSnapshot(room.workflowId)
    if (!persistedSnapshot) {
      throw new Error('Workflow Yjs snapshot not found.')
    }
    const replacement = createWorkflowYDoc()
    Y.applyUpdate(replacement.ydoc, persistedSnapshot.snapshotBin, 'mina-server-load')
    const updates = await this.repository.listUpdates(room.workflowId)
    for (const update of updates) {
      Y.applyUpdate(replacement.ydoc, update.updateBin, 'mina-server-load')
    }
    room.y.ydoc.destroy()
    room.y = replacement
    room.awareness.destroy()
    room.awareness = new awarenessProtocol.Awareness(room.y.ydoc)
    room.awareness.setLocalState(null)
    this.#watchAwareness(room)
    room.snapshotVersion = persistedSnapshot.version
    room.persistedUpdatesSinceSnapshot = updates.length
  }

  #relayChannel(workflowId: string): string { return `yjs:${workflowId}` }

  #relay(workflowId: string, message: RelayMessage): void {
    this.options.relay?.publish(this.#relayChannel(workflowId), message)
  }

  #receiveRelay(room: WorkflowCollaborationRoom, message: RelayMessage): void {
    if (room.destroyed || this.#closing) return
    if (message.t === 'a') {
      // Applied outside the document lock: awareness is not persisted and must not queue behind saves.
      awarenessProtocol.applyAwarenessUpdate(room.awareness, fromBase64(message.d), relayOrigin)
      return
    }
    void this.#cleanupWork.track(this.#withWorkflowLock(room.workflowId, async () => {
      if (room.destroyed) return
      if (message.t === 'u') {
        // The sending replica persisted it; this one only applies and fans out.
        const update = fromBase64(message.d)
        Y.applyUpdate(room.y.ydoc, update, relayOrigin)
        broadcast(room, encodeSyncUpdate(update))
      } else if (message.v > room.snapshotVersion) {
        if (message.reload) await this.#syncRoomFromPersistence(room)
        else await this.#mergePersistedSnapshot(room)
      }
    })).catch(error => this.logger.error({ error, workflowId: room.workflowId }, 'Workflow Yjs relay apply failed.'))
  }

  #catchUpFromPersistence(room: WorkflowCollaborationRoom): void {
    if (room.destroyed || this.#closing) return
    void this.#cleanupWork.track(this.#withWorkflowLock(room.workflowId, async () => {
      if (!room.destroyed) await this.#syncRoomFromPersistence(room)
    })).catch(error => this.logger.error({ error, workflowId: room.workflowId }, 'Workflow Yjs relay catch-up failed.'))
  }

  /**
   * A peer compacted without rejecting anything: its snapshot only folds updates this room
   * already has or can merge, so merge in place and keep the room's awareness (cursors).
   */
  async #mergePersistedSnapshot(room: WorkflowCollaborationRoom): Promise<void> {
    const persistedSnapshot = await this.repository.getSnapshot(room.workflowId)
    if (!persistedSnapshot || persistedSnapshot.version <= room.snapshotVersion) return
    const vector = Y.encodeStateVector(room.y.ydoc)
    Y.applyUpdate(room.y.ydoc, persistedSnapshot.snapshotBin, relayOrigin)
    room.snapshotVersion = persistedSnapshot.version
    await this.#applyPersistedUpdates(room)
    const missing = Y.encodeStateAsUpdate(room.y.ydoc, vector)
    // An empty update encodes to two bytes; skip it.
    if (missing.byteLength > 2) broadcast(room, encodeSyncUpdate(missing))
  }

  async #withWorkflowLock<T>(
    workflowId: string,
    task: () => Promise<T>,
    onAcquired?: (waitMs: number) => void,
  ): Promise<T> {
    const waitStartedAt = Date.now()
    const previous = this.#workflowLocks.get(workflowId) ?? Promise.resolve()
    let release!: () => void
    const current = new Promise<void>((resolve) => {
      release = resolve
    })
    const chained = previous.then(() => current)
    this.#workflowLocks.set(workflowId, chained)
    await previous
    onAcquired?.(Date.now() - waitStartedAt)
    try {
      return await task()
    } finally {
      release()
      if (this.#workflowLocks.get(workflowId) === chained) {
        this.#workflowLocks.delete(workflowId)
      }
    }
  }

  async #projectCanvasMediaReferences(
    workflowId: string,
    nodes: readonly WorkflowCanvasNode[],
  ): Promise<void> {
    const projector = this.options.canvasMediaReferenceProjector
    if (!projector) {
      return
    }
    // A stale projection is a weaker warning, never a wrong document: a failure
    // here must not roll back a snapshot that is already committed.
    await projector
      .project({ references: canvasMediaReferencesFrom(nodes), workflowId })
      .catch((error: unknown) => {
        this.logger.error({ error, workflowId }, 'Canvas media reference projection failed.')
      })
  }

  async #notifySnapshotSaved(workflowId: string, version: number, reason: string, reload = false): Promise<void> {
    this.#relay(workflowId, { t: 's', v: version, reload })
    await this.options.onSnapshotSaved?.({
      reason,
      timestamp: new Date().toISOString(),
      version,
      workflowId,
    })
  }
}
