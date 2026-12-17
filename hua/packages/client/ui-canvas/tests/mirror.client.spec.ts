import { expect, it, onTestFinished, vi } from 'vitest'
import * as Y from 'yjs'
import { newNodeId } from '@hua/ids'
import { Mirror } from '../src/client/mirror.ts'

it('keeps unchanged cards and recovers missing sequences from a differential snapshot', () => {
  const host = new Y.Doc()
  const mirror = new Mirror()
  onTestFinished(() => { host.destroy(); mirror.dispose() })
  const frames = host.getMap<Y.Map<unknown>>('nodeFrames')
  const ids = [newNodeId(), newNodeId()]
  for (const id of ids) {
    const node = new Y.Map<unknown>()
    host.getMap('nodes').set(id, node)
    node.set('id', id)
    node.set('createdBy', 'person')
    const data = new Y.Map<unknown>()
    node.set('data', data)
    data.set('nodeType', 'text')
    data.set('title', 'Scene')
    data.set('text', new Y.Text('Morning'))
    const frame = new Y.Map<unknown>()
    frames.set(id, frame)
    frame.set('position', { x: 0, y: 0 })
  }
  const before = mirror.receive({ seq: 1, update: Y.encodeStateAsUpdate(host) }, true)
  const first = before.nodes[0]!
  frames.get(first.id)!.set('position', { x: 90, y: 10 })
  const update = Y.encodeStateAsUpdate(host, Buffer.from(mirror.vector(), 'base64'))
  expect(() => mirror.receive({ seq: 3, update })).toThrow()
  const after = mirror.receive({ seq: 3, update }, true)
  expect(after.nodes[0]?.position).toEqual({ x: 90, y: 10 })
  expect(after.nodes[1]).toBe(before.nodes[1])
})

it('tracks agent and plan attribution across live updates and snapshots while leaving person nodes unattributed', () => {
  const host = new Y.Doc()
  const mirror = new Mirror()
  onTestFinished(() => { host.destroy(); mirror.dispose() })
  const nodes = host.getMap<Y.Map<unknown>>('nodes')
  const frames = host.getMap<Y.Map<unknown>>('nodeFrames')

  const writeNode = (id: string, createdBy: 'person' | 'agent' | 'plan', title: string, text: string) => {
    const node = new Y.Map<unknown>()
    nodes.set(id, node)
    node.set('id', id)
    node.set('createdBy', createdBy)
    const data = new Y.Map<unknown>()
    node.set('data', data)
    data.set('nodeType', 'text')
    data.set('title', title)
    data.set('text', new Y.Text(text))
    const frame = new Y.Map<unknown>()
    frames.set(id, frame)
    frame.set('position', { x: 0, y: 0 })
  }

  const personId = newNodeId()
  const snapshotAgentId = newNodeId()
  writeNode(personId, 'person', 'Draft', 'Human note')
  writeNode(snapshotAgentId, 'agent', 'Existing', 'Prior agent note')
  const initial = mirror.receive({ seq: 1, update: Y.encodeStateAsUpdate(host) }, true)
  expect(initial.nodes.find(n => n.id === personId)?.data.attribution).toBeUndefined()
  expect(initial.nodes.find(n => n.id === snapshotAgentId)?.data.attribution).toEqual({
    author: 'agent', action: 'created', seq: 1,
  })

  // Agent modifies the person-created node
  const v1 = Y.encodeStateVector(host)
  const personData = nodes.get(personId)!.get('data') as Y.Map<unknown>
  personData.set('title', 'Refined by Agent')
  const agentUpdate = Y.encodeStateAsUpdate(host, v1)
  const afterAgent = mirror.receive({
    seq: 2,
    update: agentUpdate,
    origin: { author: 'agent', sessionId: 'sess-1', callId: 'call-9' },
  })
  expect(afterAgent.changedNodeIds).toEqual([personId])
  expect(afterAgent.origin).toEqual({ author: 'agent', sessionId: 'sess-1', callId: 'call-9' })
  expect(afterAgent.nodes.find(n => n.id === personId)?.data.attribution).toEqual({
    author: 'agent', action: 'modified', seq: 2, sessionId: 'sess-1', callId: 'call-9',
  })

  // Plan creates a new node
  const v2 = Y.encodeStateVector(host)
  const planId = newNodeId()
  writeNode(planId, 'plan', 'Shot 1', 'Opening scene')
  const planUpdate = Y.encodeStateAsUpdate(host, v2)
  const afterPlan = mirror.receive({
    seq: 3,
    update: planUpdate,
    origin: { author: 'plan', planRunId: 'plan-42' },
  })
  expect(afterPlan.changedNodeIds).toEqual([planId])
  expect(afterPlan.nodes.find(n => n.id === planId)?.data.attribution).toEqual({
    author: 'plan', action: 'created', seq: 3, planRunId: 'plan-42',
  })
})

