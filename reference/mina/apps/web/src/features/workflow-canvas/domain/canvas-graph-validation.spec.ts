import { expect, test } from 'bun:test'
import type { WorkflowCanvasEdge, WorkflowCanvasNode } from '@mina/contracts/modules/canvas'

import { collectWorkflowCanvasGraphViolations } from './canvas-graph-validation'

const upload: WorkflowCanvasNode = {
  data: {
    config: { kind: 'image', mediaObjectId: 'media_local' },
    nodeType: 'local_upload',
    title: 'Upload',
  },
  id: 'upload',
  position: { x: 0, y: 0 },
  type: 'local_upload',
}

const target: WorkflowCanvasNode = {
  data: {
    config: {},
    mediaSlots: {
      inputImages: [{
        id: 'slot-local',
        order: 0,
        required: true,
        slot: 'inputImages',
        source: { mediaObjectId: 'media_local', type: 'media_object' },
      }],
    },
    nodeType: 'image_generation',
    title: 'Target',
  },
  id: 'target',
  position: { x: 400, y: 0 },
  type: 'image_generation',
}

const edge: WorkflowCanvasEdge = {
  data: {
    connection: {
      kind: 'media_link',
      targetSlot: 'inputImages',
      targetSlotItemId: 'slot-local',
    },
  },
  id: 'edge-local',
  source: 'upload',
  target: 'target',
  type: 'media',
}

test('local upload edges match direct managed-media slot items', () => {
  expect(collectWorkflowCanvasGraphViolations([upload, target], [edge])).toEqual([])
})

test('local upload edges reject a mismatched managed-media identity', () => {
  const mismatched: WorkflowCanvasNode = {
    ...upload,
    data: { ...upload.data, config: { kind: 'image', mediaObjectId: 'media_other' } },
  } as WorkflowCanvasNode
  expect(collectWorkflowCanvasGraphViolations([mismatched, target], [edge])).toContain(
    'Media edge edge-local must point to a matching media slot item.',
  )
})

