import { describe, expect, test } from 'bun:test'
import * as awarenessProtocol from 'y-protocols/awareness'
import * as decoding from 'lib0/decoding'
import * as encoding from 'lib0/encoding'
import * as syncProtocol from 'y-protocols/sync'
import * as Y from 'yjs'

import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { Workflow } from '@mina/contracts/modules/workflows'

import {
  createWorkflowYDoc,
  exportWorkflowSnapshotFromYDoc,
  importWorkflowSnapshotToYDoc,
  readWorkflowNodeFromYjs,
  writeWorkflowNode,
} from './workflow-yjs-document'
import type { WorkflowYjsSnapshotRecord } from './workflow-yjs-repository'
import type { WorkflowYjsRoomMessage } from './workflow-yjs-room.service'
import { WorkflowYjsRoomService } from './workflow-yjs-room.service'
import { FakeWorkflowYjsRepository } from '../../../test/doubles'
import { InMemoryRealtimeHub } from '../../../lib/realtime/realtime-bridge'

const messageSync = 0
const messageAwareness = 1
const messageQueryAwareness = 3

class MockConnection {
  closed = false
  readyState: 0 | 1 | 2 | 3 = 1
  received: Uint8Array[] = []

  close(): void {
    this.closed = true
    this.readyState = 3
  }

  send(source: string | ArrayBuffer | Uint8Array): void {
    if (typeof source === 'string') {
      this.received.push(new TextEncoder().encode(source))
      return
    }
    this.received.push(source instanceof Uint8Array ? source : new Uint8Array(source))
  }
}

const workflow: Workflow = {
  accountId: 'account_collab_test',
  createdAt: new Date(0).toISOString(),
  edges: [],
  id: 'workflow_collab_test',
  name: 'Collab',
  nodes: [
    {
      id: 'node_1',
      type: 'text',
      position: { x: 0, y: 0 },
      data: { nodeType: 'text', title: 'Text', config: { text: 'initial' } },
    },
  ],
  updatedAt: new Date(0).toISOString(),
  version: 1,
}

const encodeClientSyncStep1 = (doc: Y.Doc): Uint8Array => {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, messageSync)
  syncProtocol.writeSyncStep1(encoder, doc)
  return encoding.toUint8Array(encoder)
}

const encodeClientUpdate = (update: Uint8Array): Uint8Array => {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, messageSync)
  syncProtocol.writeUpdate(encoder, update)
  return encoding.toUint8Array(encoder)
}

const encodeAwarenessQuery = (): Uint8Array => {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, messageQueryAwareness)
  return encoding.toUint8Array(encoder)
}

const encodeAwarenessUpdateMessage = (
  awareness: awarenessProtocol.Awareness,
  clientIds: number[],
): Uint8Array => {
  const encoder = encoding.createEncoder()
  encoding.writeVarUint(encoder, messageAwareness)
  encoding.writeVarUint8Array(encoder, awarenessProtocol.encodeAwarenessUpdate(awareness, clientIds))
  return encoding.toUint8Array(encoder)
}

const readServerMessagesIntoDoc = (doc: Y.Doc, messages: Uint8Array[]): void => {
  for (const message of messages.splice(0)) {
    const decoder = decoding.createDecoder(message)
    const messageType = decoding.readVarUint(decoder)
    if (messageType !== messageSync) {
      continue
    }
    const encoder = encoding.createEncoder()
    syncProtocol.readSyncMessage(decoder, encoder, doc, 'test-client')
  }
}

const binaryMessage = (message: Uint8Array): WorkflowYjsRoomMessage => message

const saveRepositorySnapshot = async (
  repository: FakeWorkflowYjsRepository,
  input: {
    nodes: Workflow['nodes']
    version: number
    workflowId?: string
  },
): Promise<void> => {
  const workflowId = input.workflowId ?? workflow.id
  const y = createWorkflowYDoc()
  const existing = await repository.getSnapshot(workflowId)
  if (existing) {
    Y.applyUpdate(y.ydoc, existing.snapshotBin, 'test-existing-snapshot')
  } else {
    importWorkflowSnapshotToYDoc(y, { edges: [], nodes: workflow.nodes }, 'test-remote-snapshot')
  }
  const orderedNodeIds = new Set(y.nodeOrder.toArray())
  for (const node of input.nodes) {
    writeWorkflowNode(y.nodes, node)
    y.nodeFrames.set(node.id, {
      position: node.position,
      ...(node.width !== undefined ? { width: node.width } : {}),
      ...(node.height !== undefined ? { height: node.height } : {}),
      ...(node.parentId ? { parentId: node.parentId, extent: 'parent' } : {}),
    })
    if (!orderedNodeIds.has(node.id)) {
      y.nodeOrder.push([node.id])
      orderedNodeIds.add(node.id)
    }
  }
  await repository.saveSnapshot({
    snapshotBin: Y.encodeStateAsUpdate(y.ydoc),
    stateVector: Y.encodeStateVector(y.ydoc),
    version: input.version,
    workflowId,
  })
}

const createInitializedService = async (
  repository = new FakeWorkflowYjsRepository(),
): Promise<{ repository: FakeWorkflowYjsRepository; service: WorkflowYjsRoomService }> => {
  const service = new WorkflowYjsRoomService(repository)
  await service.initializeWorkflow(workflow, {
    edges: workflow.edges,
    nodes: workflow.nodes,
  })
  return { repository, service }
}

class ConflictingSnapshotRepository extends FakeWorkflowYjsRepository {
  conflictNextConditionalSave = false

  override async saveSnapshot(input: WorkflowYjsSnapshotRecord): Promise<boolean> {
    if (this.conflictNextConditionalSave && input.expectedVersion !== undefined) {
      this.conflictNextConditionalSave = false
      await saveRepositorySnapshot(this, {
        nodes: [
          {
            id: 'node_remote',
            type: 'text',
            position: { x: 800, y: 120 },
            data: { nodeType: 'text', title: 'Remote Text', config: { text: 'remote' } },
          },
        ],
        version: input.expectedVersion + 1,
        workflowId: input.workflowId,
      })
    }
    return super.saveSnapshot(input)
  }
}