it('restores persisted node attributions from a reopened Yjs snapshot without origin metadata', () => {
  const host = new Y.Doc()
  const reopened = new Mirror()
  onTestFinished(() => { host.destroy(); reopened.dispose() })

  const nodes = host.getMap<Y.Map<unknown>>('nodes')
  const frames = host.getMap<Y.Map<unknown>>('nodeFrames')
  const attributions = host.getMap<unknown>('nodeAttributions')

  const writeNode = (id: string, createdBy: 'person' | 'agent' | 'plan', title: string) => {
    const node = new Y.Map<unknown>()
    nodes.set(id, node)
    node.set('id', id)
    node.set('createdBy', createdBy)
    const data = new Y.Map<unknown>()
    node.set('data', data)
    data.set('nodeType', 'text')
    data.set('title', title)
    data.set('text', new Y.Text('Body'))
    const frame = new Y.Map<unknown>()
    frames.set(id, frame)
    frame.set('position', { x: 0, y: 0 })
  }

  const personModifiedId = newNodeId()
  const agentCreatedId = newNodeId()
  const planCreatedId = newNodeId()
  writeNode(personModifiedId, 'person', 'Human node refined by Agent')
  writeNode(agentCreatedId, 'agent', 'Agent created node')
  writeNode(planCreatedId, 'plan', 'Plan created node')

  attributions.set(personModifiedId, {
    author: 'agent', action: 'modified', seq: 2, sessionId: 'sess-reopen', callId: 'call-mod-1',
  })
  attributions.set(agentCreatedId, {
    author: 'agent', action: 'created', seq: 3, sessionId: 'sess-reopen', callId: 'call-add-2',
  })
  attributions.set(planCreatedId, {
    author: 'plan', action: 'created', seq: 4, planRunId: 'plan-run-9',
  })

  const snapshot = reopened.receive({ seq: 4, update: Y.encodeStateAsUpdate(host) }, true)
  expect(snapshot.snapshot).toBe(true)
  expect(snapshot.nodes.find(n => n.id === personModifiedId)?.data.attribution).toEqual({
    author: 'agent', action: 'modified', seq: 2, sessionId: 'sess-reopen', callId: 'call-mod-1',
  })
  expect(snapshot.nodes.find(n => n.id === agentCreatedId)?.data.attribution).toEqual({
    author: 'agent', action: 'created', seq: 3, sessionId: 'sess-reopen', callId: 'call-add-2',
  })
  expect(snapshot.nodes.find(n => n.id === planCreatedId)?.data.attribution).toEqual({
    author: 'plan', action: 'created', seq: 4, planRunId: 'plan-run-9',
  })
})

