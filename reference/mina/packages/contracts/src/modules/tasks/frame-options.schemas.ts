import { z } from 'zod'

/**
 * How a model lets a caller choose the frame of what it generates. Every
 * provider so far offers the same two axes — a resolution and an aspect ratio —
 * and disagrees only on where they live: some keep one parameter per axis
 * (`ratioKey` set), others fold the pair into a single size string (`sizes`
 * set, e.g. Seedream's `2304x1728`). Stating the shape as data is what lets one
 * picker serve the canvas, the account defaults and any model added later,
 * instead of each surface growing a branch per model id.
 */
export const FrameOptionSchema = z.object({
  label: z.string().min(1),
  value: z.string().min(1),
})

export const FrameSelectorSchema = z.object({
  /** Parameter holding the ratio. Absent when `sizes` folds it into the size. */
  ratioKey: z.string().min(1).optional(),
  ratios: z.array(FrameOptionSchema).default([]),
  /** Parameter holding the resolution, or the folded size for folded selectors. */
  resolutionKey: z.string().min(1),
  resolutions: z.array(FrameOptionSchema).default([]),
  /** Folded selectors only: resolution → ratio → the value to store. */
  sizes: z.record(z.string(), z.record(z.string(), z.string())).optional(),
})

export type FrameOption = z.infer<typeof FrameOptionSchema>
export type FrameSelector = z.infer<typeof FrameSelectorSchema>

export interface FrameSelection {
  /** The stored value when the grid cannot express it, e.g. a custom size. */
  custom?: string
  ratio?: string
  resolution: string
}

export const frameOptions = (values: readonly string[]): FrameOption[] =>
  values.map((value) => ({ label: value, value }))

/** One parameter per axis: Seedance's `ratio`/`resolution`, Veo's `aspectRatio`. */
export const splitFrameSelector = (input: {
  ratioKey: string
  ratios: readonly string[]
  resolutionKey: string
  resolutions: readonly string[]
}): FrameSelector => ({
  ratioKey: input.ratioKey,
  ratios: frameOptions(input.ratios),
  resolutionKey: input.resolutionKey,
  resolutions: frameOptions(input.resolutions),
})

/**
 * Both axes in one parameter, resolved through a table. The same label means
 * different pixels from one model to the next — Seedream 5.0 Pro's `2K · 4:3` is
 * 2368x1776 — so every model brings its own table.
 */
export const foldedFrameSelector = (input: {
  ratios?: readonly string[]
  resolutionKey: string
  sizes: Readonly<Record<string, Readonly<Record<string, string>>>>
}): FrameSelector => {
  const resolutions = Object.keys(input.sizes)
  const ratios = input.ratios
    ?? [...new Set(resolutions.flatMap((resolution) => Object.keys(input.sizes[resolution] ?? {})))]
  return {
    ratios: frameOptions(ratios),
    resolutionKey: input.resolutionKey,
    resolutions: frameOptions(resolutions),
    sizes: Object.fromEntries(resolutions.map((resolution) => [resolution, { ...input.sizes[resolution] }])),
  }
}

/** A narrower copy, for models that drop a resolution or pin the ratio. */
export const filterFrameSelector = (
  selector: FrameSelector,
  limits: { ratios?: readonly string[]; resolutions?: readonly string[] },
): FrameSelector => {
  const ratios = limits.ratios
  const resolutions = limits.resolutions
  return {
    ...selector,
    ...(ratios ? { ratios: selector.ratios.filter((option) => ratios.includes(option.value)) } : {}),
    ...(resolutions ? { resolutions: selector.resolutions.filter((option) => resolutions.includes(option.value)) } : {}),
  }
}

/** What a folded selector stores for one cell, or undefined when it has none. */
export const frameSizeFor = (
  selector: FrameSelector,
  resolution: string,
  ratio: string | undefined,
): string | undefined => (ratio ? selector.sizes?.[resolution]?.[ratio] : undefined)

export const readFrameSelection = (
  selector: FrameSelector,
  params: Readonly<Record<string, unknown>>,
): FrameSelection => {
  const stored = params[selector.resolutionKey]
  const storedValue = typeof stored === 'string' && stored.length > 0 ? stored : undefined
  const fallback = selector.resolutions[0]?.value ?? ''

  if (selector.ratioKey) {
    const ratio = params[selector.ratioKey]
    return {
      resolution: storedValue ?? fallback,
      ...(typeof ratio === 'string' && ratio.length > 0 ? { ratio } : {}),
    }
  }

  if (storedValue && selector.resolutions.some((option) => option.value === storedValue)) {
    return { resolution: storedValue }
  }
  for (const option of selector.resolutions) {
    const row = selector.sizes?.[option.value] ?? {}
    const ratio = Object.keys(row).find((key) => row[key] === storedValue)
    if (ratio) {
      return { ratio, resolution: option.value }
    }
  }
  return { resolution: fallback, ...(storedValue ? { custom: storedValue } : {}) }
}

/** The parameters to merge so the model generates `selection`. */
export const frameSelectionPatch = (
  selector: FrameSelector,
  selection: FrameSelection,
): Record<string, string> => {
  if (selector.ratioKey) {
    return {
      [selector.resolutionKey]: selection.resolution,
      ...(selection.ratio ? { [selector.ratioKey]: selection.ratio } : {}),
    }
  }
  return {
    [selector.resolutionKey]: frameSizeFor(selector, selection.resolution, selection.ratio) ?? selection.resolution,
  }
}
