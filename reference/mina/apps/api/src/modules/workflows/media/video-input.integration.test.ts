import { expect, test } from 'bun:test'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import type { NodeMediaSlotItem } from '@mina/contracts/modules/media'
import { switchVideoInputMode } from '@mina/contracts/modules/media/video-input'
import { activeMediaSlotItemsForNode, nodeOutputDependenciesForNode } from './node-media-slots'
import { WorkflowMediaResolver } from './workflow-media-resolver'
import { materializeVideoInputs } from './materialize-video-inputs'
import { createWorkflowYDoc, exportWorkflowSnapshotFromYDoc, importWorkflowSnapshotToYDoc } from '../collaboration/workflow-yjs-document'

const item = (id: string, slot: NodeMediaSlotItem['slot']): NodeMediaSlotItem => ({
  id, slot, order: 0, required: true, source: { type: 'media_object', mediaObjectId: id },
})
const video = (): WorkflowCanvasNode => ({
  id: 'video', type: 'video_generation', position: { x: 0, y: 0 }, data: {
    nodeType: 'video_generation', title: 'Video', config: { videoInput: { mode: 'frames', firstFrameId: 'a', imageOrder: ['c', 'a', 'b'] } },
    mediaSlots: { firstFrame: [item('a', 'firstFrame')], lastFrame: [item('b', 'lastFrame')],
      referenceImages: [item('c', 'referenceImages')], referenceVideos: [item('v', 'referenceVideos')], referenceAudios: [item('s', 'referenceAudios')] },
  },
})

test('inactive connected media do not become execution dependencies', () => {
  const node = video()
  if (node.data.nodeType !== 'video_generation') throw new Error('video fixture')
  node.data.mediaSlots!.referenceImages![0]!.source = { type: 'node_output', nodeId: 'unrun-image', resolve: 'run_output', selector: { resourceKind: 'image', role: 'generated_image', index: 2 } }
  expect(activeMediaSlotItemsForNode(node).map(item => item.id)).toEqual(['a'])
  expect(nodeOutputDependenciesForNode(node, [])).toEqual([])
  node.data.config.videoInput = switchVideoInputMode(node.data.mediaSlots!, node.data.config.videoInput, 'references')
  expect(nodeOutputDependenciesForNode(node, [])).toEqual(['unrun-image'])
})

test('real media resolution submits only active inputs in reference order and never resolves unused files', async () => {
  const resolved: string[] = []
  const resolver = new WorkflowMediaResolver({
    getReadyMediaObject: async (_accountId: string, id: string) => {
      resolved.push(id)
      return { id, url: `https://example.test/${id}`, kind: id === 'v' ? 'video' : id === 's' ? 'audio' : 'image' }
    },
  } as unknown as ConstructorParameters<typeof WorkflowMediaResolver>[0], {} as ConstructorParameters<typeof WorkflowMediaResolver>[1])
  const node = video()
  const input = { node, edges: [], run: { accountId: 'account', id: 'run', workflowId: 'workflow', runMode: 'isolated_node' as const },
    getSourceNode: async () => { throw new Error('Unused upstream should not resolve') },
    getSourceNodeState: async () => { throw new Error('Unused upstream should not run') } }
  const frames = await resolver.resolveNodeMedia(input)
  expect(resolved).toEqual(['a'])
  expect(frames.map(value => [value.slot, value.input.mediaObjectId])).toEqual([['firstFrame', 'a']])
  if (node.data.nodeType !== 'video_generation') throw new Error('video fixture')
  node.data.config.videoInput = switchVideoInputMode(node.data.mediaSlots!, node.data.config.videoInput, 'references')
  const references = await resolver.resolveNodeMedia(input)
  expect(references.filter(value => value.slot === 'referenceImages').map(value => value.input.mediaObjectId)).toEqual(['c', 'a', 'b'])
  expect(references.some(value => value.slot === 'firstFrame' || value.slot === 'lastFrame')).toBe(false)
  expect(references.find(value => value.slot === 'referenceVideos')?.input.mediaObjectId).toBe('v')
  expect(references.find(value => value.slot === 'referenceAudios')?.input.mediaObjectId).toBe('s')
})

test('server collaboration round trip retains mode, bindings and all unused media', () => {
  const doc = createWorkflowYDoc()
  try {
    const node = video()
    importWorkflowSnapshotToYDoc(doc, { nodes: [node], edges: [] })
    expect(exportWorkflowSnapshotFromYDoc(doc).nodes).toEqual([node])
  } finally { doc.ydoc.destroy() }
})

test('run snapshots omit unused edges and unsupported media without changing the saved canvas', () => {
  const node = video()
  const edge = { id: 'edge', type: 'media' as const, source: 'upstream', target: 'video',
    data: { connection: { kind: 'media_link' as const, targetSlot: 'referenceImages' as const, targetSlotItemId: 'c' } } }
  if (node.data.nodeType !== 'video_generation') throw new Error('video fixture')
  const original = structuredClone(node)
  node.data.config.task = { kind: 'video_generation', provider: 'test', model: 'test', prompt: '', params: {} }
  const frames = materializeVideoInputs([node], [edge], () => ({ firstFrame: true }))
  expect(frames.edges).toEqual([])
  expect(Object.values(frames.nodes[0]!.data.nodeType === 'video_generation' ? frames.nodes[0]!.data.mediaSlots ?? {} : {}).flat().map(item => item.id)).toEqual(['a'])
  node.data.config.videoInput = switchVideoInputMode(node.data.mediaSlots!, node.data.config.videoInput, 'references')
  const refs = materializeVideoInputs([node], [edge], () => ({ referenceImages: { max: 9 } }))
  expect(refs.edges).toHaveLength(1)
  expect(refs.nodes[0]!.data.nodeType === 'video_generation' && refs.nodes[0]!.data.mediaSlots?.referenceVideos).toBeUndefined()
  expect(node.data.mediaSlots).toEqual(original.data.nodeType === 'video_generation' ? original.data.mediaSlots : {})
})
