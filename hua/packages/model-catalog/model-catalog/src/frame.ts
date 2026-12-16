/** Output frame selector builders shared across image and video model definitions. */

import type { ModelFrameSelector, ModelParamOption } from '@hua/generation'

/**
 * Build label/value option pairs from literal parameter strings.
 * @param values - Supported literal parameter values.
 * @returns Option entries preserving the input order.
 */
export function frameOptions(values: readonly string[]): readonly ModelParamOption[] {
  return values.map(value => ({ label: value, value }))
}

/**
 * Build a two-parameter frame selector whose ratio and resolution occupy separate keys.
 * @param input - Ratio and resolution parameter keys and allowed option lists.
 * @returns Frame selector metadata for split ratio/resolution pickers.
 */
export function splitFrameSelector(input: {
  readonly ratioKey: string
  readonly ratios: readonly string[]
  readonly resolutionKey: string
  readonly resolutions: readonly string[]
}): ModelFrameSelector {
  return {
    ratioKey: input.ratioKey,
    ratios: frameOptions(input.ratios),
    resolutionKey: input.resolutionKey,
    resolutions: frameOptions(input.resolutions),
  }
}

/**
 * Build a single-parameter frame selector that maps resolution and ratio pairs to concrete size values.
 * @param input - Target size key, optional ratio order, and resolution-to-ratio size matrix.
 * @returns Folded frame selector metadata with a defensive copy of the size table.
 */
export function foldedFrameSelector(input: {
  readonly ratios?: readonly string[]
  readonly resolutionKey: string
  readonly sizes: Readonly<Record<string, Readonly<Record<string, string>>>>
}): ModelFrameSelector {
  const resolutions = Object.keys(input.sizes)
  const ratios = input.ratios ?? [
    ...new Set(resolutions.flatMap(resolution => Object.keys(input.sizes[resolution] ?? {}))),
  ]
  return {
    ratios: frameOptions(ratios),
    resolutionKey: input.resolutionKey,
    resolutions: frameOptions(resolutions),
    sizes: Object.fromEntries(resolutions.map(resolution => [resolution, { ...input.sizes[resolution] }])),
  }
}

/**
 * Narrow an existing frame selector to a model-specific subset of ratios or resolutions.
 * @param selector - Base frame selector to filter.
 * @param limits - Optional allowed ratio or resolution values.
 * @returns A filtered copy of the selector.
 */
export function filterFrameSelector(
  selector: ModelFrameSelector,
  limits: { readonly ratios?: readonly string[]; readonly resolutions?: readonly string[] },
): ModelFrameSelector {
  const ratios = limits.ratios === undefined
    ? selector.ratios.map(option => ({ ...option }))
    : selector.ratios.filter(option => limits.ratios?.includes(option.value)).map(option => ({ ...option }))
  const resolutions = limits.resolutions === undefined
    ? selector.resolutions.map(option => ({ ...option }))
    : selector.resolutions.filter(option => limits.resolutions?.includes(option.value)).map(option => ({ ...option }))
  const sizes = selector.sizes === undefined
    ? undefined
    : Object.fromEntries(
      resolutions
        .map(option => [
          option.value,
          selector.sizes !== undefined && Object.hasOwn(selector.sizes, option.value)
            ? selector.sizes[option.value]
            : undefined,
        ] as const)
        .filter((entry): entry is readonly [string, Readonly<Record<string, string>>] => entry[1] !== undefined)
        .map(([resolution, row]) => [
          resolution,
          limits.ratios === undefined
            ? { ...row }
            : Object.fromEntries(Object.entries(row).filter(([ratio]) => limits.ratios?.includes(ratio))),
        ]),
    )
  return {
    ...(selector.ratioKey === undefined ? {} : { ratioKey: selector.ratioKey }),
    ratios,
    resolutionKey: selector.resolutionKey,
    resolutions,
    ...(sizes === undefined ? {} : { sizes }),
  }
}
