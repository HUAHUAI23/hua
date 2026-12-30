/** Resolve the frame axes declared by a generation model, including combined pixel sizes. */
import type { CanvasGenerationChoice, CanvasSnapshot } from '@hua/canvas'
import { ModelKeySchema, type durationOptions, type CanvasNode, type ModelKey } from '@hua/contracts'
import { z } from 'zod'
import type { ModelParamField, ModelParamsUi, ModelRegistry, ModelSpec } from './index.ts'

/** @returns The model's controls, falling back to the declared input fields for schema-only models. */
export function modelParamsUi(spec: ModelSpec, fieldsSchema?: Record<string, unknown>): ModelParamsUi {
  if (spec.ui) return spec.ui
  const properties = fieldsSchema ?? z.toJSONSchema(spec.paramsSchema, { io: 'input' }).properties
  const defaults: Record<string, string | number | boolean> = {}
  const fields: ModelParamField[] = []
  if (!properties) return { defaults, fields }
  for (const [key, raw] of Object.entries(properties)) {
    if (key === 'prompt' || !raw || typeof raw !== 'object') continue
    const prop = raw as {
      enum?: unknown[]
      type?: unknown
      default?: unknown
      minimum?: unknown
      maximum?: unknown
    }
    const defaultValue = typeof prop.default === 'string' || typeof prop.default === 'number' || typeof prop.default === 'boolean'
      ? prop.default
      : undefined
    if (defaultValue !== undefined) defaults[key] = defaultValue
    if (Array.isArray(prop.enum)) {
      const options = prop.enum
        .filter((item): item is string | number => typeof item === 'string' || typeof item === 'number')
        .map(value => ({ label: String(value), value: String(value) }))
      if (options.length) {
        fields.push({
          key,
          label: key,
          kind: 'select',
          section: 'basic',
          ...(defaultValue !== undefined ? { defaultValue } : {}),
          options,
        })
      }
      continue
    }
    const min = typeof prop.minimum === 'number' ? prop.minimum : undefined
    const max = typeof prop.maximum === 'number' ? prop.maximum : undefined
    if (prop.type === 'boolean') {
      fields.push({ key, label: key, kind: 'boolean', section: 'basic', ...(defaultValue !== undefined ? { defaultValue } : {}) })
    } else if (prop.type === 'integer') {
      fields.push({
        key,
        label: key,
        kind: 'integer',
        section: 'basic',
        ...(defaultValue !== undefined ? { defaultValue } : {}),
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
        step: 1,
      })
    } else if (prop.type === 'number') {
      fields.push({
        key,
        label: key,
        kind: 'number',
        section: 'basic',
        ...(defaultValue !== undefined ? { defaultValue } : {}),
        ...(min !== undefined ? { min } : {}),
        ...(max !== undefined ? { max } : {}),
      })
    } else if (prop.type === 'string') {
      fields.push({ key, label: key, kind: 'text', section: 'basic', ...(defaultValue !== undefined ? { defaultValue } : {}) })
    }
  }
  return { defaults, fields }
}

type Params = Readonly<Record<string, unknown>>

/** @returns The saved model's frame table when a different model is requested. */
export function sourceFrameUi(models: ModelRegistry | undefined, choice: CanvasGenerationChoice | undefined, target: ModelKey | undefined) {
  if (!choice || choice.model === target) return
  const key = ModelKeySchema.parse(choice.model)
  return models?.has(key) ? modelParamsUi(models.get(key)) : undefined
}

/** @returns Tool guidance without presenting automatic timing as a negative shot length. */
export function durationHint({ seconds, automatic }: NonNullable<ReturnType<typeof durationOptions>>) {
  const choices = seconds.length ? '可选时长（秒）' + seconds.join('、') : ''
  return [choices, automatic && '自动（-1）'].filter(Boolean).join('，') || '当前配置没有可用时长'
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
  params: Extract<CanvasNode['data'], { nodeType: 'video_generation' }>['params'], ui?: ModelParamsUi, source?: ModelParamsUi,
) {
  const selected = model ?? (choice && ModelKeySchema.parse(choice.model))
  const differences: string[] = []
  const resolved = { ...params }
  if (choice && choice.model !== selected) {
    differences.push(`model: ${choice.model} → ${selected}`)
    const before = frameDetails(source, choice.params)
    const frame = ui?.frame
    // Different providers may spell the same axes differently or encode both in one size.
    for (const axis of ['resolution', 'ratio'] as const) {
      const aliases = axis === 'resolution' ? ['resolution', 'imageSize', 'size'] : ['ratio', 'aspectRatio']
      const field = ui?.fields.find(item => aliases.includes(item.key))
      const key = (axis === 'resolution' ? frame?.resolutionKey : frame?.ratioKey) ?? field?.key
      if (!key || Object.hasOwn(params, key)) continue
      const options = (axis === 'resolution' ? frame?.resolutions : frame?.ratios) ?? field?.options
      const value = before[axis]
      if (axis === 'resolution' && frame?.sizes) {
        const size = value && before.ratio && frame.sizes[value]?.[before.ratio]
        if (size) resolved[key] = size
        else if (value && Object.values(frame.sizes).some(row => Object.values(row).includes(value))) resolved[key] = value
      } else if (value && options?.some(item => item.value === value)) resolved[key] = value
    }
    const after = frameDetails(ui, resolved)
    for (const axis of ['resolution', 'ratio'] as const) {
      if (before[axis] && before[axis] !== after[axis]) differences.push(`${axis}: ${before[axis]} → ${after[axis] ?? 'auto'}`)
    }
  } else if (choice) {
    const defaults = choice.params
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
    const { params } = resolveCanvasGeneration(choice, key, data.params, models.has(key) ? modelParamsUi(models.get(key)) : undefined, sourceFrameUi(models, choice, key))
    return { ...node, data: { ...data, model: key, params } }
  }) }
}
