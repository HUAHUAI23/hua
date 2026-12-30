/** Resolve the frame axes declared by a generation model, including combined pixel sizes. */
import type { CanvasGenerationChoice, CanvasSnapshot } from '@hua/canvas'
import { ModelKeySchema, type CanvasNode, type ModelKey } from '@hua/contracts'
import type { ModelParamsUi, ModelRegistry } from './index.ts'

type Params = Readonly<Record<string, unknown>>

/** @returns Positive shot lengths in seconds. Negative automatic modes are not shot lengths. */
export function supportedDurations(ui?: ModelParamsUi): number[] {
  const field = ui?.fields.find(item => item.key === 'durationSeconds')
  const seconds = field?.options?.map(option => Number(option.value)).filter(n => Number.isSafeInteger(n) && n > 0)
  if (seconds?.length) return seconds
  if (!field?.min || !field.max) return []
  const { min, max, step = 1 } = field
  if (![min, max, step].every(n => Number.isSafeInteger(n) && n > 0)) return []
  const length = Math.floor((max - min) / step) + 1
  if (length > 10_000) throw new RangeError('Too many video duration options')
  return Array.from({ length }, (_, i) => min + i * step)
}

function frameKeys(ui?: ModelParamsUi) {
  const keys = new Set(['resolution', 'size', 'imageSize', 'ratio', 'aspectRatio'])
  if (ui?.frame) {
    keys.add(ui.frame.resolutionKey)
    if (ui.frame.ratioKey) keys.add(ui.frame.ratioKey)
  }
  return keys
}

/** @returns The resolved size, aspect ratio and duration without prompt text or input references. */
export function frameDetails(ui: ModelParamsUi | undefined, params: Params) {
  const current = { ...ui?.defaults, ...params }
  const frame = ui?.frame
  const value = frame ? current[frame.resolutionKey] : current.resolution ?? current.imageSize ?? current.size
  const ratio = frame?.ratioKey ? current[frame.ratioKey] : current.ratio ?? current.aspectRatio
  const duration = current.durationSeconds
  const timing = typeof duration === 'number' && duration > 0 ? { duration } : {}
  for (const [resolution, row] of Object.entries(frame?.sizes ?? {})) {
    const match = Object.keys(row).find(key => row[key] === value)
    if (match) return { resolution, ratio: match, ...timing }
  }
  const pixels = typeof value === 'string' && /^(\d+)[x×](\d+)$/u.exec(value)
  function gcd(a: number, b: number): number { return b ? gcd(b, a % b) : a }
  if (pixels && !ratio) {
    const w = Number(pixels[1])
    const h = Number(pixels[2])
    const factor = gcd(w, h)
    if (factor) return { resolution: value, ratio: `${w / factor}:${h / factor}`, ...timing }
  }
  return {
    ...(typeof value === 'string' && { resolution: value }),
    ...(typeof ratio === 'string' && { ratio }),
    ...timing,
  }
}

/** Fill only the shared frame axes. Other UI choices, particularly reference duration, belong to manual creation. */
export function resolveCanvasGeneration(
  choice: CanvasGenerationChoice | undefined, model: ModelKey | undefined,
  params: Extract<CanvasNode['data'], { nodeType: 'video_generation' }>['params'], ui?: ModelParamsUi,
) {
  const selected = model ?? (choice && ModelKeySchema.parse(choice.model))
  const differences: string[] = []
  const resolved = { ...params }
  if (choice && choice.model !== selected) differences.push(`model: ${choice.model} → ${selected}`)
  else if (choice) {
    const defaults = { ...ui?.defaults, ...choice.params }
    for (const key of frameKeys(ui)) {
      const value = defaults[key]
      if (value === undefined) continue
      if (!Object.hasOwn(params, key)) resolved[key] = value
      else if (params[key] !== value) differences.push(`${key}: ${String(value)} → ${JSON.stringify(params[key])}`)
    }
  }
  return { model: selected, params: resolved, differences }
}

/** Project only the target nodes for an assistant quote or run. The saved drafts stay unchanged. */
export function withCanvasDefaults(snapshot: CanvasSnapshot, models: ModelRegistry, ids: ReadonlySet<string>): CanvasSnapshot {
  const defaults = snapshot.generationDefaults
  if (!defaults) return snapshot
  return { ...snapshot, nodes: snapshot.nodes.map(node => {
    const { data } = node
    if (!ids.has(node.id) || !('mediaView' in data)) return node
    const choice = defaults[data.nodeType === 'image_generation' ? 'image' : 'video']
    if (!choice) return node
    const key = data.model ?? ModelKeySchema.parse(choice.model)
    const { params } = resolveCanvasGeneration(choice, key, data.params, models.has(key) ? models.get(key).ui : undefined)
    return { ...node, data: { ...data, model: key, params } }
  }) }
}
