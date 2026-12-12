import type { TaskModelDescriptor, TaskModelField } from '@mina/contracts/modules/tasks/model-catalog'
import { memberServes, type AiCredentialResolver } from '../../ai-credentials/credential-resolver'
import {
  GOOGLE_IMAGE_ASPECT_RATIOS,
  GOOGLE_IMAGE_PRO_ASPECT_RATIOS,
  GOOGLE_IMAGE_PRO_SIZES,
  GOOGLE_IMAGE_SIZES,
} from '@mina/contracts/modules/tasks/image-model-params'
import {
  GOOGLE_VIDEO_ASPECT_RATIOS,
  GOOGLE_VIDEO_DURATIONS,
  GOOGLE_VIDEO_PERSON_GENERATION,
  GOOGLE_VIDEO_RESOLUTIONS,
  VOLCENGINE_VIDEO_RATIOS,
  VOLCENGINE_VIDEO_RESOLUTIONS,
  VOLCENGINE_VIDEO_SERVICE_TIERS,
} from '@mina/contracts/modules/tasks/video-model-params'

import { mediaModelDisplayName } from '@mina/contracts/modules/tasks/model-display-names'
import { modelKey } from './model-key'
import type { ModelRegistry } from './model-registry'
import type { ModelSpec } from './model-spec'

/**
 * Port for resolving which models are currently sellable. Implemented by the
 * pricing service; kept as a narrow interface so the catalog stays decoupled
 * from pricing internals.
 */
export interface ModelAvailabilitySource {
  listAvailableModelKeys(at?: Date): Promise<ReadonlySet<string>>
}

export interface SystemModelAvailability {
  isConfigured(input: { kind: ModelSpec['key']['kind']; provider: string; model: string }): boolean | Promise<boolean>
}

const titleCase = (value: string): string =>
  value
    .split(/[-_]/)
    .filter(Boolean)
    .map((part) => part.charAt(0).toUpperCase() + part.slice(1))
    .join(' ')

const optionField = (
  key: string,
  values: readonly string[],
  defaultValue: string | undefined,
  section: TaskModelField['section'] = 'basic',
): TaskModelField => ({
  key,
  label: titleCase(key),
  kind: 'select',
  section,
  ...(defaultValue ? { defaultValue } : {}),
  options: values.map((value) => ({ label: value, value })),
})

const modelDefaultValue = (spec: ModelSpec, key: string): unknown =>
  spec.publicDescriptor?.defaults?.[key]

const defaultString = (spec: ModelSpec, key: string, fallback: string): string => {
  const value = modelDefaultValue(spec, key)
  return typeof value === 'string' && value.length > 0 ? value : fallback
}

const schemaDefaultValue = (spec: ModelSpec, key: string): unknown => {
  const shape = (spec.paramsSchema as { shape?: unknown }).shape
  if (!shape || typeof shape !== 'object' || !(key in shape)) {
    return undefined
  }
  const field = (shape as Record<string, { _def?: { defaultValue?: unknown } }>)[key]
  const defaultValue = field?._def?.defaultValue
  return typeof defaultValue === 'function' ? defaultValue() : defaultValue
}

const defaultStringFromSchema = (spec: ModelSpec, key: string, fallback: string): string => {
  const value = defaultString(spec, key, '')
  if (value) {
    return value
  }
  const schemaDefault = schemaDefaultValue(spec, key)
  return typeof schemaDefault === 'string' && schemaDefault.length > 0 ? schemaDefault : fallback
}

const defaultNumber = (spec: ModelSpec, key: string, fallback: number): number => {
  const value = modelDefaultValue(spec, key)
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }
  const schemaDefault = schemaDefaultValue(spec, key)
  return typeof schemaDefault === 'number' && Number.isFinite(schemaDefault) ? schemaDefault : fallback
}

const defaultBoolean = (spec: ModelSpec, key: string, fallback = false): boolean => {
  const value = modelDefaultValue(spec, key)
  if (typeof value === 'boolean') {
    return value
  }
  const schemaDefault = schemaDefaultValue(spec, key)
  return typeof schemaDefault === 'boolean' ? schemaDefault : fallback
}

const imageAspectRatioValues = (spec: ModelSpec): readonly string[] => {
  if (spec.key.provider === 'google' && spec.key.model === 'gemini-3-pro-image-preview') {
    return GOOGLE_IMAGE_PRO_ASPECT_RATIOS
  }
  return GOOGLE_IMAGE_ASPECT_RATIOS
}

const imageSizeValues = (spec: ModelSpec): readonly string[] => {
  if (spec.key.provider === 'google' && spec.key.model === 'gemini-3-pro-image-preview') {
    return GOOGLE_IMAGE_PRO_SIZES
  }
  return GOOGLE_IMAGE_SIZES
}

const seedanceResolutionValues = (spec: ModelSpec): readonly string[] => {
  if (spec.key.provider === 'volcengine' && spec.key.model === 'doubao-seedance-2-0-fast-260128') {
    return ['480p', '720p']
  }
  return VOLCENGINE_VIDEO_RESOLUTIONS
}

const seedanceDurationMax = (spec: ModelSpec): number =>
  spec.key.provider === 'volcengine' && spec.key.model === 'doubao-seedance-1-5-pro-251215' ? 12 : 15

