import { describe, expect, test } from 'bun:test'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'

import { canvasMediaReferencesFrom } from './canvas-media-references'

const node = (id: string, data: WorkflowCanvasNode['data']): WorkflowCanvasNode => ({
  data,
  id,
  position: { x: 0, y: 0 },
  type: data.nodeType,
})

describe('canvasMediaReferencesFrom', () => {
  test('collects uploads and pinned reference slots, ignoring generated outputs', () => {
    const references = canvasMediaReferencesFrom([
      node('node_upload', {
        config: { kind: 'image', mediaObjectId: 'media_upload' },
        nodeType: 'local_upload',
        title: 'Upload',
      }),
      node('node_image', {
        config: {},
        mediaSlots: {
          referenceImages: [
            {
              id: 'slot_1',
              order: 0,
              required: false,
              slot: 'referenceImages',
              source: { mediaObjectId: 'media_pinned', type: 'media_object' },
            },
            {
              id: 'slot_2',
              order: 1,
              required: false,
              slot: 'referenceImages',
              source: { nodeId: 'node_upload', resolve: 'current_media', type: 'node_output' },
            },
          ],
        },
        nodeType: 'image_generation',
        title: 'Image',
      }),
      node('node_text', { config: { text: 'not media' }, nodeType: 'text', title: 'Text' }),
    ])

    expect(references).toEqual([
      { mediaObjectId: 'media_upload', nodeId: 'node_upload' },
      { mediaObjectId: 'media_pinned', nodeId: 'node_image' },
    ])
  })

  test('reports one reference when a node pins the same file into two slots', () => {
    const references = canvasMediaReferencesFrom([
      node('node_video', {
        config: {},
        mediaSlots: {
          firstFrame: [{
            id: 'slot_1',
            order: 0,
            required: false,
            slot: 'firstFrame',
            source: { mediaObjectId: 'media_1', type: 'media_object' },
          }],
          lastFrame: [{
            id: 'slot_2',
            order: 0,
            required: false,
            slot: 'lastFrame',
            source: { mediaObjectId: 'media_1', type: 'media_object' },
          }],
        },
        nodeType: 'video_generation',
        title: 'Video',
      }),
    ])

    expect(references).toEqual([{ mediaObjectId: 'media_1', nodeId: 'node_video' }])
  })
})
