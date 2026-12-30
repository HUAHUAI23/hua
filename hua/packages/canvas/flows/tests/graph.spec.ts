import { ScriptIdSchema, type CanvasNode } from '@hua/contracts'
import { newCanvasId, newEdgeId, newGenTaskId, newMediaObjectId, newNodeId, newSlotItemId, uuidv7, type NodeId } from '@hua/ids'
import { expect, it } from 'vitest'
import { dependencyLookup } from '../src/dependencies.ts'
import { planGroup } from '../src/graph.ts'

const groupId = newNodeId()
const group: CanvasNode = {
  id: groupId, createdBy: 'person', frame: { position: { x: 0, y: 0 } },
  data: { nodeType: 'node_group', title: 'Group' },
}
function member(): CanvasNode {
  return {
    ...group, id: newNodeId(), frame: { ...group.frame, parentId: groupId },
    data: { nodeType: 'video_generation', title: 'Shot', prompt: '', params: {}, mediaSlots: {}, mediaView: { versions: [] } },
  }
}
const a = member()
const b = member()
const c = member()
const outside = { ...member(), frame: group.frame }
const generated: CanvasNode = {
  ...outside,
  data: {
    nodeType: 'video_generation', title: 'Shot', prompt: '', params: {}, mediaSlots: {},
    mediaView: { versions: [{ taskId: newGenTaskId(), mediaIds: [newMediaObjectId()] }] },
  },
}
const upload: CanvasNode = { ...member(), data: { nodeType: 'local_upload', title: 'Input' } }
const snapshot = { id: newCanvasId(), seq: 1, nodes: [group, c, b, a, upload, outside], edges: [] }
const ab = { kind: 'continuation' as const, id: newEdgeId(), source: a.id, target: b.id }

it('orders generators by execution dependencies and counts repeated media sources once', () => {
  const bc = { kind: 'media' as const, source: b.id, target: c.id, targetSlot: 'referenceVideos' as const }
  const edges = [
    ab, { ...bc, id: newEdgeId(), targetSlotItemId: newSlotItemId() },
    { ...bc, id: newEdgeId(), targetSlotItemId: newSlotItemId() },
    { ...ab, id: newEdgeId(), source: outside.id, target: a.id },
    { ...ab, id: newEdgeId(), kind: 'reference' as const, source: c.id, target: a.id },
  ]
  const nodes = snapshot.nodes.map(node => node.id === outside.id ? generated : node)
  expect(planGroup({ ...snapshot, nodes, edges }, groupId)).toEqual([
    { nodeId: a.id, predecessors: [] }, { nodeId: b.id, predecessors: [a.id] }, { nodeId: c.id, predecessors: [b.id] },
  ])
})

it('rejects empty, duplicate, non-generator and stale group selections before submission', () => {
  for (const ids of [[], [a.id, a.id], [a.id, upload.id], [a.id, outside.id]]) {
    expect(() => planGroup(snapshot, groupId, ids)).toThrow(expect.objectContaining({ code: 'HUA_FLOW_TARGET_INVALID' }))
  }
})

it('rejects a cycle even when another component is ready', () => {
  const edges = [ab, { ...ab, id: newEdgeId(), source: b.id, target: a.id }]
  expect(() => planGroup({ ...snapshot, edges }, groupId)).toThrow(expect.objectContaining({ code: 'HUA_FLOW_CYCLE_DETECTED' }))
})

it('rejects non-group targets and groups without generators', () => {
  expect(() => planGroup(snapshot, a.id))
    .toThrow(expect.objectContaining({ code: 'HUA_FLOW_TARGET_INVALID' }))
  expect(() => planGroup({ ...snapshot, nodes: [group, upload, outside] }, groupId))
    .toThrow(expect.objectContaining({ code: 'HUA_FLOW_TARGET_INVALID' }))
})

