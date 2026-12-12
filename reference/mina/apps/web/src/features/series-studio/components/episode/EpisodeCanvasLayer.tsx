import type { ReactNode } from 'react'

/**
 * The episode canvas, behind every stage. It is never unmounted and never
 * `display: none`: React Flow measures its container, and a stage switch that
 * hands it a zero-sized box makes it fit the viewport against nothing. Off-stage
 * it keeps its layout box, out of reach and out of sight.
 *
 * `invisible` alone is not enough: React Flow writes an inline
 * `visibility: visible` on every measured node, which beats the parent, so
 * nodes showed through the transparent nav row and took its clicks. Opacity
 * cannot be overridden by a child, and `inert` takes the whole subtree out of
 * pointer, focus and the accessibility tree.
 */
export function EpisodeCanvasLayer({ active, children }: { active: boolean; children: ReactNode }) {
  return active
    ? <div className="absolute inset-0">{children}</div>
    : <div className="invisible pointer-events-none absolute inset-0 opacity-0" inert>{children}</div>
}