describe('WorkflowYjsRoomService', () => {
  test('shutdown saves below-threshold updates, closes peers and restores them in a new service', async () => {
    const { repository, service } = await createInitializedService()
    const connection = new MockConnection()
    const disconnect = await service.connect({ connection, workflow })
    const client = createWorkflowYDoc()
    const initial = await repository.getSnapshot(workflow.id)
    Y.applyUpdate(client.ydoc, initial!.snapshotBin)
    const vector = Y.encodeStateVector(client.ydoc)
    client.nodeFrames.set('node_1', { position: { x: 412, y: 25 } })
    await service.handleMessage({ connection, workflow, canWrite: true, message: encodeClientUpdate(Y.encodeStateAsUpdate(client.ydoc, vector)) })
    expect(await repository.listUpdates(workflow.id)).toHaveLength(1)
    const close = service.close()
    expect(service.close()).toBe(close)
    await close
    disconnect() // A late close callback is harmless after destroying the room.
    expect(connection.closed).toBe(true)
    expect(await repository.listUpdates(workflow.id)).toHaveLength(0)
    const restarted = new WorkflowYjsRoomService(repository)
    try {
      expect((await restarted.snapshotForWorkflow(workflow)).nodes[0]?.position).toEqual({ x: 412, y: 25 })
      await expect(service.connect({ connection: new MockConnection(), workflow })).rejects.toThrow('restarting')
    } finally { client.ydoc.destroy(); await restarted.close() }
  })

  test('a failed shutdown compaction leaves durable updates available for restart', async () => {
    const { repository, service } = await createInitializedService()
    const connection = new MockConnection()
    await service.connect({ connection, workflow })
    const client = createWorkflowYDoc()
    Y.applyUpdate(client.ydoc, (await repository.getSnapshot(workflow.id))!.snapshotBin)
    const vector = Y.encodeStateVector(client.ydoc)
    client.nodeFrames.set('node_1', { position: { x: 99, y: 2 } })
    await service.handleMessage({ connection, workflow, canWrite: true, message: encodeClientUpdate(Y.encodeStateAsUpdate(client.ydoc, vector)) })
    const save = repository.saveSnapshot.bind(repository)
    repository.saveSnapshot = async () => { throw new Error('database unavailable during compaction') }
    await expect(service.close()).rejects.toThrow('could not be compacted')
    expect(connection.closed).toBe(true)
    expect(await repository.listUpdates(workflow.id)).toHaveLength(1)
    repository.saveSnapshot = save
    const restarted = new WorkflowYjsRoomService(repository)
    try { expect((await restarted.snapshotForWorkflow(workflow)).nodes[0]?.position.x).toBe(99) }
    finally { client.ydoc.destroy(); await restarted.close() }
  })

  test('reconnecting during idle compaction keeps the live room and its subscriptions', async () => {
    const repository = new FakeWorkflowYjsRepository()
    const service = new WorkflowYjsRoomService(repository, { info() {}, error() {} }, { roomIdleCleanupMs: 5 })
    await service.initializeWorkflow(workflow, { edges: workflow.edges, nodes: workflow.nodes })
    let saving!: () => void, release!: () => void, saved!: () => void
    const started = new Promise<void>(resolve => { saving = resolve })
    const pause = new Promise<void>(resolve => { release = resolve })
    const finished = new Promise<void>(resolve => { saved = resolve })
    const save = repository.saveSnapshot.bind(repository)
    repository.saveSnapshot = async input => { saving(); await pause; const result = await save(input); saved(); return result }
    const disconnect = await service.connect({ connection: new MockConnection(), workflow })
    disconnect()
    await started
    const peer = new MockConnection()
    const disconnectPeer = await service.connect({ connection: peer, workflow })
    release()
    await finished
    // Acquire the same room's lock after cleanup; a destroyed/recreated room would
    // no longer know this connection and would ignore its awareness message.
    await service.snapshotForWorkflow(workflow)
    const doc = new Y.Doc(), awareness = new awarenessProtocol.Awareness(doc)
    awareness.setLocalState({ user: { id: 'reconnected' } })
    try {
      const before = peer.received.length
      await service.handleMessage({ connection: peer, workflow, canWrite: true,
        message: encodeAwarenessUpdateMessage(awareness, [doc.clientID]) })
      expect(peer.received.length).toBeGreaterThan(before)
      expect(peer.closed).toBe(false)
    } finally { disconnectPeer(); awareness.destroy(); doc.destroy(); await service.close() }
  })

  test('a transient room load failure can be retried without restarting the service', async () => {
    const { repository, service } = await createInitializedService()
    const getSnapshot = repository.getSnapshot.bind(repository)
    repository.getSnapshot = async () => { throw new Error('temporary snapshot read failure') }
    await expect(service.connect({ connection: new MockConnection(), workflow })).rejects.toThrow('temporary')
    repository.getSnapshot = getSnapshot
    const peer = new MockConnection()
    await service.connect({ connection: peer, workflow })
    expect(peer.received.length).toBeGreaterThan(0)
    await service.close()
  })

  test('workflow yjs document preserves document references and canvas sections', () => {
    const y = createWorkflowYDoc()
    const documentRef: WorkflowCanvasNode = {
      id: 'document_ref_1',
      type: 'document_ref',
      position: { x: 40, y: 60 },
      data: {
        nodeType: 'document_ref',
        title: 'Episode script',
        config: {
          docType: 'episode_script',
          documentId: 'doc_episode_1',
          version: 7,
        },
      },
    }
    const sectionGroup: WorkflowCanvasNode = {
      id: 'section_group_1',
      type: 'node_group',
      position: { x: 120, y: 160 },
      data: {
        nodeType: 'node_group',
        title: 'Episode shots',
        config: {
          note: 'Generated shots',
          section: { episodeId: 'episode_1', kind: 'episode_shots' },
        },
      },
    }

    importWorkflowSnapshotToYDoc(y, { edges: [], nodes: [documentRef, sectionGroup] })

    const roundTrip = exportWorkflowSnapshotFromYDoc(y).nodes
    expect(roundTrip.find((node) => node.id === documentRef.id)?.data).toEqual(documentRef.data)
    expect(roundTrip.find((node) => node.id === sectionGroup.id)?.data).toEqual(sectionGroup.data)

    const updatedGroup: WorkflowCanvasNode = {
      ...sectionGroup,
      data: {
        nodeType: 'node_group',
        title: sectionGroup.data.title,
        config: { note: 'Updated without section' },
      },
    }
    writeWorkflowNode(y.nodes, updatedGroup)
    const cleared = readWorkflowNodeFromYjs(y.nodes.get(updatedGroup.id))
    expect(cleared?.data).toEqual(updatedGroup.data)
  })

  test('workflow yjs document preserves image asset bindings across server snapshots', () => {
    const y = createWorkflowYDoc()
    const assetBinding = {
      isPrimary: true,
      refKey: 'char_duobao',
      storyAssetId: 'story_asset_duobao',
      variantId: 'story_asset_variant_duobao_base',
    } as const
    const node: WorkflowCanvasNode = {
      id: 'asset_node_1',
      type: 'image_generation',
      position: { x: 10, y: 20 },
      data: {
        nodeType: 'image_generation',
        title: 'Asset reference',
        config: {
          assetBinding,
          task: {
            kind: 'image_generation',
            model: 'gemini-3.1-flash-image-preview',
            params: { aspectRatio: '1:1', count: 1, imageSize: '1K' },
            prompt: 'Character turnaround',
            provider: 'google',
          },
        },
        mediaSlots: {},
      },
    }

    importWorkflowSnapshotToYDoc(y, { edges: [], nodes: [node] })

    const roundTrip = exportWorkflowSnapshotFromYDoc(y).nodes[0]
    expect(roundTrip?.data.nodeType).toBe('image_generation')
    if (roundTrip?.data.nodeType === 'image_generation') {
      expect(roundTrip.data.config.assetBinding).toEqual(assetBinding)
      expect(roundTrip.data.config.task?.prompt).toBe('Character turnaround')
    }

    const rewritten = structuredClone(node)
    if (rewritten.data.nodeType !== 'image_generation') {
      throw new Error('Invalid test node.')
    }
    const { assetBinding: _assetBinding, ...configWithoutBinding } = rewritten.data.config
    rewritten.data.config = configWithoutBinding
    writeWorkflowNode(y.nodes, rewritten)

    const cleared = readWorkflowNodeFromYjs(y.nodes.get(node.id))
    expect(cleared?.data.nodeType).toBe('image_generation')
    if (cleared?.data.nodeType === 'image_generation') {
      expect(cleared.data.config.assetBinding).toBeUndefined()
      expect(cleared.data.config.task?.prompt).toBe('Character turnaround')
    }
  })

  test('syncs yjs updates between two workflow connections and persists updates', async () => {
    const { repository, service } = await createInitializedService()
    const first = new MockConnection()
    const second = new MockConnection()
    await service.connect({ connection: first, workflow })
    await service.connect({ connection: second, workflow })

    const firstDoc = new Y.Doc()
    readServerMessagesIntoDoc(firstDoc, first.received)
    await service.handleMessage({
      connection: first,
      message: binaryMessage(encodeClientSyncStep1(firstDoc)),
      workflow,
      canWrite: true,
    })
    readServerMessagesIntoDoc(firstDoc, first.received)

    const secondDoc = new Y.Doc()
    readServerMessagesIntoDoc(secondDoc, second.received)

    firstDoc.getMap('nodes').set('node_1', {
      ...workflow.nodes[0],
      position: { x: 120, y: 80 },
    })
    const update = Y.encodeStateAsUpdate(firstDoc)
    await service.handleMessage({
      connection: first,
      message: binaryMessage(encodeClientUpdate(update)),
      workflow,
      canWrite: true,
    })

    readServerMessagesIntoDoc(secondDoc, second.received)
    const syncedNode = secondDoc.getMap('nodes').get('node_1') as { position: { x: number; y: number } }
    expect(syncedNode.position).toEqual({ x: 120, y: 80 })
    expect(await repository.listUpdates(workflow.id)).toHaveLength(1)
  })

  test('preserves concurrent node frame changes when stale node data arrives', async () => {
    const { service } = await createInitializedService()
    const first = new MockConnection()
    await service.connect({ connection: first, workflow })

    const firstDoc = new Y.Doc()
    readServerMessagesIntoDoc(firstDoc, first.received)
    await service.handleMessage({
      connection: first,
      message: binaryMessage(encodeClientSyncStep1(firstDoc)),
      workflow,
      canWrite: true,
    })
    readServerMessagesIntoDoc(firstDoc, first.received)

    firstDoc.getMap('nodeFrames').set('node_1', { position: { x: 320, y: 240 } })
    await service.handleMessage({
      connection: first,
      message: binaryMessage(encodeClientUpdate(Y.encodeStateAsUpdate(firstDoc))),
      workflow,
      canWrite: true,
    })

    firstDoc.getMap('nodes').set('node_1', {
      ...workflow.nodes[0],
      data: { nodeType: 'text', title: 'Changed text', config: { text: 'updated' } },
    })
    await service.handleMessage({
      connection: first,
      message: binaryMessage(encodeClientUpdate(Y.encodeStateAsUpdate(firstDoc))),
      workflow,
      canWrite: true,
    })

    const snapshot = await service.snapshotForWorkflow(workflow)
    const node = snapshot.nodes[0] as { data: { title: string }; position: { x: number; y: number } }
    expect(node.data.title).toBe('Changed text')
    expect(node.position).toEqual({ x: 320, y: 240 })
  })

  test('restores a room from persisted yjs updates after service restart', async () => {
    const repository = new FakeWorkflowYjsRepository()
    const { service: firstService } = await createInitializedService(repository)
    const firstConnection = new MockConnection()
    await firstService.connect({ connection: firstConnection, workflow })

    const clientDoc = new Y.Doc()
    readServerMessagesIntoDoc(clientDoc, firstConnection.received)
    await firstService.handleMessage({
      connection: firstConnection,
      message: binaryMessage(encodeClientSyncStep1(clientDoc)),
      workflow,
      canWrite: true,
    })
    readServerMessagesIntoDoc(clientDoc, firstConnection.received)
    clientDoc.getMap('nodeFrames').set('node_1', { position: { x: 240, y: 160 } })
    await firstService.handleMessage({
      connection: firstConnection,
      message: binaryMessage(encodeClientUpdate(Y.encodeStateAsUpdate(clientDoc))),
      workflow,
      canWrite: true,
    })

    const restartedService = new WorkflowYjsRoomService(repository)
    const snapshot = await restartedService.snapshotForWorkflow(workflow)
    const restored = snapshot.nodes[0] as { position: { x: number; y: number } }
    expect(restored.position).toEqual({ x: 240, y: 160 })
  })

  test('refreshing a room broadcasts an externally committed canvas update to an open client', async () => {
    const { repository, service } = await createInitializedService()
    const connection = new MockConnection()
    await service.connect({ connection, workflow })
    const clientDoc = new Y.Doc()
    readServerMessagesIntoDoc(clientDoc, connection.received)
    await service.handleMessage({ connection, message: binaryMessage(encodeClientSyncStep1(clientDoc)), workflow, canWrite: true })
    readServerMessagesIntoDoc(clientDoc, connection.received)
    const server = createWorkflowYDoc()
    try {
      Y.applyUpdate(server.ydoc, (await repository.getSnapshot(workflow.id))!.snapshotBin)
      const vector = Y.encodeStateVector(server.ydoc)
      writeWorkflowNode(server.nodes, { ...workflow.nodes[0]!, data: { nodeType: 'text', title: 'Committed by server', config: { text: 'Server revision' } } })
      await repository.appendUpdate({ id: 'server-commit', workflowId: workflow.id, updateBin: Y.encodeStateAsUpdate(server.ydoc, vector) })
      await service.snapshotForWorkflow(workflow)
      expect(connection.received.length).toBeGreaterThan(0)
      readServerMessagesIntoDoc(clientDoc, connection.received)
      expect(readWorkflowNodeFromYjs(clientDoc.getMap('nodes').get('node_1'))?.data).toMatchObject({ title: 'Committed by server', config: { text: 'Server revision' } })
      await service.snapshotForWorkflow(workflow)
      expect(connection.received).toHaveLength(0)
    } finally { server.ydoc.destroy(); clientDoc.destroy() }
  })

  test('compacts loaded updates after service restart with a new snapshot version', async () => {
    const repository = new FakeWorkflowYjsRepository()
    const { service: firstService } = await createInitializedService(repository)
    const firstConnection = new MockConnection()
    await firstService.connect({ connection: firstConnection, workflow })

    const clientDoc = new Y.Doc()
    readServerMessagesIntoDoc(clientDoc, firstConnection.received)
    await firstService.handleMessage({
      connection: firstConnection,
      message: binaryMessage(encodeClientSyncStep1(clientDoc)),
      workflow,
      canWrite: true,
    })
    readServerMessagesIntoDoc(clientDoc, firstConnection.received)
    clientDoc.getMap('nodeFrames').set('node_1', { position: { x: 360, y: 260 } })
    await firstService.handleMessage({
      connection: firstConnection,
      message: binaryMessage(encodeClientUpdate(Y.encodeStateAsUpdate(clientDoc))),
      workflow,
      canWrite: true,
    })

    const restartedService = new WorkflowYjsRoomService(repository)
    const compacted = await restartedService.compactWorkflow(workflow, 'restart_compaction')
    const compactedNode = compacted.nodes[0] as { position: { x: number; y: number } }

    expect(compacted.version).toBe(workflow.version + 1)
    expect(compactedNode.position).toEqual({ x: 360, y: 260 })
    expect(await repository.listUpdates(workflow.id)).toHaveLength(0)
  })

  test('compacts the current server yjs graph into the persisted snapshot', async () => {
    const { repository, service } = await createInitializedService()
    const connection = new MockConnection()
    await service.connect({ connection, workflow })

    const clientDoc = new Y.Doc()
    readServerMessagesIntoDoc(clientDoc, connection.received)
    await service.handleMessage({
      connection,
      message: binaryMessage(encodeClientSyncStep1(clientDoc)),
      workflow,
      canWrite: true,
    })
    readServerMessagesIntoDoc(clientDoc, connection.received)
    clientDoc.getMap('nodeFrames').set('node_1', { position: { x: 410, y: 270 } })
    await service.handleMessage({
      connection,
      message: binaryMessage(encodeClientUpdate(Y.encodeStateAsUpdate(clientDoc))),
      workflow,
      canWrite: true,
    })

    const compacted = await service.compactWorkflow(workflow, 'test_compaction')
    const compactedNode = compacted.nodes[0] as { position: { x: number; y: number } }
    expect(compactedNode.position).toEqual({ x: 410, y: 270 })
    expect((await repository.getSnapshot(workflow.id))?.version).toBe(workflow.version + 1)
    expect(await repository.listUpdates(workflow.id)).toHaveLength(0)
  })

  test('rejects explicit compaction when another instance already advanced the snapshot', async () => {
    const { repository, service } = await createInitializedService()
    const connection = new MockConnection()
    await service.connect({ connection, workflow })

    const clientDoc = new Y.Doc()
    readServerMessagesIntoDoc(clientDoc, connection.received)
    await service.handleMessage({
      connection,
      message: binaryMessage(encodeClientSyncStep1(clientDoc)),
      workflow,
      canWrite: true,
    })
    readServerMessagesIntoDoc(clientDoc, connection.received)
    clientDoc.getMap('nodeFrames').set('node_1', { position: { x: 520, y: 310 } })
    await service.handleMessage({
      connection,
      message: binaryMessage(encodeClientUpdate(Y.encodeStateAsUpdate(clientDoc))),
      workflow,
      canWrite: true,
    })

    await saveRepositorySnapshot(repository, {
      nodes: [
        {
          id: 'node_remote',
          type: 'text',
          position: { x: 800, y: 120 },
          data: { nodeType: 'text', title: 'Remote Text', config: { text: 'remote' } },
        },
      ],
      version: workflow.version + 1,
    })

    await expect(service.compactWorkflow(workflow, 'stale_compaction')).rejects.toMatchObject({
      code: 'WORKFLOW_VERSION_CONFLICT',
      status: 409,
    })
    expect((await repository.getSnapshot(workflow.id))?.version).toBe(workflow.version + 1)
    expect(await repository.listUpdates(workflow.id)).toHaveLength(1)

    const snapshot = await service.snapshotForWorkflow({ ...workflow, version: workflow.version + 1 })
    const node = snapshot.nodes.find((item) => item.id === 'node_1') as
      | { position: { x: number; y: number } }
      | undefined
    expect(snapshot.version).toBe(workflow.version + 1)
    expect(snapshot.nodes.some((item) => item.id === 'node_remote')).toBe(true)
    expect(node?.position).toEqual({ x: 520, y: 310 })
  })

  test('keeps update logs when background threshold compaction loses a cross-instance race', async () => {
    const repository = new ConflictingSnapshotRepository()
    const { service } = await createInitializedService(repository)
    const connection = new MockConnection()
    await service.connect({ connection, workflow })

    const clientDoc = new Y.Doc()
    readServerMessagesIntoDoc(clientDoc, connection.received)
    await service.handleMessage({
      connection,
      message: binaryMessage(encodeClientSyncStep1(clientDoc)),
      workflow,
      canWrite: true,
    })
    readServerMessagesIntoDoc(clientDoc, connection.received)

    repository.conflictNextConditionalSave = true
    for (let index = 1; index <= 50; index += 1) {
      clientDoc.getMap('nodeFrames').set('node_1', { position: { x: index, y: 300 + index } })
      await service.handleMessage({
        connection,
        message: binaryMessage(encodeClientUpdate(Y.encodeStateAsUpdate(clientDoc))),
        workflow,
        canWrite: true,
      })
    }

    expect(connection.closed).toBe(false)
    expect((await repository.getSnapshot(workflow.id))?.version).toBe(workflow.version + 1)
    expect(await repository.listUpdates(workflow.id)).toHaveLength(50)

    const snapshot = await service.snapshotForWorkflow({ ...workflow, version: workflow.version + 1 })
    const movedNode = snapshot.nodes.find((node) => node.id === 'node_1') as
      | { position: { x: number; y: number } }
      | undefined
    expect(snapshot.nodes.some((node) => node.id === 'node_remote')).toBe(true)
    expect(movedNode?.position).toEqual({ x: 50, y: 350 })
  })

  test('returns persisted and active room snapshot versions', async () => {
    const { service } = await createInitializedService()
    expect(await service.getSnapshotVersion(workflow.id)).toBe(workflow.version)

    const connection = new MockConnection()
    await service.connect({ connection, workflow })
    const clientDoc = new Y.Doc()
    readServerMessagesIntoDoc(clientDoc, connection.received)
    await service.handleMessage({
      connection,
      message: binaryMessage(encodeClientSyncStep1(clientDoc)),
      workflow,
      canWrite: true,
    })
    readServerMessagesIntoDoc(clientDoc, connection.received)
    clientDoc.getMap('nodeFrames').set('node_1', { position: { x: 460, y: 280 } })
    await service.handleMessage({
      connection,
      message: binaryMessage(encodeClientUpdate(Y.encodeStateAsUpdate(clientDoc))),
      workflow,
      canWrite: true,
    })

    await service.compactWorkflow(workflow, 'version_lookup')
    expect(await service.getSnapshotVersion(workflow.id)).toBe(workflow.version + 1)
  })

  test('serializes compaction under the workflow lock', async () => {
    const { repository, service } = await createInitializedService()
    const connection = new MockConnection()
    await service.connect({ connection, workflow })

    const clientDoc = new Y.Doc()
    readServerMessagesIntoDoc(clientDoc, connection.received)
    await service.handleMessage({
      connection,
      message: binaryMessage(encodeClientSyncStep1(clientDoc)),
      workflow,
      canWrite: true,
    })
    readServerMessagesIntoDoc(clientDoc, connection.received)
    clientDoc.getMap('nodeFrames').set('node_1', { position: { x: 120, y: 220 } })
    await service.handleMessage({
      connection,
      message: binaryMessage(encodeClientUpdate(Y.encodeStateAsUpdate(clientDoc))),
      workflow,
      canWrite: true,
    })

    const persisted: Array<{ nodeX: number; snapshotVersion: number }> = []
    await Promise.all([
      service.compactWorkflow(workflow, 'first').then(async (snapshot) => {
        await Bun.sleep(25)
        const node = snapshot.nodes[0] as { position: { x: number } }
        persisted.push({ nodeX: node.position.x, snapshotVersion: (await repository.getSnapshot(workflow.id))?.version ?? 0 })
      }),
      service.compactWorkflow({ ...workflow, version: 2 }, 'second').then(async (snapshot) => {
        const node = snapshot.nodes[0] as { position: { x: number } }
        persisted.push({ nodeX: node.position.x, snapshotVersion: (await repository.getSnapshot(workflow.id))?.version ?? 0 })
      }),
    ])

    expect(persisted).toEqual([
      { nodeX: 120, snapshotVersion: 2 },
      { nodeX: 120, snapshotVersion: 2 },
    ])
  })

  test('isolates invalid persisted yjs updates during compaction validation', async () => {
    const { repository, service } = await createInitializedService()
    const connection = new MockConnection()
    await service.connect({ connection, workflow })

    const clientDoc = new Y.Doc()
    readServerMessagesIntoDoc(clientDoc, connection.received)
    await service.handleMessage({
      connection,
      message: binaryMessage(encodeClientSyncStep1(clientDoc)),
      workflow,
      canWrite: true,
    })
    readServerMessagesIntoDoc(clientDoc, connection.received)
    clientDoc.getMap('edges').set('edge_invalid', {
      id: 'edge_invalid',
      type: 'media',
      source: 'node_missing',
      target: 'node_1',
      data: {
        connection: {
          kind: 'media_link',
          targetSlot: 'inputImages',
          targetSlotItemId: 'slot_missing',
        },
      },
    })
    clientDoc.getArray<string>('edgeOrder').push(['edge_invalid'])

    await service.handleMessage({
      connection,
      message: binaryMessage(encodeClientUpdate(Y.encodeStateAsUpdate(clientDoc))),
      workflow,
      canWrite: true,
    })

    expect(await repository.listUpdates(workflow.id)).toHaveLength(1)

    const compacted = await service.compactWorkflow(workflow, 'invalid_graph')

    const snapshot = await service.snapshotForWorkflow(workflow)
    expect(compacted.edges).toHaveLength(0)
    expect(snapshot.edges).toHaveLength(0)
    expect((await repository.getSnapshot(workflow.id))?.version).toBe(workflow.version)
    expect(await repository.listUpdates(workflow.id)).toHaveLength(0)
  })

  test('does not broadcast an invalid update rejected by threshold compaction', async () => {
    const { repository, service } = await createInitializedService()
    const first = new MockConnection()
    const second = new MockConnection()
    await service.connect({ connection: first, workflow })
    await service.connect({ connection: second, workflow })

    const firstDoc = new Y.Doc()
    readServerMessagesIntoDoc(firstDoc, first.received)
    await service.handleMessage({
      connection: first,
      message: binaryMessage(encodeClientSyncStep1(firstDoc)),
      workflow,
      canWrite: true,
    })
    readServerMessagesIntoDoc(firstDoc, first.received)
    second.received = []

    for (let index = 1; index < 50; index += 1) {
      firstDoc.getMap('nodeFrames').set('node_1', { position: { x: index, y: index } })
      await service.handleMessage({
        connection: first,
        message: binaryMessage(encodeClientUpdate(Y.encodeStateAsUpdate(firstDoc))),
        workflow,
        canWrite: true,
      })
    }

    firstDoc.getMap('edges').set('edge_invalid', {
      id: 'edge_invalid',
      type: 'media',
      source: 'node_missing',
      target: 'node_1',
      data: {
        connection: {
          kind: 'media_link',
          targetSlot: 'inputImages',
          targetSlotItemId: 'slot_missing',
        },
      },
    })
    firstDoc.getArray<string>('edgeOrder').push(['edge_invalid'])
    await service.handleMessage({
      connection: first,
      message: binaryMessage(encodeClientUpdate(Y.encodeStateAsUpdate(firstDoc))),
      workflow,
      canWrite: true,
    })

    const secondDoc = new Y.Doc()
    readServerMessagesIntoDoc(secondDoc, second.received)
    expect(secondDoc.getMap('edges').has('edge_invalid')).toBe(false)
    expect(await repository.listUpdates(workflow.id)).toHaveLength(0)
    expect((await repository.getSnapshot(workflow.id))?.version).toBe(workflow.version + 1)
  })

  test('applies client yjs state update during compaction before websocket delivery', async () => {
    const { repository, service } = await createInitializedService()
    const connection = new MockConnection()
    await service.connect({ connection, workflow })

    const clientDoc = new Y.Doc()
    readServerMessagesIntoDoc(clientDoc, connection.received)
    await service.handleMessage({
      connection,
      message: binaryMessage(encodeClientSyncStep1(clientDoc)),
      workflow,
      canWrite: true,
    })
    readServerMessagesIntoDoc(clientDoc, connection.received)

    const newNode = {
      id: 'node_unsent',
      type: 'image_generation',
      position: { x: 300, y: 180 },
      width: 240,
      data: {
        nodeType: 'image_generation',
        title: 'Unsent Image',
        config: {
          task: {
            kind: 'image_generation',
            provider: 'dev',
            model: 'dev-image',
            prompt: 'new image',
            params: { count: 1, size: '1024x1024' },
          },
        },
        mediaSlots: {},
      },
    } satisfies Workflow['nodes'][number]
    clientDoc.transact(() => {
      clientDoc.getMap('nodes').set(newNode.id, newNode)
      clientDoc.getMap('nodeFrames').set(newNode.id, {
        position: newNode.position,
        width: newNode.width,
      })
      clientDoc.getArray<string>('nodeOrder').push([newNode.id])
    }, 'test-local-unsent')

    await service.handleMessage({
      connection,
      message: binaryMessage(encodeClientUpdate(Y.encodeStateAsUpdate(clientDoc))),
      workflow,
      canWrite: true,
    })
    const compacted = await service.compactWorkflow(workflow, 'unsent_update')

    expect(compacted.nodes.some((node) => node.id === newNode.id)).toBe(true)
    expect(await repository.listUpdates(workflow.id)).toHaveLength(0)
  })

  test('keeps an idle room available for immediate snapshot reloads', async () => {
    const { service } = await createInitializedService()
    const connection = new MockConnection()
    const cleanup = await service.connect({ connection, workflow })

    const clientDoc = new Y.Doc()
    readServerMessagesIntoDoc(clientDoc, connection.received)
    await service.handleMessage({
      connection,
      message: binaryMessage(encodeClientSyncStep1(clientDoc)),
      workflow,
      canWrite: true,
    })
    readServerMessagesIntoDoc(clientDoc, connection.received)
    clientDoc.getMap('nodeFrames').set('node_1', { position: { x: 180, y: 140 } })
    await service.handleMessage({
      connection,
      message: binaryMessage(encodeClientUpdate(Y.encodeStateAsUpdate(clientDoc))),
      workflow,
      canWrite: true,
    })

    cleanup()

    const snapshot = await service.snapshotForWorkflow(workflow)
    const restored = snapshot.nodes[0] as { position: { x: number; y: number } }
    expect(restored.position).toEqual({ x: 180, y: 140 })
    expect(snapshot.nodes).toHaveLength(1)
  })

  test('broadcasts awareness updates to peers', async () => {
    const { service } = await createInitializedService()
    const first = new MockConnection()
    const second = new MockConnection()
    await service.connect({ connection: first, workflow })
    await service.connect({ connection: second, workflow })
    first.received = []
    second.received = []

    const doc = new Y.Doc()
    const awareness = new awarenessProtocol.Awareness(doc)
    awareness.setLocalState({ user: { id: 'user_1', name: 'User 1', color: '#2563eb' } })
    await service.handleMessage({
      connection: first,
      message: binaryMessage(encodeAwarenessUpdateMessage(awareness, [doc.clientID])),
      workflow,
      canWrite: true,
    })

    expect(second.received.length).toBeGreaterThan(0)
    await service.handleMessage({ connection: second, message: binaryMessage(encodeAwarenessQuery()), workflow, canWrite: true })
    expect(second.received.length).toBeGreaterThan(1)
  })

  test('disconnect immediately removes only that tab, including after reconnecting with the same client ID', async () => {
    const { service } = await createInitializedService()
    const first = new MockConnection()
    const second = new MockConnection()
    const observer = new MockConnection()
    const disconnectFirst = await service.connect({ connection: first, workflow })
    const disconnectSecond = await service.connect({ connection: second, workflow })
    const disconnectObserver = await service.connect({ connection: observer, workflow })
    const firstDoc = new Y.Doc(), secondDoc = new Y.Doc(), observerDoc = new Y.Doc()
    const firstPresence = new awarenessProtocol.Awareness(firstDoc)
    const secondPresence = new awarenessProtocol.Awareness(secondDoc)
    const observerPresence = new awarenessProtocol.Awareness(observerDoc)
    observerPresence.setLocalState(null)
    const readPresence = () => {
      for (const message of observer.received.splice(0)) {
        const decoder = decoding.createDecoder(message)
        if (decoding.readVarUint(decoder) === messageAwareness) {
          awarenessProtocol.applyAwarenessUpdate(observerPresence, decoding.readVarUint8Array(decoder), 'server')
        }
      }
    }
    const publish = (connection: MockConnection, presence: awarenessProtocol.Awareness) => service.handleMessage({
      connection, message: encodeAwarenessUpdateMessage(presence, [presence.clientID]), workflow, canWrite: true,
    })
    try {
      firstPresence.setLocalState({ user: { id: 'same-user' }, cursor: { x: 10, y: 10 } })
      secondPresence.setLocalState({ user: { id: 'same-user' }, cursor: { x: 20, y: 20 } })
      await publish(first, firstPresence)
      await publish(second, secondPresence)
      readPresence()
      expect(observerPresence.getStates().size).toBe(2)
      disconnectFirst()
      readPresence()
      expect(observerPresence.getStates().has(firstDoc.clientID)).toBe(false)
      expect(observerPresence.getStates().has(secondDoc.clientID)).toBe(true)
      firstPresence.setLocalStateField('cursor', { x: 30, y: 30 })
      await publish(first, firstPresence) // Late messages on the closed socket cannot restore it.
      readPresence()
      expect(observerPresence.getStates().has(firstDoc.clientID)).toBe(false)
      const reconnected = new MockConnection()
      const disconnectReconnected = await service.connect({ connection: reconnected, workflow })
      await publish(reconnected, firstPresence)
      readPresence()
      expect(observerPresence.getStates().has(firstDoc.clientID)).toBe(true)
      disconnectReconnected()
      readPresence()
      expect(observerPresence.getStates().has(firstDoc.clientID)).toBe(false)
      disconnectSecond()
      readPresence()
      expect(observerPresence.getStates().size).toBe(0)
    } finally {
      disconnectFirst(); disconnectSecond(); disconnectObserver()
      firstPresence.destroy(); secondPresence.destroy(); observerPresence.destroy()
      firstDoc.destroy(); secondDoc.destroy(); observerDoc.destroy()
    }
  })
})

