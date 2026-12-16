import {
  readCanvasNodesAddedPresentation, readCanvasReadPresentation, readCanvasUpdateNodePresentation,
} from '@hua/tool-canvas/types'

/** Only the producing tool may claim a versioned result. Invalid JSON values fall through. */
export function routeCanvasCard(tool: string, value: unknown) {
  switch (tool) {
    case 'canvas_add_nodes': return readCanvasNodesAddedPresentation(value)
    case 'canvas_update_node': return readCanvasUpdateNodePresentation(value)
    case 'canvas_read': return readCanvasReadPresentation(value)
    default: return null
  }
}

export type CanvasCardMeta = NonNullable<ReturnType<typeof routeCanvasCard>>
