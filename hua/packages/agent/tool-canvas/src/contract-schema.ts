/**
 * Derive model-facing tool parameter schemas and generation-model parameter validation
 * directly from @hua/contracts and @hua/generation so new node types or fields propagate automatically.
 */

import type { ObjectValueSchemaSpec, ParameterPropertySpec, ParameterSchemaSpec, ValueSchemaSpec } from '@deepseek-ai/dsh-tools'
import type { ModelKey } from '@hua/contracts'
import { durationOptions, allowsDuration, ModelKeySchema, SlotItemIdSchema } from '@hua/contracts'
import { durationHint, modelParamsUi, type GenerationService, type ModelSpec } from '@hua/generation'
import { newSlotItemId } from '@hua/ids'
import { z } from 'zod'
import { CanvasToolError } from './tool-utils.ts'

/** Minimal Generation Service view needed for model & parameter validation on draft edits. */
export type GenerationModelLookup = Pick<GenerationService, 'models'>

/** Object schema with a guaranteed property map so `InferArgs` infers a string-keyed JSON record. */
export type DerivedObjectSchemaSpec = ObjectValueSchemaSpec & {
  readonly properties: ParameterSchemaSpec
}

interface JsonSchemaLike {
  readonly $ref?: string
  readonly $defs?: Readonly<Record<string, JsonSchemaLike>>
  readonly type?: string | readonly string[]
  readonly const?: unknown
  readonly enum?: readonly unknown[]
  readonly oneOf?: readonly JsonSchemaLike[]
  readonly anyOf?: readonly JsonSchemaLike[]
  readonly items?: JsonSchemaLike
  readonly properties?: Readonly<Record<string, JsonSchemaLike>>
  readonly propertyNames?: JsonSchemaLike
  readonly required?: readonly string[]
  readonly additionalProperties?: boolean | JsonSchemaLike
  readonly minimum?: number
  readonly maximum?: number
  readonly exclusiveMinimum?: number
  readonly exclusiveMaximum?: number
}

interface ConvertOptions {
  readonly omitKeys?: ReadonlySet<string>
  readonly optionalKeys?: ReadonlySet<string>
  /** Property names made optional when converting nested MediaSlotItem-like objects. */
  readonly optionalNestedKeys?: ReadonlySet<string>
}

