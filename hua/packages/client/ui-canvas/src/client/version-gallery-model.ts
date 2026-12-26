/**
 * Pure domain model for a generation node's multi-version output gallery.
 * Adapted from reference/mina/apps/web/src/features/workflow-canvas/media-gallery/media-gallery-model.ts.
 */

import type { NodeMediaView, SelectedOutput } from '@hua/contracts'
import type { GenTaskId, MediaObjectId } from '@hua/ids'
import type { MediaViewerItem, MediaViewerOpenRequest } from '@hua/ui-media/client'
import type { CanvasMediaVariant } from './node-registry.ts'

/** Mode describing how the node's effective downstream output is currently determined. */
export type EffectiveOutputMode = 'none' | 'auto_latest' | 'manual'

/** Flattened output entry rendered inside a generation node's version gallery. */
export interface NodeVersionGalleryItem {
  readonly key: string
  readonly taskId: GenTaskId
  readonly index: number
  readonly mediaId: MediaObjectId
  readonly kind: 'image' | 'video'
  /** 1-based chronological version index (1 = oldest, N = latest). */
  readonly versionNumber: number
  /** Number of outputs produced by the same generation task. */
  readonly batchSize: number
  /** True when this item is currently part of the node's effective output. */
  readonly isEffective: boolean
  /** True when this item is explicitly pinned via mediaView.selected. */
  readonly isManuallySelected: boolean
  /** True when this item belongs to the latest successful version. */
  readonly isLatestVersion: boolean
}

/** Derived gallery view-model for a single generation node. */
export interface NodeVersionGalleryModel {
  readonly items: readonly NodeVersionGalleryItem[]
  readonly mode: EffectiveOutputMode
  readonly effectiveKey: string | undefined
  readonly selected: SelectedOutput | undefined
  readonly versionCount: number
}

/**
 * Build a stable identity key for a selectable gallery output across version updates.
 * @param target - Task output pointer or fallback media object reference.
 * @returns Stable string key (`task:<taskId>:<index>` or `media:<mediaId>`).
 */
export function versionSelectionKey(
  target: { readonly taskId?: string; readonly index?: number; readonly mediaId?: string },
): string {
  if (target.taskId && target.index !== undefined) {
    return `task:${target.taskId}:${target.index}`
  }
  return `media:${target.mediaId ?? ''}`
}

/**
 * Resolve the primary effective media object ID for a node's mediaView.
 * Manual selection takes precedence; otherwise falls back to the latest successful version.
 * @param mediaView - Node's committed versions and optional manual selection.
 * @returns Primary effective MediaObjectId, or undefined when no version exists.
 */
export function resolveEffectiveMediaId(mediaView: NodeMediaView): MediaObjectId | undefined {
  const { selected, versions } = mediaView
  if (selected) {
    const matched = versions.find(item => item.taskId === selected.taskId)?.mediaIds[selected.index]
    if (matched !== undefined) return matched
  }
  return versions.at(-1)?.mediaIds[0]
}

/**
 * Project a node's committed NodeMediaView into a newest-first gallery model
 * with explicit manual vs auto-latest effective output status.
 * @param mediaView - Node's committed output versions and optional manual selection.
 * @param kind - Modality of the generation node ('image' or 'video').
 * @returns Derived gallery model for rendering and selection state.
 */
export function buildNodeVersionGallery(
  mediaView: NodeMediaView,
  kind: 'image' | 'video',
): NodeVersionGalleryModel {
  const { versions, selected } = mediaView
  if (versions.length === 0) {
    return {
      items: [],
      mode: 'none',
      effectiveKey: undefined,
      selected: undefined,
      versionCount: 0,
    }
  }

  const matchedSelected = selected
    && versions.find(version => version.taskId === selected.taskId)?.mediaIds[selected.index] !== undefined
    ? selected
    : undefined

  const mode: EffectiveOutputMode = matchedSelected ? 'manual' : 'auto_latest'
  const latestIndex = versions.length - 1
  const items: NodeVersionGalleryItem[] = []

  for (let versionIdx = latestIndex; versionIdx >= 0; versionIdx -= 1) {
    const version = versions[versionIdx]
    if (!version) continue
    const versionNumber = versionIdx + 1
    const isLatestVersion = versionIdx === latestIndex
    const batchSize = version.mediaIds.length
    for (let index = 0; index < batchSize; index += 1) {
      const mediaId = version.mediaIds[index]
      if (!mediaId) continue
      const isManuallySelected = Boolean(
        matchedSelected
        && matchedSelected.taskId === version.taskId
        && matchedSelected.index === index,
      )
      const isEffective = mode === 'manual' ? isManuallySelected : isLatestVersion
      items.push({
        key: versionSelectionKey({ taskId: version.taskId, index }),
        taskId: version.taskId,
        index,
        mediaId,
        kind,
        versionNumber,
        batchSize,
        isEffective,
        isManuallySelected,
        isLatestVersion,
      })
    }
  }

  const latestVersion = versions[latestIndex]
  const effectiveKey = matchedSelected
    ? versionSelectionKey(matchedSelected)
    : latestVersion
      ? versionSelectionKey({ taskId: latestVersion.taskId, index: 0 })
      : undefined

  return {
    items,
    mode,
    effectiveKey,
    selected: matchedSelected,
    versionCount: versions.length,
  }
}

/**
 * Format a compact version label (e.g. `v3` or `v3 · #2`).
 * @param item - Gallery item.
 * @returns Human-readable version label.
 */
export function formatVersionLabel(item: Pick<NodeVersionGalleryItem, 'versionNumber' | 'index' | 'batchSize'>): string {
  return item.batchSize > 1
    ? `v${item.versionNumber} · #${item.index + 1}`
    : `v${item.versionNumber}`
}

/**
 * Video batches can include a still frame. Without per-output MIME types,
 * keep fullscreen on the current output for galleries containing such batches.
 * @param items - Ordered gallery items.
 * @param startIndex - Index of the clicked item in `items`.
 * @param nodeTitle - Node title shown in the viewer header.
 * @param urlFor - Media URL builder for thumbnail and poster variants.
 * @returns MediaViewerOpenRequest ready for `onOpenMedia`.
 */
export function buildVersionViewerRequest(
  items: readonly NodeVersionGalleryItem[],
  startIndex: number,
  nodeTitle: string,
  urlFor: (id: MediaObjectId, variant?: CanvasMediaVariant) => string,
): MediaViewerOpenRequest {
  const clamped = items.length === 0 ? 0 : Math.max(0, Math.min(startIndex, items.length - 1))
  const current = items[clamped]
  if (current && items.some(item => item.kind === 'video' && item.batchSize > 1)) {
    const { mediaId } = current
    return {
      source: 'canvas',
      index: 0,
      items: [{ mediaId, title: nodeTitle, kind: current.kind, posterSrc: urlFor(mediaId, 'poster') }],
    }
  }
  const viewerItems: MediaViewerItem[] = items.map(item => ({
    mediaId: item.mediaId,
    kind: item.kind,
    title: `${nodeTitle} · ${formatVersionLabel(item)}`,
    thumbSrc: urlFor(item.mediaId, 'thumb'),
    ...(item.kind === 'video' ? { posterSrc: urlFor(item.mediaId, 'poster') } : {}),
  }))
  return {
    items: viewerItems,
    index: clamped,
    source: 'gallery',
  }
}
