/** Pure interactive crop box math and video model minimum-dimension checks for the 960px crop dialog. */
import type { CanvasCropAspect, CanvasCropRect } from '@hua/canvas/types'
import type { CanvasEdge, CanvasNode, ModelKey } from '@hua/contracts'
import type { NodeId } from '@hua/ids'
import type { GenerationModelOption } from '../types.ts'

/** Aspect presets ordered as presented in the crop dialog preset bar. */
export const CROP_DIALOG_ASPECTS: readonly CanvasCropAspect[] = [
  'free', 'original', '1:1', '16:9', '9:16', '4:3', '3:4',
]

/** Interactive pointer drag handles on the crop overlay. */
export type CropDragHandle = 'move' | 'n' | 's' | 'e' | 'w' | 'nw' | 'ne' | 'sw' | 'se'

/** Pixel size of an oriented image. */
export interface ImageBounds {
  readonly width: number
  readonly height: number
}

/** Video model minimum input image requirement violated by the current crop rectangle. */
export interface VideoCropSizeWarning {
  readonly modelKey: ModelKey
  readonly modelName: string
  readonly minWidth: number
  readonly minHeight: number
}

function minEdgeFor(bounds: ImageBounds): number {
  return Math.max(1, Math.min(16, bounds.width, bounds.height))
}

/**
 * Resolve numeric width/height ratio for a locked aspect preset, or `undefined` for `free`.
 * @param bounds - Oriented source image dimensions.
 * @param aspect - Selected crop aspect preset.
 * @returns Positive numeric width/height ratio or `undefined` in free mode.
 */
export function resolveAspectRatio(bounds: ImageBounds, aspect: CanvasCropAspect): number | undefined {
  switch (aspect) {
    case 'free': return undefined
    case 'original': return bounds.width / bounds.height
    case '1:1': return 1
    case '16:9': return 16 / 9
    case '9:16': return 9 / 16
    case '4:3': return 4 / 3
    case '3:4': return 3 / 4
  }
}

function clamp(value: number, low: number, high: number): number {
  return Math.min(high, Math.max(low, value))
}

/**
 * Fit the largest integer crop rectangle matching a fixed aspect preset inside `bounds`,
 * centered on `center` when supplied.
 * @param bounds - Oriented source image dimensions.
 * @param aspect - Target aspect preset.
 * @param center - Optional preferred center point in source pixel coordinates.
 * @returns Bounded integer crop rectangle.
 */
export function fitAspectCropBox(
  bounds: ImageBounds,
  aspect: Exclude<CanvasCropAspect, 'free'>,
  center?: { readonly cx: number; readonly cy: number },
): CanvasCropRect {
  if (aspect === 'original') {
    return { x: 0, y: 0, width: bounds.width, height: bounds.height }
  }
  const ratio = resolveAspectRatio(bounds, aspect) ?? 1
  let width: number
  let height: number
  if (bounds.width / bounds.height <= ratio) {
    width = bounds.width
    height = clamp(Math.round(width / ratio), 1, bounds.height)
  } else {
    height = bounds.height
    width = clamp(Math.round(height * ratio), 1, bounds.width)
  }
  const cx = center?.cx ?? bounds.width / 2
  const cy = center?.cy ?? bounds.height / 2
  const x = clamp(Math.round(cx - width / 2), 0, bounds.width - width)
  const y = clamp(Math.round(cy - height / 2), 0, bounds.height - height)
  return { x, y, width, height }
}

/**
 * Apply a pointer drag delta (in source image pixels) to a starting crop rectangle.
 * Preserves locked aspect ratios across all eight edge and corner handles and clamps strictly inside `bounds`.
 * @param bounds - Oriented source image dimensions.
 * @param start - Crop rectangle at pointer-down.
 * @param handle - Active move or resize handle.
 * @param dx - Horizontal delta in source image pixels.
 * @param dy - Vertical delta in source image pixels.
 * @param aspect - Active aspect preset (`free` allows independent width and height).
 * @returns Updated integer crop rectangle inside `bounds`.
 */
