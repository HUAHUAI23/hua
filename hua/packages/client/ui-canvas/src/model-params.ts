/** Pure helpers for ModelSpec dynamic parameter resolution, validation, readiness and model-switch reconciliation. */

import type {
  GenerationModelOption,
  ImageModel,
  ModelParamField,
  ModelParamOption,
  ModelParamValidationResult,
  ModelParamValue,
  ModelParamsUi,
} from './types.ts'

export type { ModelParamValidationResult }

/** Minimal safeParse-compatible schema surface (satisfied by Zod schemas on Host or in tests). */
export interface ModelParamsSchemaLike {
  safeParse(input: unknown):
    | { readonly success: true; readonly data?: unknown }
    | { readonly success: false; readonly error: { readonly issues: readonly { readonly path: readonly PropertyKey[]; readonly message?: string }[] } }
}

const SCHEMA_VALIDATION_PROMPT = 'validation'

/** Shared readiness evaluation for running a generation node from either its card or inspector. */
export interface GenerationRunReadiness {
  readonly availableModels: readonly GenerationModelOption[]
  readonly selectedModel: GenerationModelOption | undefined
  readonly validation: ModelParamValidationResult | null
  readonly hasPrompt: boolean
  readonly hasConnection: boolean
  readonly paramsValid: boolean
  readonly canRun: boolean
}

/**
 * Resolve the effective value for a single parameter field from current values and defaults.
 * @param field - ModelSpec parameter field descriptor.
 * @param values - Current persisted parameter map on the node.
 * @param defaults - Optional model-level default parameter map.
 * @returns Effective parameter value, or undefined when unset and without a default.
 */
export function resolveFieldValue(
  field: ModelParamField,
  values: Readonly<Record<string, unknown>>,
  defaults?: Readonly<Record<string, ModelParamValue>>,
): ModelParamValue | undefined {
  if (Object.hasOwn(values, field.key)) {
    const raw = values[field.key]
    if (typeof raw === 'string' || typeof raw === 'number' || typeof raw === 'boolean') return raw
    return undefined
  }
  if (field.defaultValue !== undefined) return field.defaultValue
  if (defaults && Object.hasOwn(defaults, field.key)) return defaults[field.key]
  return undefined
}

type SelectValueType = 'string' | 'number' | 'boolean'

function resolveSelectValueType(
  field: ModelParamField,
  defaults?: Readonly<Record<string, ModelParamValue>>,
): SelectValueType {
  const sample = field.defaultValue ?? (defaults && Object.hasOwn(defaults, field.key) ? defaults[field.key] : undefined)
  if (typeof sample === 'number') return 'number'
  if (typeof sample === 'boolean') return 'boolean'
  return 'string'
}

function isAlignedWithStep(value: number, min: number | undefined, step: number | undefined): boolean {
  if (step === undefined || !Number.isFinite(step) || step <= 0) return true
  const base = min ?? 0
  if (Number.isInteger(value) && Number.isInteger(base) && Number.isInteger(step)) {
    return (value - base) % step === 0
  }
  const offset = (value - base) / step
  return Math.abs(offset - Math.round(offset)) <= 1e-9
}

/**
 * Convert a raw HTML select option string into the typed parameter value expected by the field.
 * @param field - Target ModelSpec select field descriptor.
 * @param rawValue - String value reported by the select control.
 * @param defaults - Optional model-level default parameter map.
 * @returns Typed parameter value matching the field's declared default type.
 */
export function parseSelectOptionValue(
  field: ModelParamField,
  rawValue: string,
  defaults?: Readonly<Record<string, ModelParamValue>>,
): ModelParamValue {
  const valueType = resolveSelectValueType(field, defaults)
  if (valueType === 'number') {
    const trimmed = rawValue.trim()
    if (trimmed.length > 0) {
      const parsed = Number(trimmed)
      if (Number.isFinite(parsed)) return parsed
    }
  } else if (valueType === 'boolean') {
    if (rawValue === 'true') return true
    if (rawValue === 'false') return false
  }
  return rawValue
}

/**
 * Check whether a candidate value satisfies a parameter field's kind, options, bounds and step.
 * @param field - Target ModelSpec parameter field descriptor.
 * @param value - Candidate value to test.
 * @param defaults - Optional model-level default parameter map used to infer select value type.
 * @returns True when the value can be kept safely for this field.
 */
