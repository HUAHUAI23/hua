import { useReactFlow, useViewport } from '@xyflow/react'

import { useWorkflowPresenceStore, type WorkflowAwarenessState } from '../sync/workflow-presence'

/**
 * Ephemeral presence overlay: renders each remote collaborator's pointer and
 * the nodes they have selected. Driven entirely by Yjs awareness (never the
 * document), so it is allowed for viewers and is not persisted or billed.
 *
 * Positions are projected from flow coordinates to screen coordinates, so the
 * overlay re-renders on pan/zoom (`useViewport`) to stay aligned, matching the
 * `CanvasSelectionOverlay` pattern.
 */
export function CollaboratorCursorsLayer() {
  const peers = useWorkflowPresenceStore((state) => state.peers)
  const { flowToScreenPosition, getInternalNode } = useReactFlow()
  const { zoom } = useViewport()

  const entries = Object.entries(peers)
  if (entries.length === 0) {
    return null
  }

  return (
    <div aria-hidden="true" className="pointer-events-none absolute inset-0 z-[18] overflow-hidden">
      {entries.map(([clientId, peer]) => {
        const selectedNodeIds = peer.selection?.nodeIds ?? []
        return (
          <div key={clientId}>
            {selectedNodeIds.map((nodeId) => {
              const node = getInternalNode(nodeId)
              const width = node?.measured.width
              const height = node?.measured.height
              if (!node || width === undefined || height === undefined) {
                return null
              }
              const topLeft = flowToScreenPosition(node.internals.positionAbsolute)
              return (
                <div
                  className="absolute rounded-md border-2"
                  key={nodeId}
                  style={{
                    borderColor: peer.user.color,
                    height: height * zoom,
                    left: topLeft.x,
                    top: topLeft.y,
                    width: width * zoom,
                  }}
                />
              )
            })}
            {peer.cursor ? <CollaboratorCursor peer={peer} screen={flowToScreenPosition(peer.cursor)} /> : null}
          </div>
        )
      })}
    </div>
  )
}

function CollaboratorCursor({ peer, screen }: { peer: WorkflowAwarenessState; screen: { x: number; y: number } }) {
  const { color, name } = peer.user
  return (
    <div className="absolute left-0 top-0" style={{ transform: `translate(${screen.x}px, ${screen.y}px)` }}>
      <svg aria-hidden fill="none" height="18" viewBox="0 0 18 18" width="18">
        <path
          d="M2 2l5.5 13 2.2-5.3L15 7.5 2 2z"
          fill={color}
          stroke="white"
          strokeLinejoin="round"
          strokeWidth="1.2"
        />
      </svg>
      <span
        className="ml-3 inline-block max-w-40 truncate rounded-full px-2 py-0.5 text-xs font-medium text-white"
        style={{ backgroundColor: color }}
      >
        {name}
      </span>
    </div>
  )
}
