import { expect, test } from 'bun:test'
import * as Y from 'yjs'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { createWorkflowYDoc, exportWorkflowSnapshotFromYDoc, importWorkflowSnapshotToYDoc, writeWorkflowNode } from './workflow-yjs-document'

test('shot group and video bindings survive persistence and synchronization to a fresh room', () => {
  const origin = { kind: 'shot' as const, documentId: 'storyboard', shotId: 'sh_test' }
  const shotBindings = { 'storyboard:sh_test': { video: 'video', group: 'group' } }
  const nodes: WorkflowCanvasNode[] = [
    { id: 'group', type: 'flow_group', position: { x: 100, y: 200 }, data: { nodeType: 'flow_group', title: 'Shot', config: { origin } } },
    { id: 'video', type: 'video_generation', parentId: 'group', position: { x: 32, y: 64 }, data: {
      nodeType: 'video_generation', title: 'Video', config: { origin, planItemRef: { identityKey: 'shot:storyboard:sh_test', planId: 'plan' }, task: { kind: 'video_generation', provider: 'dev', model: 'dev-video', prompt: 'Manual prompt', params: {} } },
    } },
  ]
  const source = createWorkflowYDoc()
  const target = createWorkflowYDoc()
  try {
    importWorkflowSnapshotToYDoc(source, { nodes, edges: [], shotBindings })
    Y.applyUpdate(target.ydoc, Y.encodeStateAsUpdate(source.ydoc))
    const snapshot = exportWorkflowSnapshotFromYDoc(target)
    expect(snapshot.nodes.map((node) => node.data.config)).toEqual(nodes.map((node) => node.data.config))
    expect(snapshot.shotBindings).toEqual(shotBindings)
    importWorkflowSnapshotToYDoc(target, snapshot)
    expect(exportWorkflowSnapshotFromYDoc(target).nodes.map((node) => node.data.config)).toEqual(nodes.map((node) => node.data.config))
    expect(exportWorkflowSnapshotFromYDoc(target).shotBindings).toEqual(shotBindings)
    // A binding whose video was deleted is stored but read as unbound.
    target.ydoc.transact(() => { target.nodes.delete('video'); target.nodeFrames.delete('video') })
    expect(exportWorkflowSnapshotFromYDoc(target).shotBindings).toEqual({})
    expect(target.shotBindings.get('storyboard:sh_test')).toEqual(shotBindings['storyboard:sh_test'])
  } finally {
    source.ydoc.destroy()
    target.ydoc.destroy()
  }
})


test('asset execution group identity survives server persistence and a fresh collaboration room', () => {
  const nodes: WorkflowCanvasNode[] = [
    { id: 'asset-group', type: 'flow_group', position: { x: 0, y: 0 }, data: { nodeType: 'flow_group', title: '资产链', config: { assetIds: ['hero', 'school'] } } },
    { id: 'image', type: 'image_generation', parentId: 'asset-group', position: { x: 32, y: 64 }, data: {
      nodeType: 'image_generation', title: 'Image', config: { planItemRef: { identityKey: 'asset_variant:hero-base', planId: 'plan', storyAssetId: 'hero' } },
    } },
  ]
  const source = createWorkflowYDoc(), target = createWorkflowYDoc()
  try {
    importWorkflowSnapshotToYDoc(source, { nodes, edges: [] })
    Y.applyUpdate(target.ydoc, Y.encodeStateAsUpdate(source.ydoc))
    expect(exportWorkflowSnapshotFromYDoc(target).nodes.map(node => node.data.config)).toEqual(nodes.map(node => node.data.config))
  } finally { source.ydoc.destroy(); target.ydoc.destroy() }
})

test('two writers replacing the same slot list at once leave each reference once', () => {
  const slot = (index: number) => ({ id: `slot_${index}`, slot: 'referenceImages' as const, order: index, required: true,
    source: { type: 'media_object' as const, mediaObjectId: `media_${index}` } })
  const video = (count: number, prompt: string): WorkflowCanvasNode => ({ id: 'video', type: 'video_generation', position: { x: 0, y: 0 }, data: {
    nodeType: 'video_generation', title: 'Video', config: { task: { kind: 'video_generation', provider: 'dev', model: 'dev-video', prompt, params: {} } },
    mediaSlots: { referenceImages: Array.from({ length: count }, (_, index) => slot(index)) },
  } })
  const base = createWorkflowYDoc(), first = createWorkflowYDoc(), second = createWorkflowYDoc()
  try {
    importWorkflowSnapshotToYDoc(base, { nodes: [video(1, 'a')], edges: [] })
    const start = Y.encodeStateAsUpdate(base.ydoc)
    Y.applyUpdate(first.ydoc, start)
    Y.applyUpdate(second.ydoc, start)
    // Both read the same canvas and write the same next list, neither seeing the other.
    first.ydoc.transact(() => writeWorkflowNode(first.nodes, video(3, 'b')))
    second.ydoc.transact(() => writeWorkflowNode(second.nodes, video(3, 'b')))
    Y.applyUpdate(base.ydoc, Y.encodeStateAsUpdate(first.ydoc))
    Y.applyUpdate(base.ydoc, Y.encodeStateAsUpdate(second.ydoc))
    const stored = (((base.nodes.get('video') as Y.Map<unknown>).get('data') as Y.Map<unknown>).get('mediaSlots') as Y.Map<Y.Array<unknown>>).get('referenceImages')!
    expect(stored.length).toBe(6)
    const merged = exportWorkflowSnapshotFromYDoc(base).nodes[0]!
    expect(merged.data.nodeType === 'video_generation' ? merged.data.mediaSlots?.referenceImages?.map(item => item.id) : undefined)
      .toEqual(['slot_0', 'slot_1', 'slot_2'])
    // An unchanged list is left alone: rewriting the node keeps the very same list items.
    const list = () => (((first.nodes.get('video') as Y.Map<unknown>).get('data') as Y.Map<unknown>).get('mediaSlots') as Y.Map<Y.Array<unknown>>).get('referenceImages')!
    const itemClock = () => (list() as unknown as { _start: { id: { clock: number } } })._start.id.clock
    const before = itemClock()
    first.ydoc.transact(() => writeWorkflowNode(first.nodes, video(3, 'b')))
    expect(list().length).toBe(3)
    expect(itemClock()).toBe(before)
  } finally { base.ydoc.destroy(); first.ydoc.destroy(); second.ydoc.destroy() }
})
