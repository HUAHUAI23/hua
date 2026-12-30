/** Serializable model constraints shared by the canvas controls, assistant and shot compiler. */

/** Matching conditions restrict a model's declared duration choices. */
export interface VideoDurationLimit {
  readonly resolution?: string
  readonly referenceImages?: boolean
  readonly taskType?: string
  readonly values: readonly number[]
}

interface TimingControls {
  readonly defaults: Readonly<Record<string, unknown>>
  readonly fields: readonly {
    readonly key: string
    readonly min?: number
    readonly max?: number
    readonly step?: number
    readonly options?: readonly { readonly value: string }[]
    readonly durationLimits?: readonly VideoDurationLimit[]
  }[]
}

/** @returns The positive clip lengths and the separate automatic mode, if declared. */
export function durationOptions(ui?: TimingControls, params: Readonly<Record<string, unknown>> = {}, referenceImages = false) {
  const field = ui?.fields.find(item => item.key === 'durationSeconds')
  if (!field) return
  const { min, max, step = 1 } = field
  let values = field.options?.map(option => Number(option.value))
  if (!values?.length) {
    if (min === undefined || max === undefined || ![min, max, step].every(n => Number.isSafeInteger(n) && n > 0)) return
    const length = Math.floor((max - min) / step) + 1
    if (length > 10_000) throw new RangeError('Too many video duration options')
    values = Array.from({ length }, (_, i) => min + i * step)
  }
  const current = { ...ui?.defaults, ...params }
  for (const limit of field.durationLimits ?? []) {
    if (limit.resolution !== undefined && limit.resolution !== current.resolution) continue
    if (limit.referenceImages !== undefined && limit.referenceImages !== referenceImages) continue
    if (limit.taskType !== undefined && limit.taskType !== current.omniReferenceTaskType) continue
    values = values.filter(n => limit.values.includes(n))
  }
  return { seconds: values.filter(n => Number.isSafeInteger(n) && n > 0), automatic: values.includes(-1) }
}

type Options = ReturnType<typeof durationOptions>

/** @returns Whether the explicit value is a supported length or the model's automatic sentinel. */
export function allowsDuration(options: Options, value: unknown) {
  return !options || value === undefined || (typeof value === 'number' &&
    (value === -1 ? options.automatic : options.seconds.includes(value)))
}
