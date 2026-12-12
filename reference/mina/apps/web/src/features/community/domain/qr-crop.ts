import type { CommunityCrop } from '@mina/contracts/modules/community'

/** A square cut from an image, in the image's own pixels. All moves keep it inside the image. */
export interface ImageSize { width: number; height: number }

/** The smallest square worth keeping: a code cut tighter than this would not scan. */
export const MIN_CROP_PX = 64
/** Codes are stored at this size, as PNG: lossless edges scan best. */
export const QR_EXPORT_PX = 720
/** How far in the slider zooms beyond the whole short side. */
export const MAX_ZOOM = 8

const clamp = (value: number, min: number, max: number) => Math.min(max, Math.max(min, value))
const shortSide = (image: ImageSize) => Math.min(image.width, image.height)

export const maxZoom = (image: ImageSize): number => clamp(shortSide(image) / Math.min(MIN_CROP_PX, shortSide(image)), 1, MAX_ZOOM)

export const clampCrop = (image: ImageSize, crop: CommunityCrop): CommunityCrop => {
  const size = clamp(crop.size, shortSide(image) / maxZoom(image), shortSide(image))
  return { size, x: clamp(crop.x, 0, image.width - size), y: clamp(crop.y, 0, image.height - size) }
}

/**
 * Where a cut starts: most of the width, centred. Shared posters put the code in the middle, so
 * this is usually a small nudge away.
 */
export const initialCrop = (image: ImageSize): CommunityCrop => {
  const size = Math.min(image.width * 0.7, image.height)
  return clampCrop(image, { size, x: (image.width - size) / 2, y: (image.height - size) / 2 })
}

/** 1 is the whole short side in the frame; larger is closer. */
export const zoomOf = (image: ImageSize, crop: CommunityCrop): number => shortSide(image) / crop.size

/** Zooms about the frame's centre, so what is in the middle stays there. */
export const zoomCrop = (image: ImageSize, crop: CommunityCrop, zoom: number): CommunityCrop => {
  const size = shortSide(image) / clamp(zoom, 1, maxZoom(image))
  const cx = crop.x + crop.size / 2
  const cy = crop.y + crop.size / 2
  return clampCrop(image, { size, x: cx - size / 2, y: cy - size / 2 })
}

/** Dragging the image by screen pixels moves the cut the other way, scaled to the frame. */
export const panCrop = (image: ImageSize, crop: CommunityCrop, dx: number, dy: number, framePx: number): CommunityCrop => {
  const perScreenPx = crop.size / framePx
  return clampCrop(image, { ...crop, x: crop.x - dx * perScreenPx, y: crop.y - dy * perScreenPx })
}

/** How to place the whole image so the cut fills a frame of `framePx` at offset `frameAt`. */
export const imagePlacement = (image: ImageSize, crop: CommunityCrop, framePx: number, frameAt = 0) => {
  const scale = framePx / crop.size
  return { left: frameAt - crop.x * scale, top: frameAt - crop.y * scale, width: image.width * scale, height: image.height * scale }
}

/** Renders the cut as a square PNG. */
export async function renderCrop(source: Blob, crop: CommunityCrop): Promise<Blob> {
  const bitmap = await createImageBitmap(source)
  try {
    const canvas = document.createElement('canvas')
    canvas.width = QR_EXPORT_PX
    canvas.height = QR_EXPORT_PX
    const context = canvas.getContext('2d')!
    context.imageSmoothingQuality = 'high'
    context.drawImage(bitmap, crop.x, crop.y, crop.size, crop.size, 0, 0, QR_EXPORT_PX, QR_EXPORT_PX)
    return await new Promise<Blob>((resolve, reject) => canvas.toBlob(blob => blob ? resolve(blob) : reject(new Error('Could not export the code.')), 'image/png'))
  } finally {
    bitmap.close()
  }
}