export function applyCropPointerDrag(
  bounds: ImageBounds,
  start: CanvasCropRect,
  handle: CropDragHandle,
  dx: number,
  dy: number,
  aspect: CanvasCropAspect,
): CanvasCropRect {
  if (handle === 'move') {
    const x = clamp(Math.round(start.x + dx), 0, bounds.width - start.width)
    const y = clamp(Math.round(start.y + dy), 0, bounds.height - start.height)
    return { x, y, width: start.width, height: start.height }
  }

  const minSize = minEdgeFor(bounds)
  const ratio = resolveAspectRatio(bounds, aspect)
  const startRight = start.x + start.width
  const startBottom = start.y + start.height

  if (ratio === undefined) {
    let left = start.x
    let right = startRight
    let top = start.y
    let bottom = startBottom

    if (handle.includes('w')) left = clamp(Math.round(start.x + dx), 0, right - minSize)
    if (handle.includes('e')) right = clamp(Math.round(startRight + dx), left + minSize, bounds.width)
    if (handle.includes('n')) top = clamp(Math.round(start.y + dy), 0, bottom - minSize)
    if (handle.includes('s')) bottom = clamp(Math.round(startBottom + dy), top + minSize, bounds.height)

    return { x: left, y: top, width: right - left, height: bottom - top }
  }

  // Locked ratio resize: anchor the opposite corner or edge midpoint and clamp scale to available bounds.
  const west = handle.includes('w')
  const east = handle.includes('e')
  const north = handle.includes('n')
  const south = handle.includes('s')

  const rawWidth = east
    ? start.width + dx
    : west
      ? start.width - dx
      : Math.round((north ? start.height - dy : start.height + dy) * ratio)
  const rawHeight = south
    ? start.height + dy
    : north
      ? start.height - dy
      : Math.round(rawWidth / ratio)

  const targetWidth = east && north || east && south || west && north || west && south
    ? (Math.abs(dx) >= Math.abs(dy) * ratio ? rawWidth : Math.round(rawHeight * ratio))
    : (east || west ? rawWidth : Math.round(rawHeight * ratio))

  const minWidth = Math.max(minSize, Math.ceil(minSize * ratio))
  const maxAvailWidth = west ? startRight : east ? bounds.width - start.x : bounds.width
  const maxAvailHeight = north ? startBottom : south ? bounds.height - start.y : bounds.height
  const maxWidth = Math.min(maxAvailWidth, Math.floor(maxAvailHeight * ratio))

  const finalWidth = clamp(Math.round(targetWidth), Math.min(minWidth, Math.max(1, maxWidth)), Math.max(1, maxWidth))
  const finalHeight = clamp(Math.round(finalWidth / ratio), 1, Math.max(1, maxAvailHeight))

  const x = west
    ? clamp(startRight - finalWidth, 0, bounds.width - finalWidth)
    : east
      ? start.x
      : clamp(Math.round(start.x + (start.width - finalWidth) / 2), 0, bounds.width - finalWidth)
  const y = north
    ? clamp(startBottom - finalHeight, 0, bounds.height - finalHeight)
    : south
      ? start.y
      : clamp(Math.round(start.y + (start.height - finalHeight) / 2), 0, bounds.height - finalHeight)

  return { x, y, width: finalWidth, height: finalHeight }
}

/**
 * Nudge a crop rectangle by `(dx, dy)` pixels via keyboard arrow keys while keeping its size unchanged.
 * @param bounds - Oriented source image dimensions.
 * @param rect - Current crop rectangle.
 * @param dx - Horizontal pixel offset.
 * @param dy - Vertical pixel offset.
 * @returns Clamped integer crop rectangle.
 */
export function nudgeCropBox(bounds: ImageBounds, rect: CanvasCropRect, dx: number, dy: number): CanvasCropRect {
  return applyCropPointerDrag(bounds, rect, 'move', dx, dy, 'free')
}

/**
 * Uniformly grow or shrink a crop rectangle around its center via keyboard `+` / `-` shortcuts.
 * @param bounds - Oriented source image dimensions.
 * @param rect - Current crop rectangle.
 * @param deltaPx - Positive or negative size step on the dominant axis.
 * @param aspect - Active aspect preset.
 * @returns Clamped integer crop rectangle.
 */