function isSchemaRecord(value: unknown): value is JsonSchemaLike {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function combineSpecs(specs: readonly ValueSchemaSpec[], description?: string): ValueSchemaSpec {
  const unique: ValueSchemaSpec[] = []
  const seen = new Set<string>()
  for (const spec of specs) {
    const branches = 'oneOf' in spec ? spec.oneOf : [spec]
    for (const branch of branches) {
      const key = JSON.stringify(branch)
      if (seen.has(key)) continue
      seen.add(key)
      unique.push(branch)
    }
  }
  const [first, second, ...rest] = unique
  const base: ValueSchemaSpec = first === undefined
    ? { type: 'json' }
    : second === undefined
      ? first
      : { oneOf: [first, second, ...rest] }
  return description === undefined ? base : { ...base, description }
}

function convertNode(
  node: JsonSchemaLike,
  defs: Readonly<Record<string, JsonSchemaLike>>,
  visiting: ReadonlySet<string>,
  options: ConvertOptions,
  depth: number,
): ValueSchemaSpec {
  if (typeof node.$ref === 'string') {
    if (visiting.has(node.$ref)) return { type: 'json' }
    const prefix = '#/$defs/'
    const defName = node.$ref.startsWith(prefix) ? node.$ref.slice(prefix.length) : undefined
    const target = defName !== undefined ? defs[defName] : undefined
    if (!target) return { type: 'json' }
    const next = new Set(visiting)
    next.add(node.$ref)
    return convertNode(target, defs, next, options, depth)
  }

  const unionBranches = node.oneOf ?? node.anyOf
  if (unionBranches !== undefined && unionBranches.length > 0) {
    return combineSpecs(unionBranches.map(branch => convertNode(branch, defs, visiting, options, depth)))
  }

  if (node.type !== undefined && typeof node.type !== 'string') {
    return combineSpecs(node.type.map(scalarType => convertNode({ ...node, type: scalarType }, defs, visiting, options, depth)))
  }

  switch (node.type) {
    case 'string': {
      if (typeof node.const === 'string') return { type: 'string', const: node.const }
      const values = node.enum?.filter((item): item is string => typeof item === 'string')
      return values && values.length > 0 ? { type: 'string', enum: values } : { type: 'string' }
    }
    case 'integer':
    case 'number': {
      if (typeof node.const === 'number' && Number.isFinite(node.const)) return { type: node.type, const: node.const }
      const values = node.enum?.filter((item): item is number => typeof item === 'number' && Number.isFinite(item))
      return values && values.length > 0 ? { type: node.type, enum: values } : { type: node.type }
    }
    case 'boolean':
      return typeof node.const === 'boolean' ? { type: 'boolean', const: node.const } : { type: 'boolean' }
    case 'null':
      return { type: 'null' }
    case 'array':
      return isSchemaRecord(node.items)
        ? { type: 'array', items: convertNode(node.items, defs, visiting, options, depth + 1) }
        : { type: 'array' }
    case 'object': {
      const enumKeys = node.propertyNames?.enum?.filter((item): item is string => typeof item === 'string')
      if (enumKeys && enumKeys.length > 0 && isSchemaRecord(node.additionalProperties)) {
        return {
          type: 'object',
          additionalProperties: true,
          description: `可用键：${enumKeys.join(', ')}。`,
        }
      }
      if (node.properties) {
        const requiredSet = new Set(node.required ?? [])
        const properties: ParameterSchemaSpec = {}
        for (const [key, propNode] of Object.entries(node.properties)) {
          if (depth === 0 && options.omitKeys?.has(key)) continue
          const converted = convertNode(propNode, defs, visiting, options, depth + 1)
          const isOptional = (depth === 0 && options.optionalKeys?.has(key))
            || (depth > 0 && options.optionalNestedKeys?.has(key))
          properties[key] = requiredSet.has(key) && !isOptional
            ? { ...converted, required: true }
            : converted
        }
        return {
          type: 'object',
          additionalProperties: node.additionalProperties !== false,
          properties,
        }
      }
      return { type: 'object', additionalProperties: node.additionalProperties !== false }
    }
    default:
      return { type: 'json' }
  }
}

/**
 * Convert a Zod schema from `@hua/contracts` directly into a Harness `ValueSchemaSpec`.
 * @param schema - Authoritative Zod contract schema.
 * @param options - Optional key omission or optionality overrides.
 * @returns Model-facing tool value schema derived from the contract.
 */
export function deriveValueSpecFromZod(
  schema: z.ZodType,
  options: {
    readonly omitKeys?: readonly string[]
    readonly optionalKeys?: readonly string[]
    readonly optionalNestedKeys?: readonly string[]
    readonly description?: string
  } = {},
): ValueSchemaSpec {
  const raw = z.toJSONSchema(schema, { io: 'input' }) as JsonSchemaLike
  const converted = convertNode(raw, raw.$defs ?? {}, new Set(), {
    ...(options.omitKeys ? { omitKeys: new Set(options.omitKeys) } : {}),
    ...(options.optionalKeys ? { optionalKeys: new Set(options.optionalKeys) } : {}),
    ...(options.optionalNestedKeys ? { optionalNestedKeys: new Set(options.optionalNestedKeys) } : {}),
  }, 0)
  return options.description === undefined ? converted : { ...converted, description: options.description }
}

/**
 * Merge a Zod discriminated-union object schema into a single closed `ObjectValueSchemaSpec`
 * without duplicating shared sub-schemas across every union branch.
 * @param schema - Union or object Zod schema from `@hua/contracts`.
 * @param options - Discriminator key, omissions, optional overrides, extra properties and descriptions.
 * @returns Closed object schema containing every property declared by the contract union.
 */
export function deriveMergedObjectSpecFromZod(
  schema: z.ZodType,
  options: {
    readonly discriminator?: string
    readonly omitKeys?: readonly string[]
    readonly optionalKeys?: readonly string[]
    readonly optionalNestedKeys?: readonly string[]
    readonly descriptions?: Readonly<Record<string, string>>
    readonly extraProperties?: ParameterSchemaSpec
    readonly description?: string
  } = {},
): DerivedObjectSchemaSpec {
  const raw = z.toJSONSchema(schema, { io: 'input' }) as JsonSchemaLike
  const defs = raw.$defs ?? {}
  const branches = (raw.oneOf ?? raw.anyOf ?? [raw]).filter(item => item.type === 'object' && item.properties !== undefined)
  const omit = new Set(options.omitKeys ?? [])
  const optional = new Set(options.optionalKeys ?? [])
  const convertOpts: ConvertOptions = {
    ...(options.optionalNestedKeys ? { optionalNestedKeys: new Set(options.optionalNestedKeys) } : {}),
  }

  const allKeys: string[] = []
  const seenKeys = new Set<string>()
  for (const branch of branches) {
    for (const key of Object.keys(branch.properties ?? {})) {
      if (omit.has(key) || seenKeys.has(key)) continue
      seenKeys.add(key)
      allKeys.push(key)
    }
  }

  const properties: ParameterSchemaSpec = {}
  for (const key of allKeys) {
    const desc = options.descriptions?.[key]
    const requiredEverywhere = branches.length > 0
      && !optional.has(key)
      && branches.every(branch => (branch.required ?? []).includes(key))

    if (key === options.discriminator) {
      const literals: string[] = []
      for (const branch of branches) {
        const prop = branch.properties?.[key]
        if (typeof prop?.const === 'string' && !literals.includes(prop.const)) literals.push(prop.const)
        for (const item of prop?.enum ?? []) {
          if (typeof item === 'string' && !literals.includes(item)) literals.push(item)
        }
      }
      const spec: ValueSchemaSpec = literals.length > 0
        ? { type: 'string', enum: literals, ...(desc ? { description: desc } : {}) }
        : { type: 'string', ...(desc ? { description: desc } : {}) }
      properties[key] = requiredEverywhere ? { ...spec, required: true } : spec
      continue
    }

    const branchSpecs: ValueSchemaSpec[] = []
    for (const branch of branches) {
      const prop = branch.properties?.[key]
      if (!prop) continue
      branchSpecs.push(convertNode(prop, defs, new Set(), convertOpts, 1))
    }
    const merged = combineSpecs(branchSpecs, desc)
    const entry: ParameterPropertySpec = requiredEverywhere ? { ...merged, required: true } : merged
    properties[key] = entry
  }

  if (options.extraProperties) {
    for (const [key, prop] of Object.entries(options.extraProperties)) {
      properties[key] = prop
    }
  }

  return {
    type: 'object',
    additionalProperties: false,
    properties,
    ...(options.description ? { description: options.description } : {}),
  }
}

/**
 * Introspect a contract object or discriminated-union schema and return all `(branch, field)` pairs.
 * Used by contract coverage tests so newly added contract branches or fields fail unless covered or exempted.
 * @param schema - Zod object or union schema from `@hua/contracts`.
 * @param discriminator - Optional union discriminator key (e.g. `'nodeType'` or `'kind'`).
 * @returns Sorted list of `<branch>.<field>` or `<field>` identifiers.
 */
export function extractContractFields(schema: z.ZodType, discriminator?: string): string[] {
  const raw = z.toJSONSchema(schema, { io: 'input' }) as JsonSchemaLike
  const branches = (raw.oneOf ?? raw.anyOf ?? [raw]).filter(item => item.type === 'object' && item.properties !== undefined)
  const fields = new Set<string>()
  for (const branch of branches) {
    const props = branch.properties ?? {}
    const tagProp = discriminator ? props[discriminator] : undefined
    const branchName = typeof tagProp?.const === 'string' ? tagProp.const : undefined
    for (const key of Object.keys(props)) {
      if (key === discriminator) continue
      fields.add(branchName ? `${branchName}.${key}` : key)
    }
  }
  return [...fields].sort()
}

/**
 * Auto-populate omitted `id`, `order`, and `required` on `mediaSlots` items so Agent callers
 * can supply `{ source: { type: 'media_object', mediaObjectId } }` without inventing UUIDv7 slot IDs.
 * @param raw - Raw `mediaSlots` value from tool arguments.
 * @returns Normalized `mediaSlots` object ready for `NodeInitSchema` / `NodePatchSchema` validation.
 */
export function normalizeMediaSlotsInput(raw: unknown): unknown {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) return raw
  const normalized: Record<string, unknown> = {}
  for (const [slot, items] of Object.entries(raw)) {
    if (!Array.isArray(items)) {
      normalized[slot] = items
      continue
    }
    const list: readonly unknown[] = items
    normalized[slot] = list.map((entry, index) => {
      if (typeof entry !== 'object' || entry === null || Array.isArray(entry)) return entry
      const item = entry as Record<string, unknown>
      const validId = typeof item.id === 'string' && SlotItemIdSchema.safeParse(item.id).success
      return {
        ...item,
        id: validId ? item.id : newSlotItemId(),
        order: typeof item.order === 'number' ? item.order : index,
        required: typeof item.required === 'boolean' ? item.required : true,
      }
    })
  }
  return normalized
}

