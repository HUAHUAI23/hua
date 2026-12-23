/** Managed section isolation state, viewport focus transitions, and breadcrumb navigation. */

import type { Viewport } from '@xyflow/react'
import type { NodeId } from '@hua/ids'
import type { CanvasTranslate } from './node-registry.ts'
import css from './surface.module.css'

/** Minimum zoom when fitting a focused section so tall sections remain legible. */
export const SECTION_FOCUS_MIN_ZOOM = 0.3

/** Maximum zoom when fitting a focused section. */
export const SECTION_FOCUS_MAX_ZOOM = 0.9

/** Viewport padding around a focused section frame. */
export const SECTION_FOCUS_PADDING = 0.12

/** Viewport animation duration (ms) when exiting section focus back to the saved root viewport. */
export const SECTION_FOCUS_EXIT_DURATION_MS = 220

/** Options controlling whether a section focus session is user-exited or host-pinned. */
export interface EnterCanvasSectionFocusOptions {
  /**
   * When true, the host stage owns the isolation (for example an episode stage),
   * so exit affordances (breadcrumb and Escape) stay hidden.
   */
  readonly pinned?: boolean | undefined
}

/** External request to isolate a managed section on the canvas surface. */
export interface CanvasSectionFocusRequest extends EnterCanvasSectionFocusOptions {
  readonly sectionNodeId: NodeId
}

/** Immutable snapshot of the canvas section isolation state. */
export interface CanvasSectionFocusState {
  readonly focusedSectionNodeId: NodeId | undefined
  readonly sectionFocusPinned: boolean
}

/** Scoped reactive store tracking the currently isolated section and whether it is pinned. */
export interface CanvasSectionFocusStore {
  readonly getSnapshot: () => CanvasSectionFocusState
  readonly subscribe: (listener: () => void) => () => void
  enterSectionFocus(nodeId: NodeId, options?: EnterCanvasSectionFocusOptions): void
  exitSectionFocus(): void
  reset(): void
}

const INITIAL_SECTION_FOCUS_STATE: CanvasSectionFocusState = {
  focusedSectionNodeId: undefined,
  sectionFocusPinned: false,
}

/**
 * Create a scoped section-focus store without module-global singleton state.
 * @param initial - Optional initial section isolation request.
 * @returns Reactive store compatible with `useSyncExternalStore`.
 */
export function createCanvasSectionFocusStore(
  initial?: CanvasSectionFocusRequest,
): CanvasSectionFocusStore {
  let state: CanvasSectionFocusState = initial
    ? { focusedSectionNodeId: initial.sectionNodeId, sectionFocusPinned: initial.pinned === true }
    : INITIAL_SECTION_FOCUS_STATE
  const listeners = new Set<() => void>()
  const notify = () => {
    for (const listener of listeners) listener()
  }

  return {
    getSnapshot: () => state,
    subscribe(listener) {
      listeners.add(listener)
      return () => {
        listeners.delete(listener)
      }
    },
    enterSectionFocus(nodeId, options) {
      const pinned = options?.pinned === true
      if (state.focusedSectionNodeId === nodeId && state.sectionFocusPinned === pinned) return
      state = { focusedSectionNodeId: nodeId, sectionFocusPinned: pinned }
      notify()
    },
    exitSectionFocus() {
      if (state.focusedSectionNodeId === undefined && !state.sectionFocusPinned) return
      state = INITIAL_SECTION_FOCUS_STATE
      notify()
    },
    reset() {
      if (state.focusedSectionNodeId === undefined && !state.sectionFocusPinned) return
      state = INITIAL_SECTION_FOCUS_STATE
      notify()
    },
  }
}

/** Minimal node geometry needed to compute a focus center in flow coordinates. */
export interface FocusTargetGeometry {
  readonly height?: number | undefined
  readonly measured?: { readonly height?: number | undefined; readonly width?: number | undefined } | undefined
  readonly position: { readonly x: number; readonly y: number }
  readonly width?: number | undefined
}

/**
 * Compute the center point of a node in flow coordinates, preferring measured dimensions over persisted fallbacks.
 * @param node - Target node geometry.
 * @returns Center coordinates `{ x, y }` in flow space.
 */