it('rejects a run before submission while an upstream outside it has no output', () => {
  const missing: unknown = expect.objectContaining({ code: 'HUA_FLOW_NO_OUTPUT' })
  const plan = (source: CanvasNode, memberIds?: NodeId[]) => planGroup({
    ...snapshot, nodes: [group, a, b, source], edges: [ab, { ...ab, id: newEdgeId(), source: source.id, target: a.id }],
  }, groupId, memberIds)
  expect(() => plan(outside)).toThrow(missing)
  expect(plan(generated)).toHaveLength(2)
  // A member left out of a partial run counts as outside it.
  expect(() => plan(generated, [b.id])).toThrow(missing)
  expect(() => plan({ ...upload, frame: group.frame })).toThrow(missing)
  const reference = { ...ab, id: newEdgeId(), kind: 'reference' as const, source: outside.id, target: a.id }
  expect(planGroup({ ...snapshot, edges: [ab, reference] }, groupId)).toHaveLength(3)
})

it.each(['ordinary', 'episode_assets', 'episode_shots'] as const)('plans nested images and videos once in dependency order for %s groups', kind => {
  const episodeId = { scriptId: ScriptIdSchema.parse(uuidv7()), episode: 1 }
  const root: CanvasNode = {
    ...group, data: { nodeType: 'node_group', title: 'Group', ...(kind !== 'ordinary' && { config: { section: { kind, episodeId } } }) },
  }
  const inner: CanvasNode = { ...group, id: newNodeId(), frame: { ...group.frame, parentId: groupId } }
  const frame = { ...group.frame, parentId: inner.id }
  const image: CanvasNode = {
    ...member(), frame,
    data: { nodeType: 'image_generation', title: 'Frame', prompt: '', params: {}, mediaSlots: {}, mediaView: { versions: [] } },
  }
  const nodes = [root, b, inner, { ...a, frame }, image, upload, outside]
  const edges = [ab, {
    kind: 'media' as const, id: newEdgeId(), source: image.id, target: a.id,
    targetSlot: 'firstFrame' as const, targetSlotItemId: newSlotItemId(),
  }]
  expect(planGroup({ ...snapshot, nodes, edges }, groupId)).toEqual([
    { nodeId: image.id, predecessors: [] }, { nodeId: a.id, predecessors: [image.id] }, { nodeId: b.id, predecessors: [a.id] },
  ])
})

it('tracks ordered upstream outputs through a diamond once per source and ignores references', () => {
  const taskId = newGenTaskId()
  const mediaIds = [newMediaObjectId(), newMediaObjectId()]
  const first = { ...a, data: { ...a.data, mediaView: { versions: [{ taskId, mediaIds }] } } }
  const edges = [
    ab, { ...ab, id: newEdgeId(), source: b.id, target: c.id },
    { ...ab, id: newEdgeId(), target: outside.id },
    { kind: 'media' as const, source: outside.id, target: c.id, id: newEdgeId(),
      targetSlot: 'referenceVideos' as const, targetSlotItemId: newSlotItemId() },
    { ...ab, kind: 'reference' as const, id: newEdgeId(), source: upload.id, target: c.id },
  ]
  const canvas = { ...snapshot, nodes: [first, b, c, outside, upload], edges }
  const inputs = dependencyLookup(canvas)
  expect(inputs(a.id)).toEqual([])
  expect(inputs(b.id)).toEqual([{ source: a.id, kind: 'continuation', mediaIds: [mediaIds[0]] }])
  expect(inputs(c.id)).toHaveLength(3)
  expect(inputs(c.id)).toEqual(dependencyLookup({ ...canvas, edges: edges.toReversed() })(c.id))
  expect(inputs(c.id)).toContainEqual(inputs(b.id)[0])
  const media = { id: newEdgeId(), kind: 'media' as const, source: a.id, target: b.id,
    targetSlot: 'referenceVideos' as const, targetSlotItemId: newSlotItemId() }
  expect(dependencyLookup({ ...canvas, edges: [media] })(b.id)).toEqual([{ source: a.id, kind: 'media', mediaIds }])
})
