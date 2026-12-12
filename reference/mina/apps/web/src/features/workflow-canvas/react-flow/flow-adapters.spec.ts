import { expect, test } from 'bun:test'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'

import { toFlowEdge, toFlowNode } from './flow-adapters'

type ImageCanvasNode = WorkflowCanvasNode & {
  data: Extract<WorkflowCanvasNode['data'], { nodeType: 'image_generation' }>
}

const childNode: ImageCanvasNode = {
  data: {
    config: {},
    mediaSlots: {},
    nodeType: 'image_generation',
    title: 'Legacy child',
  },
  extent: 'parent',
  id: 'child',
  parentId: 'group',
  position: { x: 24, y: 48 },
  type: 'image_generation',
  width: 240,
}

test('flow projection preserves group membership and normalizes visual frame size', () => {
  const projected = toFlowNode(childNode)

  expect(projected.parentId).toBe('group')
  expect(projected.extent).toBeUndefined()
  expect(projected.expandParent).toBeUndefined()
  expect(projected.width).toBe(390)
  expect(projected.height).toBe(292)
  expect(projected.handles).toEqual([
    { id: 'target', type: 'target', position: 'left', x: -0.5, y: 145.5, width: 1, height: 1 },
    { id: 'source', type: 'source', position: 'right', x: 389.5, y: 145.5, width: 1, height: 1 },
  ])
})

test('flow projection sizes media nodes from the selected model aspect ratio', () => {
  const projected = toFlowNode({
    ...childNode,
    data: {
      ...childNode.data,
      config: {
        task: {
          kind: 'image_generation',
          model: 'gemini-3.1-flash-image-preview',
          params: { aspectRatio: '16:9', count: 1, imageSize: '1K' },
          prompt: 'Wide frame',
          provider: 'google',
        },
      },
    },
  })

  expect(projected.width).toBe(390)
  expect(projected.height).toBe(219)
  expect(projected.handles?.map((handle) => handle.y)).toEqual([109.1875, 109.1875])
  if (projected.type !== 'image_generation') {
    throw new Error('Expected image generation projection.')
  }
  expect(projected.data.aspectRatio).toBe(String(16 / 9))
})

test('flow projection places group backgrounds below edges and content nodes', () => {
  const group = toFlowNode({
    data: { config: {}, nodeType: 'flow_group', title: 'Flow' },
    height: 300,
    id: 'group',
    position: { x: 0, y: 0 },
    type: 'flow_group',
    width: 520,
  })
  const edge = toFlowEdge({
    data: {},
    id: 'edge',
    source: 'source',
    target: 'target',
    type: 'media',
  })
  expect(group.zIndex).toBe(0)
  expect(edge.zIndex).toBe(1)
  expect(toFlowNode(childNode).zIndex).toBe(2)
})

test('flow projection carries stable local-upload media identity', () => {
  const projected = toFlowNode({
    data: {
      config: { kind: 'image', mediaObjectId: 'media_local', name: 'reference.png' },
      nodeType: 'local_upload',
      title: 'Local Upload',
    },
    height: 248,
    id: 'upload',
    position: { x: 10, y: 20 },
    type: 'local_upload',
    width: 320,
  })
  expect(projected.type).toBe('local_upload')
  if (projected.type === 'local_upload') {
    expect(projected.data.media.mediaObjectId).toBe('media_local')
    expect(projected.data.aspectRatio).toBe(String(390 / 292))
    expect(projected.width).toBe(390)
    expect(projected.height).toBe(292)
  }
})
