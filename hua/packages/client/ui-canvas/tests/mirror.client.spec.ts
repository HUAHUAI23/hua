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
