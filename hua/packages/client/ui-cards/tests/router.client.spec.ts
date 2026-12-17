import { describe, expect, it } from 'vitest'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import { routeCanvasCard } from '../src/client/router.ts'

const canvasId = newCanvasId()
const nodeId = newNodeId()
const taskId = newGenTaskId()
const mediaId = newMediaObjectId()
const node = { id: nodeId, type: 'text', title: 'Draft' }
const common = { canvasId, seq: 2, version: 1 }

describe('routeCanvasCard', () => {
  it.each([
    ['canvas_add_nodes', { ...common, schema: 'hua.canvas.nodes-added.v1', nodes: [{ ...node, summary: 'Notes' }] }],
    ['canvas_update_node', { ...common, schema: 'hua.canvas.node-updated.v1', nodeId, fields: ['title'] }],
    ['canvas_read', {
      ...common, schema: 'hua.canvas.read.v1', depth: 'summary', offset: 0, limit: 50,
      returnedNodes: 1, totalNodes: 1, nodes: [node],
    }],
  ] as const)('checks the recorded schema, version and fields of %s', (tool, meta) => {
    expect(routeCanvasCard(tool, meta)).toEqual(meta)
    expect(routeCanvasCard(tool, { presentationMeta: meta })).toEqual(meta)
    expect(routeCanvasCard(tool, { ...meta, version: 2 })).toBeNull()
    expect(routeCanvasCard(tool, { ...meta, schema: 'hua.canvas.unknown.v1' })).toBeNull()
    expect(routeCanvasCard(tool, { ...meta, seq: '2' })).toBeNull()
    expect(routeCanvasCard(tool, { ...common, schema: meta.schema })).toBeNull()
    expect(routeCanvasCard('other', meta)).toBeNull()
    expect(routeCanvasCard(tool === 'canvas_read' ? 'canvas_add_nodes' : 'canvas_read', meta)).toBeNull()
    for (const invalid of ['{"schema":', null, [], true, 1, { presentationMeta: '{' }]) {
      expect(routeCanvasCard(tool, invalid)).toBeNull()
    }
  })

  it('validates hua.generate-image.v1 schema, version, fields and optional metadata', () => {
    const meta = {
      schema: 'hua.generate-image.v1' as const,
      version: 1 as const,
      taskId,
      jobId: 'job-1',
      canvasId,
      nodeId,
      status: 'queued' as const,
      modelName: 'GPT Image 1',
      estimate: { amount: 0.25, currency: 'USD' },
      mediaIds: [mediaId],
    }
    expect(routeCanvasCard('generate_image', meta)).toEqual(meta)
    expect(routeCanvasCard('generate_image', { presentationMeta: meta })).toEqual(meta)
    expect(routeCanvasCard('generate_image', {
      ...meta,
      status: 'failed',
      statusVersion: 3,
      source: 'cloud',
      errorCode: 'HUA_TASK_DOWNLOAD_FAILED',
    })).toEqual({
      ...meta,
      status: 'failed',
      statusVersion: 3,
      source: 'cloud',
      errorCode: 'HUA_TASK_DOWNLOAD_FAILED',
    })
    expect(routeCanvasCard('generate_image', { ...meta, version: 2 })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, schema: 'hua.generate-image.v2' })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, status: 'bogus' })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, taskId: 'not-a-uuid' })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, jobId: '   ' })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, modelName: '' })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, estimate: { amount: -1, currency: 'USD' } })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, estimate: { amount: 0.1, currency: '' } })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, mediaIds: ['not-a-uuid'] })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, statusVersion: -1 })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, source: 'other' })).toBeNull()
    expect(routeCanvasCard('generate_image', { ...meta, errorCode: '' })).toBeNull()
    expect(routeCanvasCard('canvas_add_nodes', meta)).toBeNull()
    for (const invalid of ['{"schema":', null, [], true, 1, { presentationMeta: '{' }]) {
      expect(routeCanvasCard('generate_image', invalid)).toBeNull()
    }
  })
})