export function scaleCropBox(
  bounds: ImageBounds,
  rect: CanvasCropRect,
  deltaPx: number,
  aspect: CanvasCropAspect,
): CanvasCropRect {
  const minSize = minEdgeFor(bounds)
  const cx = rect.x + rect.width / 2
  const cy = rect.y + rect.height / 2
  const ratio = resolveAspectRatio(bounds, aspect) ?? (rect.width / rect.height)
  const maxWidth = Math.min(bounds.width, Math.floor(bounds.height * ratio))
  const minWidth = Math.min(maxWidth, Math.max(minSize, Math.ceil(minSize * ratio)))
  const width = clamp(Math.round(rect.width + deltaPx), Math.max(1, minWidth), Math.max(1, maxWidth))
  const height = clamp(Math.round(width / ratio), 1, bounds.height)
  const x = clamp(Math.round(cx - width / 2), 0, bounds.width - width)
  const y = clamp(Math.round(cy - height / 2), 0, bounds.height - height)
  return { x, y, width, height }
}

/**
 * Determine whether the user has unsaved modifications in the crop dialog.
 * @param bounds - Oriented source image dimensions, or `undefined` while loading.
 * @param rect - Current crop rectangle.
 * @param aspect - Active aspect preset.
 * @returns `true` when closing the dialog would discard user edits.
 */
export function isCropDirty(bounds: ImageBounds | undefined, rect: CanvasCropRect | undefined, aspect: CanvasCropAspect): boolean {
  if (!bounds || !rect) return false
  if (aspect !== 'free' && aspect !== 'original') return true
  return rect.x !== 0 || rect.y !== 0 || rect.width !== bounds.width || rect.height !== bounds.height
}

/**
 * Check whether `rect` falls below the minimum input image dimensions of connected downstream
 * `video_generation` models (or the canvas default video model when no downstream video node is connected).
 * @param input - Cropped node ID, candidate crop rectangle, live graph, model catalog, and default video model key.
 * @returns Deduplicated warnings for each affected video model whose minimum width or height exceeds `rect`.
 */
export function resolveVideoModelCropWarnings(input: {
  readonly nodeId: NodeId
  readonly rect: CanvasCropRect
  readonly nodes: readonly CanvasNode[]
  readonly edges: readonly CanvasEdge[]
  readonly models: readonly GenerationModelOption[]
  readonly defaultVideoModelKey?: ModelKey | undefined
}): readonly VideoCropSizeWarning[] {
  const { nodeId, rect, nodes, edges, models, defaultVideoModelKey } = input
  const nodeById = new Map(nodes.map(node => [node.id, node]))
  const modelKeys: ModelKey[] = []
  const pushUnique = (key: ModelKey | undefined) => {
    if (key && !modelKeys.includes(key)) modelKeys.push(key)
  }

  let hasDownstreamVideo = false
  for (const edge of edges) {
    if (edge.kind !== 'media' || edge.source !== nodeId) continue
    const target = nodeById.get(edge.target)
    if (target?.data.nodeType !== 'video_generation') continue
    hasDownstreamVideo = true
    pushUnique(target.data.model ?? defaultVideoModelKey)
  }
  if (!hasDownstreamVideo) {
    pushUnique(defaultVideoModelKey)
  }

  const warnings: VideoCropSizeWarning[] = []
  for (const key of modelKeys) {
    const model = models.find(item => item.kind === 'video' && item.key === key)
    if (!model) continue
    const minWidth = model.capabilities?.minInputImageWidth
    const minHeight = model.capabilities?.minInputImageHeight
    if (minWidth === undefined && minHeight === undefined) continue
    const requiredW = minWidth ?? 1
    const requiredH = minHeight ?? 1
    if (rect.width < requiredW || rect.height < requiredH) {
      warnings.push({
        modelKey: model.key,
        modelName: model.displayName,
        minWidth: requiredW,
        minHeight: requiredH,
      })
    }
  }
  return warnings
}
