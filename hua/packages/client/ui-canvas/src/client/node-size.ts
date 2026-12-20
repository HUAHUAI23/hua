/** Canvas dimensions in flow coordinates. Explicit Host frames take precedence. */
import type { CanvasNode } from '@hua/contracts'
import { canvasNodeSizes as nodeSizes } from '@hua/canvas-yjs/types'

export { nodeSizes }

function parseRatio(value: unknown, pattern: RegExp) {
  if (typeof value !== 'string') return
  const match = pattern.exec(value.trim())
  if (!match) return
  const ratio = Number(match[1]) / Number(match[2])
  return Number.isFinite(ratio) && ratio > 0 ? ratio : undefined
}

const aspectPattern = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/
const sizePattern = /^(\d+(?:\.\d+)?)\s*[xX]\s*(\d+(?:\.\d+)?)$/

/** Expand a default media frame to match its upload dimensions or generation parameters. */
export function nodeSize(data: CanvasNode['data'] | Pick<Extract<CanvasNode['data'], { nodeType: 'local_upload' }>, 'nodeType' | 'media'>, fallback: { w: number; h: number } = nodeSizes[data.nodeType]) {
  let ratio: number | undefined
  if (data.nodeType === 'local_upload') {
    const { width, height } = data.media ?? {}
    if (width && height) ratio = Math.min(3.25, Math.max(0.5, width / height))
  } else if (data.nodeType === 'image_generation' || data.nodeType === 'video_generation') {
    const { params } = data
    ratio = parseRatio(params.aspectRatio, aspectPattern) ?? parseRatio(params.ratio, aspectPattern)
      ?? parseRatio(params.size, sizePattern) ?? parseRatio(params.imageSize, sizePattern)
      ?? parseRatio(params.resolution, sizePattern)
  }
  if (!ratio) return fallback
  const h = Math.round(fallback.w / ratio)
  return Number.isSafeInteger(h) && h > 0 ? { w: fallback.w, h } : fallback
}