export function isFieldValueCompatible(
  field: ModelParamField,
  value: unknown,
  defaults?: Readonly<Record<string, ModelParamValue>>,
): value is ModelParamValue {
  switch (field.kind) {
    case 'select': {
      const valueType = resolveSelectValueType(field, defaults)
      if (valueType === 'number') {
        if (typeof value !== 'number' || !Number.isFinite(value)) return false
        if (!field.options?.length) return true
        return field.options.some(option => {
          const parsed = Number(option.value.trim())
          return Number.isFinite(parsed) && parsed === value
        })
      }
      if (valueType === 'boolean') {
        if (typeof value !== 'boolean') return false
        if (!field.options?.length) return true
        return field.options.some(option => option.value === String(value))
      }
      if (typeof value !== 'string') return false
      if (!field.options?.length) return value.length > 0
      return field.options.some(option => option.value === value)
    }
    case 'number':
    case 'slider': {
      if (typeof value !== 'number' || !Number.isFinite(value)) return false
      if (field.min !== undefined && value < field.min) return false
      if (field.max !== undefined && value > field.max) return false
      return isAlignedWithStep(value, field.min, field.step)
    }
    case 'integer': {
      if (typeof value !== 'number' || !Number.isInteger(value)) return false
      if (field.min !== undefined && value < field.min) return false
      if (field.max !== undefined && value > field.max) return false
      return isAlignedWithStep(value, field.min, field.step)
    }
    case 'boolean':
      return typeof value === 'boolean'
    case 'text':
      return typeof value === 'string'
  }
}

/**
 * Expand ModelParamsUi.fields with deduplicated select controls derived from ui.frame
 * so rendering, validation, model-switch reconciliation and parameter collection all recognize
 * frame aspect-ratio and resolution selectors without duplicating existing field controls.
 * @param ui - ModelSpec parameter UI metadata.
 * @returns Effective parameter fields including deduplicated frame fields.
 */
export function resolveEffectiveParamFields(ui: ModelParamsUi): readonly ModelParamField[] {
  const frame = ui.frame
  if (!frame) return ui.fields
  // The model lists ordinary sizes in the picker. Its schema also allows auto in layer mode.
  const fields = frame.sizes && ui.fields.some(field => field.key === 'layerDecomposition')
    ? ui.fields.map(field => field.key === frame.resolutionKey && field.options && !field.options.some(option => option.value === 'auto')
      ? { ...field, options: [...field.options, { value: 'auto', label: 'auto' }] }
      : field)
    : ui.fields

  const existingKeys = new Set(fields.map(field => field.key))
  const frameFields: ModelParamField[] = []

  if (frame.ratioKey && !existingKeys.has(frame.ratioKey) && frame.ratios.length > 0) {
    existingKeys.add(frame.ratioKey)
    frameFields.push({
      key: frame.ratioKey,
      label: frame.ratioKey,
      kind: 'select',
      section: 'basic',
      ...(Object.hasOwn(ui.defaults, frame.ratioKey) ? { defaultValue: ui.defaults[frame.ratioKey] } : {}),
      options: frame.ratios,
    })
  }

  if (frame.resolutionKey && !existingKeys.has(frame.resolutionKey)) {
    const seenValues = new Set<string>()
    const options: ModelParamOption[] = []
    for (const option of frame.resolutions) {
      if (seenValues.has(option.value)) continue
      seenValues.add(option.value)
      options.push(option)
    }
    if (frame.sizes) {
      for (const row of Object.values(frame.sizes)) {
        for (const sizeValue of Object.values(row)) {
          if (seenValues.has(sizeValue)) continue
          seenValues.add(sizeValue)
          options.push({ label: sizeValue, value: sizeValue })
        }
      }
    }
    if (options.length > 0) {
      existingKeys.add(frame.resolutionKey)
      frameFields.push({
        key: frame.resolutionKey,
        label: frame.resolutionKey,
        kind: 'select',
        section: 'basic',
        ...(Object.hasOwn(ui.defaults, frame.resolutionKey) ? { defaultValue: ui.defaults[frame.resolutionKey] } : {}),
        options,
      })
    }
  }

  return frameFields.length > 0 ? [...frameFields, ...fields] : fields
}

function resolveDefaultForKey(
  key: string,
  fieldsByKey: ReadonlyMap<string, ModelParamField>,
  defaults: Readonly<Record<string, ModelParamValue>>,
): ModelParamValue | undefined {
  const field = fieldsByKey.get(key)
  if (field?.defaultValue !== undefined) return field.defaultValue
  if (Object.hasOwn(defaults, key)) return defaults[key]
  return undefined
}