/** Format Zod validation issues into a compact, actionable guidance message. */
export function formatContractIssues(error: z.ZodError): string {
  return error.issues
    .slice(0, 5)
    .map(issue => `${issue.path.length ? `${issue.path.map(String).join('.')}: ` : ''}${issue.message}`)
    .join('; ')
}

function describeSpecParameters(spec: ModelSpec): string {
  const parts: string[] = []
  const raw = z.toJSONSchema(spec.paramsSchema, { io: 'input' }) as JsonSchemaLike
  const props = raw.properties ?? {}
  const uiFields = new Map((spec.ui?.fields ?? []).map(field => [field.key, field]))

  for (const [key, prop] of Object.entries(props)) {
    if (key === 'prompt') continue
    const uiField = uiFields.get(key)
    const enumValues = prop.enum
      ?? (prop.anyOf ?? prop.oneOf)?.flatMap(branch => branch.const !== undefined ? [branch.const] : (branch.enum ?? []))
    if (enumValues && enumValues.length > 0) {
      parts.push(`${key} (${enumValues.map(v => JSON.stringify(v)).join(' | ')})`)
      continue
    }
    if (uiField?.options && uiField.options.length > 0) {
      parts.push(`${key} (${uiField.options.map(opt => JSON.stringify(opt.value)).join(' | ')})`)
      continue
    }
    const min = uiField?.min ?? prop.minimum ?? prop.exclusiveMinimum
    const max = uiField?.max ?? prop.maximum ?? prop.exclusiveMaximum
    const typeLabel = typeof prop.type === 'string' ? prop.type : (uiField?.kind ?? 'value')
    if (min !== undefined || max !== undefined) {
      parts.push(`${key} (${typeLabel}${min !== undefined ? `, >=${min}` : ''}${max !== undefined ? `, <=${max}` : ''})`)
    } else {
      parts.push(`${key} (${typeLabel})`)
    }
  }
  return parts.length > 0 ? `允许的参数：${parts.join('、')}。` : '该模型不接受额外自定义参数。'
}

