import type { TaskDraftConfig } from '@mina/contracts/modules/tasks'

import { MEDIA_GENERATION_NODE_FRAME } from './canvas-node-types'

export interface MediaNodeAspect {
  cssRatio: string
  height: number
  numericRatio: number
  width: number
}

const DEFAULT_NUMERIC_RATIO = MEDIA_GENERATION_NODE_FRAME.width / MEDIA_GENERATION_NODE_FRAME.height

const parseAspectRatio = (value: unknown): number | undefined => {
  if (typeof value !== 'string') {
    return undefined
  }
  const match = /^(\d+(?:\.\d+)?):(\d+(?:\.\d+)?)$/.exec(value.trim())
  if (!match) {
    return undefined
  }
  const width = Number.parseFloat(match[1] ?? '')
  const height = Number.parseFloat(match[2] ?? '')
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return undefined
  }
  return width / height
}

const parseSizeRatio = (value: unknown): number | undefined => {
  if (typeof value !== 'string') {
    return undefined
  }
  const match = /^(\d+(?:\.\d+)?)\s*[xX]\s*(\d+(?:\.\d+)?)$/.exec(value.trim())
  if (!match) {
    return undefined
  }
  const width = Number.parseFloat(match[1] ?? '')
  const height = Number.parseFloat(match[2] ?? '')
  if (!Number.isFinite(width) || !Number.isFinite(height) || width <= 0 || height <= 0) {
    return undefined
  }
  return width / height
}

const numericRatioFromTask = (task: TaskDraftConfig | undefined): number | undefined => {
  if (!task) {
    return undefined
  }
  return parseAspectRatio(task.params.aspectRatio)
    ?? parseAspectRatio(task.params.ratio)
    ?? parseSizeRatio(task.params.size)
    ?? parseSizeRatio(task.params.imageSize)
    ?? parseSizeRatio(task.params.resolution)
}

const mediaNodeAspect = (numericRatio: number): MediaNodeAspect => {
  const width = MEDIA_GENERATION_NODE_FRAME.width
  const height = Math.round(width / numericRatio)
  return {
    cssRatio: `${numericRatio}`,
    height,
    numericRatio,
    width,
  }
}

export const mediaNodeAspectFromTask = (
  task: TaskDraftConfig | undefined,
): MediaNodeAspect => mediaNodeAspect(numericRatioFromTask(task) ?? DEFAULT_NUMERIC_RATIO)

export const mediaNodeAspectFromDimensions = (
  width: number | undefined,
  height: number | undefined,
): MediaNodeAspect => mediaNodeAspect(
  width && height && Number.isFinite(width) && Number.isFinite(height) && width > 0 && height > 0
    // Ordinary media follows its actual aspect. Extreme panoramas/long images
    // fit inside a bounded frame with object-contain, preserving the entire image.
    ? Math.min(3.25, Math.max(0.5, width / height))
    : DEFAULT_NUMERIC_RATIO,
)
