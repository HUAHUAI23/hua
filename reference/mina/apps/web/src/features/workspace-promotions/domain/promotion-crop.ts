import type { WorkspacePromotionCrop } from '@mina/contracts/modules/workspace-promotions'

export interface ImageSize { width: number; height: number }
export const PROMOTION_ASPECT = 4 / 3
export const PROMOTION_EXPORT_WIDTH = 960

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const maxWidth = (image: ImageSize) => Math.min(image.width, image.height * PROMOTION_ASPECT)

export const maxZoom = (image: ImageSize): number => clamp(maxWidth(image) / Math.min(64, maxWidth(image)), 1, 12)

export const clampCrop = (image: ImageSize, crop: WorkspacePromotionCrop): WorkspacePromotionCrop => {
  const width = clamp(crop.width, maxWidth(image) / maxZoom(image), maxWidth(image))
  const height = width / PROMOTION_ASPECT
  return {
    x: clamp(crop.x, 0, image.width - width),
    y: clamp(crop.y, 0, image.height - height),
    width,
    height,
  }
}

export const initialCrop = (image: ImageSize): WorkspacePromotionCrop => {
  const width = maxWidth(image)
  const height = width / PROMOTION_ASPECT
  return clampCrop(image, { x: (image.width - width) / 2, y: (image.height - height) / 2, width, height })
}

export const zoomOf = (image: ImageSize, crop: WorkspacePromotionCrop): number => maxWidth(image) / crop.width

export const zoomCrop = (image: ImageSize, crop: WorkspacePromotionCrop, zoom: number): WorkspacePromotionCrop => {
  const width = maxWidth(image) / clamp(zoom, 1, maxZoom(image))
  const height = width / PROMOTION_ASPECT
  return clampCrop(image, { x: crop.x + (crop.width - width) / 2, y: crop.y + (crop.height - height) / 2, width, height })
}

export const panCrop = (image: ImageSize, crop: WorkspacePromotionCrop, dx: number, dy: number, frameWidth: number): WorkspacePromotionCrop => {
  const scale = crop.width / frameWidth
  return clampCrop(image, { ...crop, x: crop.x - dx * scale, y: crop.y - dy * scale })
}

export const imagePlacement = (image: ImageSize, crop: WorkspacePromotionCrop, frameWidth: number, frameAt = 0, frameTop = frameAt / PROMOTION_ASPECT) => {
  const scale = frameWidth / crop.width
  return {
    left: frameAt - crop.x * scale,
    top: frameTop - crop.y * scale,
    width: image.width * scale,
    height: image.height * scale,
  }
}

export async function renderPromotionCrop(source: Blob, crop: WorkspacePromotionCrop): Promise<Blob> {
  const bitmap = await createImageBitmap(source)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = PROMOTION_EXPORT_WIDTH
    canvas.height = Math.round(PROMOTION_EXPORT_WIDTH / PROMOTION_ASPECT)
    const context = canvas.getContext('2d')
    if (!context) throw new Error('Could not prepare the promotion image.')
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, crop.x, crop.y, crop.width, crop.height, 0, 0, canvas.width, canvas.height)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not export the promotion image.')), 'image/webp', 0.9))
  } finally {
    bitmap.close()
  }
}
