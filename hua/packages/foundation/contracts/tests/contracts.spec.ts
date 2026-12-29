import { newCanvasId, newEdgeId, newGenTaskId, newMediaObjectId, newNodeId, newSlotItemId, uuidv7 } from '@hua/ids'
import { describe, expect, it } from 'vitest'
import {
  CanvasEdgeSchema,
  CanvasIdSchema,
  CanvasNodeSchema,
  EdgeInitSchema,
  isSettledGenTaskStatus,
  NodeInitSchema,
  NodeMediaSlotsSchema,
  NodeMediaViewSchema,
  NodePatchSchema,
  SlotItemIdSchema,
  TaskOriginSchema,
} from '../src/index.ts'

describe('entity id schemas', () => {
  it('accepts generated UUIDv7 ids', () => {
    const id = newCanvasId()
    expect(CanvasIdSchema.parse(id)).toBe(id)
    const slotItemId = newSlotItemId()
    expect(SlotItemIdSchema.parse(slotItemId)).toBe(slotItemId)
  })

  it.each(['', 'canvas-1', '018F3C1E-8B2A-7C4D-9E5F-0123456789AB', '018f3c1e-8b2a-4c4d-9e5f-0123456789ab'])('rejects %j', (value) => {
    expect(CanvasIdSchema.safeParse(value).success).toBe(false)
  })
})

