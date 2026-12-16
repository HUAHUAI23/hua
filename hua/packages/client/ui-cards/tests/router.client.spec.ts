import { describe, expect, it } from 'vitest'
import { newCanvasId, newNodeId } from '@hua/ids'
import { routeCanvasCard } from '../src/client/router.ts'

const canvasId = newCanvasId()
const nodeId = newNodeId()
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
})