/**
 * Validate a generation node's model key and parameter map against the Host's registered ModelSpecs.
 * No-ops when no GenerationService is mounted (isolated unit tests) or when no model is selected yet.
 * @param generation - Optional Host Generation Service models lookup.
 * @param nodeType - `'image_generation'` or `'video_generation'`.
 * @param rawModel - Model key selected on the node, if any.
 * @param params - Effective parameter object on the node.
 * @param prompt - Effective prompt string on the node.
 * @param referenceImages - Whether the node uses reference images.
 * @param labelPrefix - Optional prefix (e.g. `'Node 1: '`) for batch diagnostics.
 */
export function validateGenerationNodeConfig(
  generation: GenerationModelLookup | undefined,
  nodeType: 'image_generation' | 'video_generation',
  rawModel: ModelKey | string | null | undefined,
  params: Readonly<Record<string, unknown>> | undefined,
  prompt: string | undefined,
  labelPrefix = '',
  referenceImages = false,
): void {
  if (!generation || rawModel === undefined || rawModel === null) return
  const parsedKey = ModelKeySchema.safeParse(String(rawModel).trim())
  if (!parsedKey.success) {
    throw new CanvasToolError('HUA_CANVAS_INVALID_ARGS', `${labelPrefix}请提供非空且长度不超过 200 的模型 key。`)
  }
  const modelKey = parsedKey.data
  const expectedKind = nodeType === 'image_generation' ? 'image' : 'video'
  const available = () => generation.models.list(expectedKind).map(item => String(item.key))

  if (!generation.models.has(modelKey)) {
    const candidates = available()
    const hint = candidates.length > 0
      ? `可选的已登记 ${expectedKind} 模型：${candidates.join(', ')}。`
      : `当前未登记可用的 ${expectedKind} 模型。`
    throw new CanvasToolError('HUA_GEN_MODEL_NOT_FOUND', `${labelPrefix}未知模型 "${String(modelKey)}"。${hint}`)
  }

  const spec = generation.models.get(modelKey)
  if (spec.kind !== expectedKind) {
    const candidates = available()
    const hint = candidates.length > 0 ? `请改用 ${expectedKind} 模型：${candidates.join(', ')}。` : ''
    throw new CanvasToolError(
      'HUA_GEN_UNSUPPORTED',
      `${labelPrefix}模型 "${String(modelKey)}" 是 ${spec.kind} 模型，不能用于 ${nodeType} 节点。${hint}`,
    )
  }

  if (expectedKind === 'video') {
    const options = durationOptions(modelParamsUi(spec), params, referenceImages)
    if (options && !allowsDuration(options, params?.durationSeconds)) {
      throw new CanvasToolError('HUA_GEN_INVALID_CONFIG', labelPrefix + durationHint(options))
    }
  }
  const candidatePrompt = prompt !== undefined && prompt.trim().length > 0 ? prompt : 'validation'
  const check = spec.paramsSchema.safeParse({ ...(params ?? {}), prompt: candidatePrompt })
  if (!check.success) {
    const issues = check.error.issues
      .filter(issue => issue.path[0] !== 'prompt')
    if (issues.length > 0 || params !== undefined) {
      const detail = (issues.length > 0 ? issues : check.error.issues)
        .map(issue => `${issue.path.length ? `${issue.path.map(String).join('.')}: ` : ''}${issue.message}`)
        .join('; ')
      throw new CanvasToolError(
        'HUA_GEN_INVALID_CONFIG',
        `${labelPrefix}模型 "${String(modelKey)}" 参数不合法（${detail}）。${describeSpecParameters(spec)}`,
      )
    }
  }
}
