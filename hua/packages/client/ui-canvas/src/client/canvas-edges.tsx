/**
 * Visually distinct React Flow edge components for media, continuation, and reference canvas edges.
 * Interaction details (hover/selected disconnect button and continuation badge) follow mina MediaEdge.
 */

import { createContext, memo, useCallback, useContext, useState, type MouseEvent as ReactMouseEvent, type ReactNode } from 'react'
import { BaseEdge, EdgeLabelRenderer, getBezierPath, type EdgeProps, type EdgeTypes } from '@xyflow/react'
import type { MediaSlotName } from '@hua/contracts'
import type { EdgeId } from '@hua/ids'
import type { CanvasEdgeKind, CanvasFlowEdge } from './connection-policy.ts'
import type { CanvasTranslate } from './node-registry.ts'
import css from './surface.module.css'

/** Shared edge interaction context provided by Surface to custom React Flow edges. */
export interface CanvasEdgeContextValue {
  readonly t: CanvasTranslate
  readonly onDisconnect?: ((edgeId: EdgeId) => void) | undefined
  readonly disabled?: boolean | undefined
}

const CanvasEdgeContext = createContext<CanvasEdgeContextValue | null>(null)

/** Provide translator and disconnect callback to canvas edge renderers. */
export function CanvasEdgeProvider({ value, children }: { value: CanvasEdgeContextValue; children: ReactNode }) {
  return <CanvasEdgeContext.Provider value={value}>{children}</CanvasEdgeContext.Provider>
}

function slotLabelKey(slot: MediaSlotName): Parameters<CanvasTranslate>[0] {
  switch (slot) {
    case 'inputImages': return 'slotInputImages'
    case 'firstFrame': return 'slotFirstFrame'
    case 'lastFrame': return 'slotLastFrame'
    case 'referenceImages': return 'slotReferenceImages'
    case 'referenceVideos': return 'slotReferenceVideos'
    case 'referenceAudios': return 'slotReferenceAudios'
  }
}

interface SharedEdgeRenderProps extends EdgeProps<CanvasFlowEdge> {
  readonly kind: CanvasEdgeKind
}

const SharedCanvasEdge = memo(function SharedCanvasEdge({
  id,
  sourceX,
  sourceY,
  sourcePosition,
  targetX,
  targetY,
  targetPosition,
  selected,
  data,
  markerEnd,
  kind,
}: SharedEdgeRenderProps) {
  const ctx = useContext(CanvasEdgeContext)
  const [hovered, setHovered] = useState(false)
  const [edgePath, labelX, labelY] = getBezierPath({
    sourceX,
    sourceY,
    sourcePosition,
    targetX,
    targetY,
    targetPosition,
  })

  const edge = data?.edge
  const incompatible = data?.incompatible === true
  const active = (selected ?? false) || hovered
  const showLabel = kind === 'continuation' || incompatible || active

  const labelText = (() => {
    if (!ctx) return kind
    const base = kind === 'continuation'
      ? ctx.t('edgeContinuation')
      : kind === 'reference'
        ? ctx.t('edgeReference')
        : edge?.kind === 'media'
          ? ctx.t(slotLabelKey(edge.targetSlot))
          : ctx.t('edgeMedia')
    return incompatible ? `${base} · ${ctx.t('slotUnsupportedBadge')}` : base
  })()

  const handleDisconnect = useCallback((event: ReactMouseEvent<HTMLButtonElement>) => {
    event.preventDefault()
    event.stopPropagation()
    if (!ctx?.onDisconnect || ctx.disabled) return
    const edgeId = edge?.id
    if (edgeId) ctx.onDisconnect(edgeId)
  }, [ctx, edge?.id])

  const pathClass = incompatible
    ? css.edgePathIncompatible
    : kind === 'continuation'
      ? css.edgePathContinuation
      : kind === 'reference'
        ? css.edgePathReference
        : css.edgePathMedia

  const badgeClass = incompatible
    ? css.edgeBadgeIncompatible
    : kind === 'continuation'
      ? css.edgeBadgeContinuation
      : kind === 'reference'
        ? css.edgeBadgeReference
        : css.edgeBadgeMedia

  return (
    <>
      <g
        className={css.edgeGroup}
        data-edge-id={id}
        data-edge-kind={kind}
        data-edge-slot={edge?.kind === 'media' ? edge.targetSlot : undefined}
        data-incompatible={incompatible ? 'true' : undefined}
        data-active={active ? 'true' : 'false'}
        onMouseEnter={() => { setHovered(true) }}
        onMouseLeave={() => { setHovered(false) }}
      >
        <BaseEdge
          id={id}
          path={edgePath}
          interactionWidth={20}
          className={pathClass}
          {...(markerEnd ? { markerEnd } : {})}
        />
        <path
          d={edgePath}
          fill="none"
          stroke="transparent"
          strokeWidth={20}
          className={css.edgeHitArea}
        />
      </g>
      {showLabel && (
        <EdgeLabelRenderer>
          <div
            className={`${css.edgeLabel} ${badgeClass} nodrag nopan`}
            data-edge-label-id={id}
            data-edge-kind={kind}
            data-incompatible={incompatible ? 'true' : undefined}
            style={{
              transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
            }}
            onMouseEnter={() => { setHovered(true) }}
            onMouseLeave={() => { setHovered(false) }}
          >
            <span className={css.edgeLabelText}>{labelText}</span>
            {(active || incompatible) && ctx?.onDisconnect && !ctx.disabled && (
              <button
                type="button"
                className={css.edgeDisconnectButton}
                data-action="disconnect-edge"
                data-edge-id={id}
                aria-label={ctx.t('disconnectEdge')}
                title={ctx.t('disconnectEdge')}
                onClick={handleDisconnect}
              >
                ×
              </button>
            )}
          </div>
        </EdgeLabelRenderer>
      )}
    </>
  )
})

/** Edge renderer for media slot connections (`kind: 'media'`). */
export const MediaCanvasEdge = memo(function MediaCanvasEdge(props: EdgeProps<CanvasFlowEdge>) {
  return <SharedCanvasEdge {...props} kind="media" />
})

/** Edge renderer for video tail-frame continuation connections (`kind: 'continuation'`). */
export const ContinuationCanvasEdge = memo(function ContinuationCanvasEdge(props: EdgeProps<CanvasFlowEdge>) {
  return <SharedCanvasEdge {...props} kind="continuation" />
})

/** Edge renderer for non-executing reference connections (`kind: 'reference'`). */
export const ReferenceCanvasEdge = memo(function ReferenceCanvasEdge(props: EdgeProps<CanvasFlowEdge>) {
  return <SharedCanvasEdge {...props} kind="reference" />
})

/** React Flow edgeTypes map distinguishing media, continuation, and reference edges. */
export const canvasEdgeTypes: EdgeTypes = {
  media: MediaCanvasEdge,
  continuation: ContinuationCanvasEdge,
  reference: ReferenceCanvasEdge,
}
