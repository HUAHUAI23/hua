import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId, uuidv7 } from '@hua/ids'
import { describe, expect, it } from 'vitest'
import {
  CanvasEdgeSchema,
  CanvasIdSchema,
  CanvasNodeSchema,
  EdgeInitSchema,
  isSettledGenTaskStatus,
  NodeInitSchema,
  NodeMediaViewSchema,
  NodePatchSchema,
  TaskOriginSchema,
} from '../src/index.ts'

describe('entity id schemas', () => {
  it('accepts generated UUIDv7 ids', () => {
    const id = newCanvasId()
    expect(CanvasIdSchema.parse(id)).toBe(id)
  })

  it.each(['', 'canvas-1', '018F3C1E-8B2A-7C4D-9E5F-0123456789AB', '018f3c1e-8b2a-4c4d-9e5f-0123456789ab'])('rejects %j', (value) => {
    expect(CanvasIdSchema.safeParse(value).success).toBe(false)
  })
})

describe('canvas nodes', () => {
  const taskId = newGenTaskId()
  const mediaId = newMediaObjectId()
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
      mediaSlots: { inputImages: [{ id: uuidv7(), order: 0, required: true, source: { type: 'media_object', mediaObjectId: mediaId } }] },
      mediaView: { versions: [{ taskId, mediaIds: [mediaId] }], selected: { taskId, index: 0 } },
    },
  }

  it('parses each M1 node type', () => {
    expect(CanvasNodeSchema.parse(imageNode).data.nodeType).toBe('image_generation')
    expect(CanvasNodeSchema.parse({ ...imageNode, data: { nodeType: 'text', title: 'Notes', text: '' } }).data.nodeType).toBe('text')
    expect(CanvasNodeSchema.parse({ ...imageNode, data: { nodeType: 'local_upload', title: 'Upload' } }).data.nodeType).toBe('local_upload')
  })

  it.each(['video_generation', 'flow_group', 'node_group', 'document_ref'])('rejects M2 node type %s', (nodeType) => {
    expect(CanvasNodeSchema.safeParse({ ...imageNode, data: { ...imageNode.data, nodeType } }).success).toBe(false)
  })

  it('rejects blank titles and non-finite positions', () => {
    expect(CanvasNodeSchema.safeParse({ ...imageNode, data: { ...imageNode.data, title: '   ' } }).success).toBe(false)
    expect(CanvasNodeSchema.safeParse({ ...imageNode, frame: { position: { x: Number.POSITIVE_INFINITY, y: 0 } } }).success).toBe(false)
  })

  it('requires the selected output to refer to a stored version', () => {
    expect(NodeMediaViewSchema.safeParse({ versions: [], selected: { taskId, index: 0 } }).success).toBe(false)
    expect(NodeMediaViewSchema.safeParse({ versions: [{ taskId, mediaIds: [mediaId] }], selected: { taskId, index: 1 } }).success).toBe(false)
    expect(NodeMediaViewSchema.safeParse({ versions: [{ taskId, mediaIds: [mediaId] }] }).success).toBe(true)
  })
})

describe('node inputs', () => {
  it('accepts a minimal init and rejects system fields', () => {
    expect(NodeInitSchema.parse({ nodeType: 'image_generation', title: 'New image' })).toEqual({ nodeType: 'image_generation', title: 'New image' })
    expect(NodeInitSchema.safeParse({ nodeType: 'image_generation', title: 'X', mediaView: { versions: [] } }).success).toBe(false)
    expect(NodeInitSchema.safeParse({ nodeType: 'text', title: 'X', id: newNodeId() }).success).toBe(false)
  })

  it('accepts only fields of the declared node type in a patch', () => {
    expect(NodePatchSchema.parse({ nodeType: 'text', text: 'updated' })).toEqual({ nodeType: 'text', text: 'updated' })
    expect(NodePatchSchema.safeParse({ nodeType: 'text', prompt: 'wrong field' }).success).toBe(false)
    expect(NodePatchSchema.safeParse({ nodeType: 'image_generation', createdBy: 'person' }).success).toBe(false)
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
    const edge = { id: uuidv7(), kind: 'media', source, target, targetSlot: 'inputImages', targetSlotItemId: uuidv7() }
    expect(CanvasEdgeSchema.parse(edge).kind).toBe('media')
  })

  it('rejects self loops and M2 edge kinds', () => {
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