describe('WorkflowYjsRoomService across replicas', () => {
  const settle = () => new Promise(resolve => setTimeout(resolve, 10))
  const createReplicas = async () => {
    const repository = new FakeWorkflowYjsRepository(), hub = new InMemoryRealtimeHub()
    const relayA = hub.create(), relayB = hub.create()
    const a = new WorkflowYjsRoomService(repository, undefined, { relay: relayA })
    const b = new WorkflowYjsRoomService(repository, undefined, { relay: relayB })
    await a.initializeWorkflow(workflow, { edges: workflow.edges, nodes: workflow.nodes })
    const onA = new MockConnection(), onB = new MockConnection()
    await a.connect({ connection: onA, workflow })
    await b.connect({ connection: onB, workflow })
    return { a, b, hub, onA, onB, relayA, relayB, repository }
  }

  test('an edit on one replica reaches a socket on another and is persisted once', async () => {
    const { a, onA, onB, repository } = await createReplicas()
    const editor = new Y.Doc(), viewer = new Y.Doc()
    readServerMessagesIntoDoc(editor, onA.received)
    readServerMessagesIntoDoc(viewer, onB.received)
    editor.getMap('nodes').set('node_1', { ...workflow.nodes[0], position: { x: 300, y: 40 } })
    await a.handleMessage({ connection: onA, message: binaryMessage(encodeClientUpdate(Y.encodeStateAsUpdate(editor))), workflow, canWrite: true })
    await settle()
    readServerMessagesIntoDoc(viewer, onB.received)
    expect((viewer.getMap('nodes').get('node_1') as { position: unknown }).position).toEqual({ x: 300, y: 40 })
    expect(await repository.listUpdates(workflow.id)).toHaveLength(1)
  })

  test('cursors cross replicas and disappear when their socket closes', async () => {
    const { a, b, onA, onB } = await createReplicas()
    const disconnect = await a.connect({ connection: new MockConnection(), workflow })
    const tab = new Y.Doc(), awareness = new awarenessProtocol.Awareness(tab)
    awareness.setLocalState({ user: { id: 'user_1', name: 'User 1', color: '#2563eb' } })
    const presenter = new MockConnection()
    const leave = await a.connect({ connection: presenter, workflow })
    await a.handleMessage({ connection: presenter, message: binaryMessage(encodeAwarenessUpdateMessage(awareness, [tab.clientID])), workflow, canWrite: true })
    onB.received = []
    await b.handleMessage({ connection: onB, message: binaryMessage(encodeAwarenessQuery()), workflow, canWrite: true })
    const peers = new awarenessProtocol.Awareness(new Y.Doc())
    for (const message of onB.received) {
      const decoder = decoding.createDecoder(message)
      if (decoding.readVarUint(decoder) === messageAwareness) awarenessProtocol.applyAwarenessUpdate(peers, decoding.readVarUint8Array(decoder), 'test')
    }
    expect(peers.getStates().get(tab.clientID)).toMatchObject({ user: { id: 'user_1' } })
    leave()
    await settle()
    onB.received = []
    await b.handleMessage({ connection: onB, message: binaryMessage(encodeAwarenessQuery()), workflow, canWrite: true })
    const after = new awarenessProtocol.Awareness(new Y.Doc())
    for (const message of onB.received) {
      const decoder = decoding.createDecoder(message)
      if (decoding.readVarUint(decoder) === messageAwareness) awarenessProtocol.applyAwarenessUpdate(after, decoding.readVarUint8Array(decoder), 'test')
    }
    expect(after.getStates().has(tab.clientID)).toBe(false)
    disconnect()
    void onA
  })

  test('a peer compaction merges into the room without dropping its cursors', async () => {
    const { a, b, onA, onB } = await createReplicas()
    const editor = new Y.Doc()
    readServerMessagesIntoDoc(editor, onA.received)
    await a.handleMessage({ connection: onA, message: binaryMessage(encodeClientSyncStep1(editor)), workflow, canWrite: true })
    readServerMessagesIntoDoc(editor, onA.received)
    editor.getMap('nodeFrames').set('node_1', { position: { x: 9, y: 9 } })
    await a.handleMessage({ connection: onA, message: binaryMessage(encodeClientUpdate(Y.encodeStateAsUpdate(editor))), workflow, canWrite: true })
    const tab = new Y.Doc(), awareness = new awarenessProtocol.Awareness(tab)
    awareness.setLocalState({ user: { id: 'user_2', name: 'User 2', color: '#16a34a' } })
    await b.handleMessage({ connection: onB, message: binaryMessage(encodeAwarenessUpdateMessage(awareness, [tab.clientID])), workflow, canWrite: true })
    await settle()
    const compacted = await a.compactWorkflow(workflow, 'test_compaction')
    await settle()
    expect(await b.getSnapshotVersion(workflow.id)).toBe(compacted.version)
    const snapshot = await b.snapshotForWorkflow(workflow)
    expect(snapshot.nodes.find(node => node.id === 'node_1')?.position).toEqual({ x: 9, y: 9 })
    onB.received = []
    await b.handleMessage({ connection: onB, message: binaryMessage(encodeAwarenessQuery()), workflow, canWrite: true })
    const peers = new awarenessProtocol.Awareness(new Y.Doc())
    for (const message of onB.received) {
      const decoder = decoding.createDecoder(message)
      if (decoding.readVarUint(decoder) === messageAwareness) awarenessProtocol.applyAwarenessUpdate(peers, decoding.readVarUint8Array(decoder), 'test')
    }
    expect(peers.getStates().get(tab.clientID)).toMatchObject({ user: { id: 'user_2' } })
  })

  test('an update committed outside any room reaches sockets on every replica', async () => {
    const { a, b, onB, repository } = await createReplicas()
    const viewer = new Y.Doc()
    readServerMessagesIntoDoc(viewer, onB.received)
    await b.handleMessage({ connection: onB, message: binaryMessage(encodeClientSyncStep1(viewer)), workflow, canWrite: true })
    readServerMessagesIntoDoc(viewer, onB.received)
    // A chat run on replica A commits video nodes straight to persistence, then refreshes its room.
    const server = createWorkflowYDoc()
    Y.applyUpdate(server.ydoc, (await repository.getSnapshot(workflow.id))!.snapshotBin)
    const vector = Y.encodeStateVector(server.ydoc)
    writeWorkflowNode(server.nodes, { ...workflow.nodes[0]!, data: { nodeType: 'text', title: 'Committed by a run', config: { text: 'Run revision' } } })
    await repository.appendUpdate({ id: 'run_commit', updateBin: Y.encodeStateAsUpdate(server.ydoc, vector), workflowId: workflow.id })
    server.ydoc.destroy()
    await a.snapshotForWorkflow(workflow)
    await settle()
    readServerMessagesIntoDoc(viewer, onB.received)
    expect(readWorkflowNodeFromYjs(viewer.getMap('nodes').get('node_1'))?.data).toMatchObject({ title: 'Committed by a run' })
    expect(await repository.listUpdates(workflow.id)).toHaveLength(1)
    await a.close(); await b.close()
  })

  test('after a lost subscription a replica catches up from persistence', async () => {
    const { b, hub, onB, relayA, repository } = await createReplicas()
    const viewer = new Y.Doc()
    readServerMessagesIntoDoc(viewer, onB.received)
    await b.handleMessage({ connection: onB, message: binaryMessage(encodeClientSyncStep1(viewer)), workflow, canWrite: true })
    readServerMessagesIntoDoc(viewer, onB.received)
    // A peer persisted an update whose relay message was lost.
    const peer = createWorkflowYDoc()
    Y.applyUpdate(peer.ydoc, (await repository.getSnapshot(workflow.id))!.snapshotBin)
    peer.ydoc.getMap('nodes').set('node_1', { ...workflow.nodes[0], position: { x: 77, y: 7 } })
    await repository.appendUpdate({ id: 'lost_update', updateBin: Y.encodeStateAsUpdate(peer.ydoc), workflowId: workflow.id })
    void relayA
    hub.reconnectAll()
    await settle()
    readServerMessagesIntoDoc(viewer, onB.received)
    expect((viewer.getMap('nodes').get('node_1') as { position: unknown }).position).toEqual({ x: 77, y: 7 })
    await b.close()
  })
})
