/** Policy metadata for the canvas tools until `@hua/agent-kit` arrives. */
export const canvasToolMetadata = {
  canvas_read: { sideEffect: 'read', kind: 'instant', requires: ['canvas'], produces: [] },
  canvas_add_nodes: { sideEffect: 'draft', kind: 'instant', requires: ['canvas'], produces: ['canvas-node', 'canvas-change'] },
  canvas_update_node: { sideEffect: 'draft', kind: 'instant', requires: ['canvas', 'canvas-node'], produces: ['canvas-change'] },
} as const