it('keeps attribution consistent between live mirror and reopened snapshot after undoing agent calls', () => {
  const host = new Y.Doc()
  const live = new Mirror()
  const reopenedAfterFirstUndo = new Mirror()
  const reopenedAfterModifyUndo = new Mirror()
  onTestFinished(() => {
    host.destroy()
    live.dispose()
    reopenedAfterFirstUndo.dispose()
    reopenedAfterModifyUndo.dispose()
  })

  const nodes = host.getMap<Y.Map<unknown>>('nodes')
  const frames = host.getMap<Y.Map<unknown>>('nodeFrames')
  const attributions = host.getMap<unknown>('nodeAttributions')
  const originA = { author: 'agent' as const, sessionId: 'sess-undo', callId: 'call-A' }
  const originB = { author: 'agent' as const, sessionId: 'sess-undo', callId: 'call-B' }
  const undoA = new Y.UndoManager(host, { trackedOrigins: new Set([originA]), captureTimeout: 0 })
  const undoB = new Y.UndoManager(host, { trackedOrigins: new Set([originB]), captureTimeout: 0 })
  onTestFinished(() => { undoA.destroy(); undoB.destroy() })

  const writeNode = (id: string, createdBy: 'person' | 'agent', title: string) => {
    const node = new Y.Map<unknown>()
    nodes.set(id, node)
    node.set('id', id)
    node.set('createdBy', createdBy)
    const data = new Y.Map<unknown>()
    node.set('data', data)
    data.set('nodeType', 'text')
    data.set('title', title)
    data.set('text', new Y.Text('Body'))
    const frame = new Y.Map<unknown>()
    frames.set(id, frame)
    frame.set('position', { x: 0, y: 0 })
  }

  // Case 1: Person creates P, call A adds node A, call B modifies P, then undo A -> B's attribution remains
  const personId = newNodeId()
  const agentNodeId = newNodeId()
  host.transact(() => { writeNode(personId, 'person', 'Human Title') }, 'person-1')
  live.receive({ seq: 1, update: Y.encodeStateAsUpdate(host) }, true)

  const v1 = Y.encodeStateVector(host)
  host.transact(() => {
    writeNode(agentNodeId, 'agent', 'Created by A')
    attributions.set(agentNodeId, { author: 'agent', action: 'created', seq: 2, sessionId: 'sess-undo', callId: 'call-A' })
  }, originA)
  live.receive({ seq: 2, update: Y.encodeStateAsUpdate(host, v1), origin: originA })

  const v2 = Y.encodeStateVector(host)
  host.transact(() => {
    (nodes.get(personId)!.get('data') as Y.Map<unknown>).set('title', 'Modified by B')
    attributions.set(personId, { author: 'agent', action: 'modified', seq: 3, sessionId: 'sess-undo', callId: 'call-B' })
  }, originB)
  const afterB = live.receive({ seq: 3, update: Y.encodeStateAsUpdate(host, v2), origin: originB })
  expect(afterB.highlightedNodeIds).toEqual([personId])
  expect(afterB.nodes.find(n => n.id === personId)?.data.attribution?.callId).toBe('call-B')

  const v3 = Y.encodeStateVector(host)
  undoA.undo()
  const afterUndoA = live.receive({ seq: 4, update: Y.encodeStateAsUpdate(host, v3), origin: originA })
  expect(afterUndoA.nodes.find(n => n.id === agentNodeId)).toBeUndefined()
  expect(afterUndoA.nodes.find(n => n.id === personId)?.data.title).toBe('Modified by B')
  expect(afterUndoA.nodes.find(n => n.id === personId)?.data.attribution).toEqual({
    author: 'agent', action: 'modified', seq: 3, sessionId: 'sess-undo', callId: 'call-B',
  })
  expect(afterUndoA.highlightedNodeIds).toEqual([])

  const reopened1 = reopenedAfterFirstUndo.receive({ seq: 4, update: Y.encodeStateAsUpdate(host) }, true)
  expect(reopened1.nodes.find(n => n.id === personId)?.data.attribution).toEqual({
    author: 'agent', action: 'modified', seq: 3, sessionId: 'sess-undo', callId: 'call-B',
  })

  // Case 2: Undo call B -> live mirror reverts title AND clears attribution without re-highlighting
  const v4 = Y.encodeStateVector(host)
  undoB.undo()
  const afterUndoB = live.receive({ seq: 5, update: Y.encodeStateAsUpdate(host, v4), origin: originB })
  expect(afterUndoB.nodes.find(n => n.id === personId)?.data.title).toBe('Human Title')
  expect(afterUndoB.nodes.find(n => n.id === personId)?.data.attribution).toBeUndefined()
  expect(afterUndoB.highlightedNodeIds).toEqual([])

  const reopened2 = reopenedAfterModifyUndo.receive({ seq: 5, update: Y.encodeStateAsUpdate(host) }, true)
  expect(reopened2.nodes.find(n => n.id === personId)?.data.title).toBe('Human Title')
  expect(reopened2.nodes.find(n => n.id === personId)?.data.attribution).toBeUndefined()
})

it('projects video_generation nodes and notifies only subscribed node IDs', () => {
  const host = new Y.Doc()
  const mirror = new Mirror(type => type === 'video_generation' ? { w: 320, h: 280 } : undefined)
  onTestFinished(() => { host.destroy(); mirror.dispose() })
  const videoId = newNodeId()
  const otherId = newNodeId()

  for (const id of [videoId, otherId]) {
    const node = new Y.Map<unknown>()
    host.getMap('nodes').set(id, node)
    node.set('id', id)
    node.set('createdBy', id === videoId ? 'agent' : 'person')
    const data = new Y.Map<unknown>()
    node.set('data', data)
    data.set('nodeType', 'video_generation')
    data.set('title', id === videoId ? 'Shot A' : 'Shot B')
    data.set('prompt', new Y.Text('Initial'))
    data.set('params', { duration: 5 })
    data.set('mediaSlots', {})
    data.set('mediaView', { versions: [] })
    const frame = new Y.Map<unknown>()
    host.getMap('nodeFrames').set(id, frame)
    frame.set('position', { x: 10, y: 20 })
  }

  const graph = mirror.receive({ seq: 1, update: Y.encodeStateAsUpdate(host) }, true)
  expect(graph.nodes[0]).toMatchObject({ id: videoId, type: 'video_generation', width: 320, height: 280 })

  const videoListener = vi.fn()
  const otherListener = vi.fn()
  const unsubVideo = mirror.subscribeNode(videoId, videoListener)
  const unsubOther = mirror.subscribeNode(otherId, otherListener)

  const videoData = (host.getMap('nodes').get(videoId) as Y.Map<unknown>).get('data') as Y.Map<unknown>
  videoData.set('title', 'Shot A revised')
  const delta = Y.encodeStateAsUpdate(host, Buffer.from(mirror.vector(), 'base64'))
  mirror.receive({ seq: 2, update: delta })

  expect(videoListener).toHaveBeenCalledTimes(1)
  expect(otherListener).not.toHaveBeenCalled()
  expect(mirror.getNode(videoId)?.data.title).toBe('Shot A revised')

  unsubVideo()
  unsubOther()
})