const fieldMetadata = (spec: ModelSpec, key: string): TaskModelField | undefined => {
  if (key === 'count') {
    return { key, label: 'Count', kind: 'integer', section: 'basic', defaultValue: defaultNumber(spec, key, 1), min: 1, max: 16, step: 1 }
  }
  if (key === 'size') {
    return optionField(key, ['1024x1024'], defaultStringFromSchema(spec, key, '1024x1024'))
  }
  if (key === 'resolution') {
    const values = spec.key.provider === 'volcengine' ? seedanceResolutionValues(spec) : GOOGLE_VIDEO_RESOLUTIONS
    return optionField(key, values, defaultStringFromSchema(spec, key, '720p'))
  }
  if (key === 'durationSeconds') {
    if (spec.key.provider === 'google') {
      return optionField(key, GOOGLE_VIDEO_DURATIONS.map(String), String(defaultNumber(spec, key, 8)))
    }
    return { key, label: 'Duration', kind: 'integer', section: 'basic', defaultValue: defaultNumber(spec, key, 5), min: 4, max: seedanceDurationMax(spec), step: 1 }
  }
  if (key === 'aspectRatio') {
    const values = spec.key.kind === 'video_generation' ? GOOGLE_VIDEO_ASPECT_RATIOS : imageAspectRatioValues(spec)
    return optionField(key, values, defaultStringFromSchema(spec, key, values[0] ?? '1:1'))
  }
  if (key === 'imageSize') {
    const values = imageSizeValues(spec)
    return optionField(key, values, defaultStringFromSchema(spec, key, values[0] ?? '1K'))
  }
  if (key === 'ratio') {
    return optionField(key, VOLCENGINE_VIDEO_RATIOS, defaultStringFromSchema(spec, key, '16:9'))
  }
  if (key === 'personGeneration') {
    return optionField(key, GOOGLE_VIDEO_PERSON_GENERATION, defaultStringFromSchema(spec, key, 'allow_all'), 'advanced')
  }
  if (key === 'serviceTier') {
    return optionField(key, VOLCENGINE_VIDEO_SERVICE_TIERS, defaultStringFromSchema(spec, key, 'default'), 'advanced')
  }
  if (
    key === 'cameraFixed' ||
    key === 'generateAudio' ||
    key === 'imageSearch' ||
    key === 'includeThoughts' ||
    key === 'returnLastFrame' ||
    key === 'watermark' ||
    key === 'webSearch'
  ) {
    return { key, label: titleCase(key), kind: 'boolean', section: 'advanced', defaultValue: defaultBoolean(spec, key) }
  }
  if (key === 'thinkingLevel') {
    return optionField(key, ['minimal', 'high'], undefined, 'advanced')
  }
  return undefined
}

const defaultFieldsForSpec = (spec: ModelSpec): TaskModelField[] => {
  const shape = (spec.paramsSchema as { shape?: unknown }).shape
  if (!shape || typeof shape !== 'object') {
    return []
  }
  return Object.keys(shape)
    .map((key) => fieldMetadata(spec, key))
    .filter((field): field is TaskModelField => Boolean(field))
}

/** The name a model shows everywhere; the shared table keeps it identical to the canvas menu. */
export const specDisplayName = (spec: ModelSpec): string =>
  spec.publicDescriptor?.displayName ?? mediaModelDisplayName(spec.key.model)

export class TaskModelCatalogService {
  constructor(
    private readonly modelRegistry: ModelRegistry,
    private readonly availabilitySource: ModelAvailabilitySource,
    private readonly credentialResolver?: AiCredentialResolver,
    private readonly systemAvailability?: SystemModelAvailability,
  ) {}

  /** Keys of the models this account can run now, as its catalog marks them. */
  async listAvailableModelKeys(accountId: string): Promise<ReadonlySet<string>> {
    const descriptors = await this.listDescriptors(accountId)
    return new Set(descriptors
      .filter((descriptor) => descriptor.available)
      .map((descriptor) => modelKey({ kind: descriptor.kind, model: descriptor.model, provider: descriptor.provider })))
  }

  async listDescriptors(accountId?: string): Promise<TaskModelDescriptor[]> {
    const availableKeys = await this.availabilitySource.listAvailableModelKeys()
    const bindings = accountId && this.credentialResolver
      ? await this.credentialResolver.describe(accountId)
      : undefined
    return Promise.all(this.modelRegistry.list().map(async (spec) => {
      const capability = spec.key.kind === 'image_generation' ? 'image' : 'video'
      const binding = bindings?.[capability]
      const billingMode = binding?.billingMode ?? 'platform_credit'
      // An account pool serves a model when any of its connections does.
      const servedByPool = !binding || binding.source === 'system'
        || binding.members.some((member) => memberServes(member, spec.key.provider, spec.key.model))
      const systemConfigured = billingMode === 'byok'
        || (await this.systemAvailability?.isConfigured(spec.key) ?? true)
      return {
      billingMode,
      available: Boolean(binding?.usable ?? true)
        && servedByPool
        && systemConfigured
        && (billingMode === 'byok' || availableKeys.has(modelKey(spec.key))),
      capabilities: spec.capabilities,
      defaults: spec.publicDescriptor?.defaults ?? {},
      displayName: specDisplayName(spec),
      fields: spec.publicDescriptor?.fields ?? defaultFieldsForSpec(spec),
      ...(spec.publicDescriptor?.frame ? { frame: spec.publicDescriptor.frame } : {}),
      kind: spec.key.kind,
      model: spec.key.model,
      provider: spec.key.provider,
    }
    }))
  }
}
