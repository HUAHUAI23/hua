export interface ImageViewTransform {
  scale: number
  x: number
  y: number
}

export interface ImageViewSize {
  width: number
  height: number
}

export const fitImageTransform: ImageViewTransform = { scale: 1, x: 0, y: 0 }
export const maxImageZoom = 8

export function constrainImageTransform(transform: ImageViewTransform, viewport: ImageViewSize, image: ImageViewSize): ImageViewTransform {
  const scale = Math.min(maxImageZoom, Math.max(1, transform.scale))
  if (!image.width || !image.height || !viewport.width || !viewport.height) return fitImageTransform
  const fit = Math.min(viewport.width / image.width, viewport.height / image.height)
  const maxX = Math.max(0, (image.width * fit * scale - viewport.width) / 2)
  const maxY = Math.max(0, (image.height * fit * scale - viewport.height) / 2)
  return { scale, x: Math.min(maxX, Math.max(-maxX, transform.x)), y: Math.min(maxY, Math.max(-maxY, transform.y)) }
}

// Keep the image point under the cursor stationary as the scale changes.
export function zoomImageAt(transform: ImageViewTransform, scale: number, point: { x: number; y: number }, viewport: ImageViewSize, image: ImageViewSize): ImageViewTransform {
  const nextScale = Math.min(maxImageZoom, Math.max(1, scale))
  const ratio = nextScale / transform.scale
  return constrainImageTransform({ scale: nextScale, x: point.x - (point.x - transform.x) * ratio, y: point.y - (point.y - transform.y) * ratio }, viewport, image)
}