describe('canvas nodes', () => {
  const taskId = newGenTaskId()
  const mediaId = newMediaObjectId()
  const mediaSlotItem = {
    id: newSlotItemId(),
    order: 0,
    required: true,
    source: { type: 'media_object' as const, mediaObjectId: mediaId },
  }
  const imageNode = {
    id: newNodeId(),
    createdBy: 'agent',
    frame: { position: { x: 10, y: -20 }, size: { width: 320, height: 240 } },
    data: {
      nodeType: 'image_generation',
      title: 'Hero shot',
      prompt: 'A lighthouse at dusk',
      model: 'mock-image',
      params: { aspectRatio: '16:9', count: 2, seed: null },
      mediaSlots: { inputImages: [mediaSlotItem] },
      mediaView: { versions: [{ taskId, mediaIds: [mediaId] }], selected: { taskId, index: 0 } },
    },
  }

  it('accepts file markers only on imported media objects', () => {
    const slots = (uploaded: unknown) => ({ inputImages: [{ ...mediaSlotItem, source: { ...mediaSlotItem.source, uploaded } }] })
    expect(NodeMediaSlotsSchema.parse(slots(true))).toEqual(slots(true))
    for (const invalid of [false, null, 'true', 1]) expect(NodeMediaSlotsSchema.safeParse(slots(invalid)).success).toBe(false)
    expect(NodeMediaSlotsSchema.safeParse({ inputImages: [{
      ...mediaSlotItem, source: { type: 'node_output', nodeId: newNodeId(), uploaded: true },
    }] }).success).toBe(false)
  })

  it('requires a consistent active upload and keeps history host-owned', () => {
    const media = { mediaObjectId: mediaId, kind: 'audio', mimeType: 'audio/wav' }
    const data = { nodeType: 'local_upload', title: 'Sound', media }
    const previous = { ...media, name: 'previous.wav' }
    const stored = (selected: number, first = previous) => ({
      ...data, uploadHistory: { versions: [first, media], selected },
    })
    const valid = (upload: typeof data) => CanvasNodeSchema.safeParse({ ...imageNode, data: upload }).success
    expect(valid(stored(1))).toBe(true)
    expect(valid(stored(0))).toBe(false)
    expect(valid(stored(2))).toBe(false)
    expect(valid(stored(1, { ...previous, kind: 'video' }))).toBe(false)
    expect(NodePatchSchema.safeParse(stored(1)).success).toBe(false)
    expect(NodePatchSchema.safeParse({ ...data, selectedUpload: 1 }).success).toBe(false)
  })

  it('parses each M1 node type', () => {
    expect(CanvasNodeSchema.parse(imageNode).data.nodeType).toBe('image_generation')
    expect(CanvasNodeSchema.parse({ ...imageNode, data: { nodeType: 'text', title: 'Notes', text: '' } }).data.nodeType).toBe('text')
    expect(CanvasNodeSchema.parse({ ...imageNode, data: { nodeType: 'local_upload', title: 'Upload' } }).data.nodeType).toBe('local_upload')
    const media = { mediaObjectId: mediaId, kind: 'audio', mimeType: 'audio/wav' }
    expect(CanvasNodeSchema.parse({ ...imageNode, data: { nodeType: 'local_upload', title: 'Sound', media } }).data).toMatchObject({ media })
  })

  it.each(['video_generation', 'flow_group', 'node_group', 'document_ref'])('rejects image slots or fields on %s', (nodeType) => {
    expect(CanvasNodeSchema.safeParse({ ...imageNode, data: { ...imageNode.data, nodeType } }).success).toBe(false)
  })

  it('reads strict video, group and document records and limits frame slots', () => {
    const video = { ...imageNode.data, nodeType: 'video_generation', mediaSlots: { firstFrame: [mediaSlotItem] } }
    const document = { nodeType: 'document_ref', title: 'Script', documentId: newNodeId() }
    for (const data of [video, document, ...['node_group', 'flow_group'].map(nodeType => ({ nodeType, title: 'Group' }))]) {
      expect(CanvasNodeSchema.parse({ ...imageNode, data }).data).toEqual(data)
      expect(CanvasNodeSchema.safeParse({ ...imageNode, data: { ...data, state: 'running' } }).success).toBe(false)
    }
    expect(NodeInitSchema.safeParse({ ...document, documentId: 'bad' }).success).toBe(false)
    expect(NodePatchSchema.safeParse({ nodeType: 'video_generation', mediaView: video.mediaView }).success).toBe(false)
    expect(NodeMediaSlotsSchema.safeParse({ lastFrame: [mediaSlotItem, { ...mediaSlotItem, id: newSlotItemId() }] }).success).toBe(false)
  })

  it.each(['episode_assets', 'episode_shots'])('reads %s only on managed groups', kind => {
    const episodeId = { scriptId: uuidv7(), episode: 1 }
    const config = { section: { kind, episodeId } }
    const data = { nodeType: 'node_group', title: 'Section', config }
    expect(CanvasNodeSchema.parse({ ...imageNode, data }).data).toEqual(data)
    expect(NodePatchSchema.safeParse(data).success).toBe(false)
    expect(CanvasNodeSchema.safeParse({ ...imageNode, data: { ...data, nodeType: 'flow_group' } }).success).toBe(false)
    for (const section of [
      { kind: 'other', episodeId }, { kind, episodeId: 'ep' }, { kind, episodeId: { ...episodeId, scriptId: 'work' } },
      { kind, episodeId: { ...episodeId, episode: 0 } }, { kind, episodeId: { ...episodeId, episode: 1.5 } },
    ]) {
      expect(CanvasNodeSchema.safeParse({ ...imageNode, data: { ...data, config: { section } } }).success).toBe(false)
    }
  })

  it('rejects blank titles and non-finite positions', () => {
    expect(CanvasNodeSchema.safeParse({ ...imageNode, data: { ...imageNode.data, title: '   ' } }).success).toBe(false)
    expect(CanvasNodeSchema.safeParse({ ...imageNode, frame: { position: { x: Number.POSITIVE_INFINITY, y: 0 } } }).success).toBe(false)
  })

  it('rejects unknown fields in nested node values', () => {
    expect(CanvasNodeSchema.safeParse({ ...imageNode, state: 'running' }).success).toBe(false)
    expect(CanvasNodeSchema.safeParse({
      ...imageNode,
      frame: { position: { x: 10, y: -20, z: 0 } },
    }).success).toBe(false)
    expect(CanvasNodeSchema.safeParse({
      ...imageNode,
      data: { ...imageNode.data, state: 'running' },
    }).success).toBe(false)
  })

  it('requires media slot item IDs to be unique within a node', () => {
    expect(NodeMediaSlotsSchema.safeParse({
      inputImages: [mediaSlotItem, { ...mediaSlotItem, order: 1 }],
    }).success).toBe(false)
  })

  it('requires the selected output to refer to a stored version', () => {
    expect(NodeMediaViewSchema.safeParse({ versions: [], selected: { taskId, index: 0 } }).success).toBe(false)
    expect(NodeMediaViewSchema.safeParse({ versions: [{ taskId, mediaIds: [mediaId] }], selected: { taskId, index: 1 } }).success).toBe(false)
    expect(NodeMediaViewSchema.safeParse({ versions: [{ taskId, mediaIds: [mediaId] }] }).success).toBe(true)
  })

  it('requires each output task to identify one version', () => {
    const version = { taskId, mediaIds: [mediaId] }
    expect(NodeMediaViewSchema.safeParse({ versions: [version, version] }).success).toBe(false)
  })
})