function buildDefaultParams(
  ui: ModelParamsUi,
  effectiveFields: readonly ModelParamField[],
): Record<string, ModelParamValue> {
  const defaults: Record<string, ModelParamValue> = {}
  const fieldKeys = new Set(effectiveFields.map(field => field.key))
  for (const [key, value] of Object.entries(ui.defaults)) {
    if (!fieldKeys.has(key)) defaults[key] = value
  }
  for (const field of effectiveFields) {
    if (field.defaultValue !== undefined) {
      defaults[field.key] = field.defaultValue
    } else if (Object.hasOwn(ui.defaults, field.key)) {
      const fallback = ui.defaults[field.key]
      if (fallback !== undefined) defaults[field.key] = fallback
    }
  }
  return defaults
}

/**
 * Reconcile persisted node parameters when switching to a different model:
 * preserve values compatible with the target ModelSpec, reset incompatible fields to defaults,
 * drop fields not declared by the target model, and—when the target paramsSchema is provided—
 * reset cross-field incompatible parameters reported by the schema while preserving compatible ones.
 * @param previousParams - Current parameter map before the model switch.
 * @param nextUi - Target model's ModelParamsUi metadata.
 * @param schema - Optional target ModelSpec paramsSchema for cross-field compatibility checks.
 * @returns Reconciled parameter map ready to persist on the node.
 */
export function reconcileModelParams(
  previousParams: Readonly<Record<string, unknown>>,
  nextUi: ModelParamsUi,
  schema?: ModelParamsSchemaLike,
): Record<string, ModelParamValue> {
  const next: Record<string, ModelParamValue> = {}
  const effectiveFields = resolveEffectiveParamFields(nextUi)
  const fieldsByKey = new Map(effectiveFields.map(field => [field.key, field]))
  for (const [key, value] of Object.entries(nextUi.defaults)) {
    if (!fieldsByKey.has(key)) next[key] = value
  }
  for (const field of effectiveFields) {
    if (Object.hasOwn(previousParams, field.key)) {
      const candidate = previousParams[field.key]
      if (isFieldValueCompatible(field, candidate, nextUi.defaults)) {
        next[field.key] = candidate
        continue
      }
    }
    if (field.defaultValue !== undefined) {
      next[field.key] = field.defaultValue
    } else if (Object.hasOwn(nextUi.defaults, field.key)) {
      const fallback = nextUi.defaults[field.key]
      if (fallback !== undefined) next[field.key] = fallback
    }
  }
  if (!schema) return next

  const nextMap = new Map<string, ModelParamValue>(Object.entries(next))
  const maxAttempts = effectiveFields.length + Object.keys(nextUi.defaults).length + 1
  for (let attempt = 0; attempt < maxAttempts; attempt += 1) {
    const candidate = Object.fromEntries(nextMap)
    const parsed = schema.safeParse({ ...candidate, prompt: SCHEMA_VALIDATION_PROMPT })
    if (parsed.success) return candidate
    let changed = false
    for (const issue of parsed.error.issues) {
      const key = issue.path[0]
      if (typeof key !== 'string' || key === 'prompt') continue
      const fallback = resolveDefaultForKey(key, fieldsByKey, nextUi.defaults)
      if (fallback !== undefined) {
        if (nextMap.get(key) !== fallback) {
          nextMap.set(key, fallback)
          changed = true
        }
      } else if (nextMap.delete(key)) {
        changed = true
      }
    }
    if (!changed) {
      return buildDefaultParams(nextUi, effectiveFields)
    }
  }
  return buildDefaultParams(nextUi, effectiveFields)
}

/**
 * Validate node parameter values against a ModelSpec's parameter UI definition
 * and optional full paramsSchema for cross-field constraints.
 * @param values - Current parameter map on the node.
 * @param ui - ModelSpec parameter UI metadata.
 * @param schema - Optional target ModelSpec paramsSchema for cross-field validation.
 * @returns Validation result listing missing and invalid field keys.
 */
