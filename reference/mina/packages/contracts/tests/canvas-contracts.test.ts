import { describe, expect, test } from 'bun:test'

import { WorkflowCanvasNodeSchema } from '../src/modules/canvas/canvas.schemas'
import { canParentWorkflowGroup } from '../src/modules/canvas/group-conversion'

const localUploadNode = {
  id: 'node_upload_1',
  type: 'local_upload' as const,
  position: { x: 100, y: 200 },
  data: {
    nodeType: 'local_upload' as const,
    title: 'Uploaded reference',
    config: {},
  },
}

describe('canvas local upload contracts', () => {
  test('accepts empty and managed-media local upload nodes', () => {
    expect(WorkflowCanvasNodeSchema.parse(localUploadNode)).toEqual(localUploadNode)

    const readyNode = {
      ...localUploadNode,
      data: {
        ...localUploadNode.data,
        config: {
          height: 1080,
          kind: 'image' as const,
          mediaObjectId: 'media_upload_1',
          mimeType: 'image/png',
          name: 'reference.png',
          width: 1920,
        },
      },
    }
    expect(WorkflowCanvasNodeSchema.parse(readyNode)).toEqual(readyNode)
  })

  test('requires managed media identity and kind to appear together', () => {
    expect(WorkflowCanvasNodeSchema.safeParse({
      ...localUploadNode,
      data: {
        ...localUploadNode.data,
        config: { mediaObjectId: 'media_upload_1' },
      },
    }).success).toBe(false)
  })
})

describe('canvas group parent contract', () => {
  test('allows only flow groups to nest inside ordinary node groups', () => {
    expect(canParentWorkflowGroup('node_group', undefined)).toBe(true)
    expect(canParentWorkflowGroup('flow_group', undefined)).toBe(true)
    expect(canParentWorkflowGroup('flow_group', 'node_group')).toBe(true)
    expect(canParentWorkflowGroup('text', 'flow_group')).toBe(true)
    expect(canParentWorkflowGroup('image_generation', 'node_group')).toBe(true)
    expect(canParentWorkflowGroup('document_ref', undefined)).toBe(true)
    expect(canParentWorkflowGroup('flow_group', 'flow_group')).toBe(false)
    expect(canParentWorkflowGroup('node_group', 'node_group')).toBe(false)
  })

  test('allows either execution mode inside production sections', () => {
    expect(canParentWorkflowGroup('node_group', 'node_group', true)).toBe(true)
    expect(canParentWorkflowGroup('flow_group', 'node_group', true)).toBe(true)
    expect(canParentWorkflowGroup('node_group', 'flow_group', true)).toBe(false)
  })
})