describe('node inputs', () => {
  it('accepts a minimal init and rejects system fields', () => {
    expect(NodeInitSchema.parse({ nodeType: 'image_generation', title: 'New image' })).toEqual({ nodeType: 'image_generation', title: 'New image' })
    expect(NodeInitSchema.safeParse({ nodeType: 'image_generation', title: 'X', mediaView: { versions: [] } }).success).toBe(false)
    expect(NodeInitSchema.safeParse({ nodeType: 'text', title: 'X', id: newNodeId() }).success).toBe(false)
  })

  it('accepts a reference image target only on image creation', () => {
    const input = { nodeType: 'image_generation', title: '雨衣', assetVariantId: uuidv7() }
    expect(NodeInitSchema.parse(input)).toEqual(input)
    expect(NodeInitSchema.safeParse({ ...input, assetVariantId: '' }).success).toBe(false)
    expect(NodeInitSchema.safeParse({ ...input, nodeType: 'video_generation' }).success).toBe(false)
    expect(NodePatchSchema.safeParse(input).success).toBe(false)
  })

  it('accepts only fields of the declared node type in a patch', () => {
    expect(NodePatchSchema.parse({ nodeType: 'text', text: 'updated' })).toEqual({ nodeType: 'text', text: 'updated' })
    expect(NodePatchSchema.safeParse({ nodeType: 'text', prompt: 'wrong field' }).success).toBe(false)
    expect(NodePatchSchema.safeParse({ nodeType: 'image_generation', createdBy: 'person' }).success).toBe(false)
  })

  it('requires an editable field but accepts an empty text value', () => {
    expect(NodePatchSchema.safeParse({ nodeType: 'text' }).success).toBe(false)
    expect(NodePatchSchema.safeParse({ nodeType: 'text', text: '' }).success).toBe(true)
  })

  it('clears nullable fields with null', () => {
    expect(NodePatchSchema.parse({ nodeType: 'image_generation', model: null, selectedOutput: null }))
      .toEqual({ nodeType: 'image_generation', model: null, selectedOutput: null })
  })
})

describe('canvas edges', () => {
  const source = newNodeId()
  const target = newNodeId()

  it('connects an output to a slot item', () => {
    const edge = { id: newEdgeId(), kind: 'media', source, target, targetSlot: 'inputImages', targetSlotItemId: newSlotItemId() }
    expect(CanvasEdgeSchema.parse(edge).kind).toBe('media')
    expect(CanvasEdgeSchema.safeParse({ ...edge, state: 'running' }).success).toBe(false)
  })

  it.each(['continuation', 'reference'])('reads %s without media fields', kind => {
    const edge = { id: newEdgeId(), kind, source, target }
    expect(CanvasEdgeSchema.parse(edge)).toEqual(edge)
    expect(CanvasEdgeSchema.safeParse({ ...edge, target: source }).success).toBe(false)
    expect(CanvasEdgeSchema.safeParse({ ...edge, targetSlotItemId: newSlotItemId() }).success).toBe(false)
  })

  it('rejects self loops and slots on continuation edges', () => {
    expect(EdgeInitSchema.safeParse({ kind: 'media', source, target: source, targetSlot: 'inputImages' }).success).toBe(false)
    expect(EdgeInitSchema.safeParse({ kind: 'continuation', source, target, targetSlot: 'inputImages' }).success).toBe(false)
  })
})

describe('task origin', () => {
  it('records the canvas node and the initiating agent call', () => {
    const origin = TaskOriginSchema.parse({
      kind: 'canvas_node', canvasId: newCanvasId(), nodeId: newNodeId(),
      initiator: { author: 'agent', sessionId: 'session-1', callId: 'call-1' },
    })
    expect(origin.initiator).toEqual({ author: 'agent', sessionId: 'session-1', callId: 'call-1' })
    expect(TaskOriginSchema.safeParse({ ...origin, state: 'running' }).success).toBe(false)
    expect(TaskOriginSchema.safeParse({
      ...origin,
      initiator: { ...origin.initiator, state: 'running' },
    }).success).toBe(false)
  })

  it('requires agent initiators to name their call', () => {
    expect(TaskOriginSchema.safeParse({
      kind: 'canvas_node', canvasId: newCanvasId(), nodeId: newNodeId(), initiator: { author: 'agent', sessionId: 'session-1' },
    }).success).toBe(false)
  })

  it('treats unknown as settled but not running states', () => {
    expect(isSettledGenTaskStatus('unknown')).toBe(true)
    expect(isSettledGenTaskStatus('failed')).toBe(true)
    expect(isSettledGenTaskStatus('downloading')).toBe(false)
  })
})
