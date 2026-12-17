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