export function validateModelParams(
  values: Readonly<Record<string, unknown>>,
  ui: ModelParamsUi,
  schema?: ModelParamsSchemaLike,
): ModelParamValidationResult {
  const missingKeys: string[] = []
  const invalidKeys: string[] = []
  for (const field of resolveEffectiveParamFields(ui)) {
    const resolved = resolveFieldValue(field, values, ui.defaults)
    if (resolved === undefined) {
      const hasDefault = field.defaultValue !== undefined || Object.hasOwn(ui.defaults, field.key)
      if ((field.kind === 'select' || field.kind === 'slider') && (hasDefault || Object.hasOwn(values, field.key))) {
        missingKeys.push(field.key)
      }
      continue
    }
    if (!isFieldValueCompatible(field, resolved, ui.defaults)) {
      invalidKeys.push(field.key)
    }
  }
  let schemaValid = true
  if (schema) {
    const parsed = schema.safeParse({ ...values, prompt: SCHEMA_VALIDATION_PROMPT })
    if (!parsed.success) {
      schemaValid = false
      for (const issue of parsed.error.issues) {
        const key = issue.path[0]
        if (typeof key === 'string' && key !== 'prompt' && !invalidKeys.includes(key)) {
          invalidKeys.push(key)
        }
      }
    }
  }
  return {
    valid: missingKeys.length === 0 && invalidKeys.length === 0 && schemaValid,
    missingKeys,
    invalidKeys,
  }
}

/**
 * Collect explicitly set parameter values that are declared and valid for the target ModelSpec UI.
 * @param values - Current parameter map on the node.
 * @param ui - Target ModelSpec parameter UI metadata.
 * @returns Filtered map of validated primitive parameter values ready for submission.
 */
export function collectValidatedModelParams(
  values: Readonly<Record<string, unknown>>,
  ui: ModelParamsUi,
): Record<string, ModelParamValue> {
  const collected: Record<string, ModelParamValue> = {}
  for (const field of resolveEffectiveParamFields(ui)) {
    if (!Object.hasOwn(values, field.key)) continue
    const candidate = values[field.key]
    if (isFieldValueCompatible(field, candidate, ui.defaults)) {
      collected[field.key] = candidate
    }
  }
  return collected
}

/**
 * Evaluate model availability, connection status, prompt presence and parameter validity for a generation node.
 * Shared by both the canvas card and the inspector panel so neither surface can bypass validation.
 * @param input - Generation node kind, selected model key, prompt, params and available models.
 * @returns Structured readiness summary and aggregate canRun flag.
 */
export function evaluateGenerationRunReadiness(input: {
  readonly kind: 'image' | 'video'
  readonly model: string | undefined
  readonly prompt: string
  readonly params: Readonly<Record<string, unknown>>
  readonly models: readonly GenerationModelOption[]
  readonly schemaValidation?: ModelParamValidationResult | null | undefined
}): GenerationRunReadiness {
  const availableModels = input.models.filter(item => item.kind === input.kind)
  const selectedModel = input.model
    ? availableModels.find(item => item.key === input.model)
    : undefined
  const localValidation = selectedModel ? validateModelParams(input.params, selectedModel.ui) : null
  const schemaValidation = selectedModel ? input.schemaValidation ?? null : null
  const validation = localValidation && schemaValidation
    ? {
      valid: localValidation.valid && schemaValidation.valid,
      missingKeys: Array.from(new Set([...localValidation.missingKeys, ...schemaValidation.missingKeys])),
      invalidKeys: Array.from(new Set([...localValidation.invalidKeys, ...schemaValidation.invalidKeys])),
    }
    : localValidation
  const hasPrompt = Boolean(input.prompt.trim())
  const hasConnection = selectedModel?.hasConnection !== false
  const paramsValid = validation?.valid ?? false
  const promptOptional = input.kind === 'image' && input.params.layerDecomposition === true
    && selectedModel?.ui.fields.some(field => field.key === 'layerDecomposition')
  const canRun = Boolean(selectedModel) && (hasPrompt || !!promptOptional) && paramsValid && hasConnection
  return {
    availableModels,
    selectedModel,
    validation,
    hasPrompt,
    hasConnection,
    paramsValid,
    canRun,
  }
}

/**
 * Convert a legacy M1 ImageModel entry into a ModelParamsUi descriptor so image_generation
 * inspectors reuse the same dynamic ModelParamsForm.
 * @param model - Image model metadata returned by canvasImages.models().
 * @returns ModelParamsUi usable by ModelParamsForm.
 */
export function imageModelToParamsUi(model: ImageModel): ModelParamsUi {
  if (model.ui) return model.ui
  const defaults: Record<string, ModelParamValue> = {}
  const fields: ModelParamField[] = model.fields.map(field => {
    defaults[field.key] = field.initial
    return {
      key: field.key,
      label: field.key,
      kind: 'select',
      section: 'basic',
      defaultValue: field.initial,
      options: field.options.map(value => ({ label: value, value })),
    }
  })
  return { defaults, fields }
}
