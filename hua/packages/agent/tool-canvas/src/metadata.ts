/** Policy metadata for the canvas-add tool until `@hua/agent-kit` arrives. */
export const canvasToolMetadata = {
  canvas_add_nodes: { sideEffect: 'draft', kind: 'instant', requires: ['canvas'], produces: ['canvas-node', 'canvas-change'] },
} as const