export function nodeFocusCenter(node: FocusTargetGeometry): { x: number; y: number } {
  return {
    x: node.position.x + (node.measured?.width ?? node.width ?? 0) / 2,
    y: node.position.y + (node.measured?.height ?? node.height ?? 0) / 2,
  }
}

/** Minimal React Flow viewport interface used by section focus transitions. */
export interface SectionFocusViewportAdapter {
  getViewport(): Viewport
  setViewport(viewport: Viewport, options?: { duration?: number }): Promise<boolean> | void
  fitView(options?: {
    duration?: number
    maxZoom?: number
    minZoom?: number
    nodes?: { id: string }[]
    padding?: number
  }): Promise<boolean> | void
}

/**
 * Fit the viewport to `sectionNodeId` using clamped readability zoom bounds and return the prior viewport.
 * @param flow - Mounted React Flow viewport adapter, when ready.
 * @param sectionNodeId - Section node ID to frame.
 * @returns Previous viewport snapshot when `flow` was mounted, otherwise `undefined`.
 */
export function fitViewportToFocusedSection(
  flow: SectionFocusViewportAdapter | null | undefined,
  sectionNodeId: NodeId,
): Viewport | undefined {
  if (!flow) return undefined
  const previous = flow.getViewport()
  void flow.fitView({
    duration: 0,
    maxZoom: SECTION_FOCUS_MAX_ZOOM,
    minZoom: SECTION_FOCUS_MIN_ZOOM,
    nodes: [{ id: sectionNodeId }],
    padding: SECTION_FOCUS_PADDING,
  })
  return previous
}

/**
 * Restore a previously captured viewport when exiting section focus.
 * @param flow - Mounted React Flow viewport adapter, when ready.
 * @param viewport - Saved root-canvas viewport from before entering section focus.
 */
export function restoreSectionFocusViewport(
  flow: SectionFocusViewportAdapter | null | undefined,
  viewport: Viewport | undefined,
): void {
  if (!flow || !viewport) return
  const apply = () => {
    void flow.setViewport(viewport, { duration: SECTION_FOCUS_EXIT_DURATION_MS })
  }
  if (typeof requestAnimationFrame === 'function') {
    requestAnimationFrame(apply)
  } else {
    apply()
  }
}

/**
 * Top-left breadcrumb shown when a user manually enters a managed section on the free canvas.
 * Hidden when no section is focused or when the host stage pins the isolation (`pinned === true`).
 * @param props - Focused section identity, pin flag, display title, translator, and exit handler.
 * @returns Breadcrumb element or `null`.
 */
export function CanvasFocusBreadcrumb({
  focusedSectionNodeId,
  pinned,
  title,
  t,
  onExit,
}: {
  readonly focusedSectionNodeId: NodeId | undefined
  readonly pinned: boolean
  readonly title: string | undefined
  readonly t: CanvasTranslate
  readonly onExit: () => void
}) {
  if (!focusedSectionNodeId || pinned) return null
  const label = title?.trim() ? title : t('sectionFocusFallback')
  return (
    <nav
      aria-label={t('sectionFocusRoot')}
      className={`nodrag nowheel nopan ${css.breadcrumb}`}
      data-canvas-section-breadcrumb="true"
    >
      <button
        type="button"
        className={css.breadcrumbExit}
        aria-label={t('exitSection')}
        title={t('exitSection')}
        onClick={onExit}
      >
        <svg aria-hidden="true" width="15" height="15" viewBox="0 0 24 24" fill="none" stroke="currentColor"
          strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="m12 19-7-7 7-7M19 12H5" />
        </svg>
      </button>
      <span aria-hidden="true" className={css.breadcrumbDivider} />
      <button type="button" className={css.breadcrumbRoot} onClick={onExit}>
        {t('sectionFocusRoot')}
      </button>
      <span aria-hidden="true" className={css.breadcrumbChevron}>›</span>
      <strong className={css.breadcrumbCurrent} title={label}>{label}</strong>
    </nav>
  )
}
