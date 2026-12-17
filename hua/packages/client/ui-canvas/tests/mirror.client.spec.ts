import { expect, it, onTestFinished } from 'vitest'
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
  const meta = host.getMap<unknown>('meta')
  const attributions = new Y.Map<unknown>()
  meta.set('nodeAttributions', attributions)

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
