/** A frame is stored either as two independent fields or as one pixel size. */
import type { ModelFrameSelector } from '../types.ts'

interface FrameSelection {
  resolution: string
  ratio?: string
  custom?: string
}

/** Preserve unlisted pixel sizes until the user chooses a preset. */
export function readFrameSelection(frame: ModelFrameSelector, params: Readonly<Record<string, unknown>>): FrameSelection {
  const stored = params[frame.resolutionKey]
  const value = typeof stored === 'string' && stored ? stored : undefined
  const fallback = frame.resolutions[0]?.value ?? ''
  if (frame.ratioKey) {
    const ratio = params[frame.ratioKey]
    return { resolution: value ?? fallback, ...(typeof ratio === 'string' && ratio ? { ratio } : {}) }
  }
  if (value && frame.resolutions.some(option => option.value === value)) return { resolution: value }
  for (const { value: resolution } of frame.resolutions) {
    const row = frame.sizes?.[resolution] ?? {}
    const ratio = Object.keys(row).find(key => row[key] === value)
    if (ratio) return { ratio, resolution }
  }
  return { resolution: fallback, ...(value ? { custom: value } : {}) }
}

/** Write both axes in a single node edit, falling back to the tier for a missing matrix cell. */
export function frameSelectionPatch(frame: ModelFrameSelector, { resolution, ratio }: FrameSelection): Record<string, string> {
  if (frame.ratioKey) {
    return { [frame.resolutionKey]: resolution, ...(ratio ? { [frame.ratioKey]: ratio } : {}) }
  }
  return { [frame.resolutionKey]: (ratio && frame.sizes?.[resolution]?.[ratio]) || resolution }
}
