import type {
  ImageGenerationDefaults,
  VideoGenerationDefaults,
} from '@mina/contracts/modules/agent/generation-profile'
import type { FrameSelector } from '@mina/contracts/modules/tasks/frame-options'
import type { TaskModelDescriptor, TaskModelField } from '@mina/contracts/modules/tasks/model-catalog'

export type ModelDescriptor = TaskModelDescriptor
export type SelectOption = { label: string; value: string }
type MediaModelKind = 'image_generation' | 'video_generation'

export const modelValue = (model: Pick<ModelDescriptor, 'model' | 'provider'>): string =>
  `${model.provider}::${model.model}`

export const descriptorByValue = (
  models: ModelDescriptor[],
  value: string,
): ModelDescriptor | undefined => models.find((model) => modelValue(model) === value)

export const currentProfileModelDescriptor = ({
  defaults,
  kind,
  model,
  provider,
}: {
  defaults: Record<string, unknown> | undefined
  kind: MediaModelKind
  model: string
  provider: string
}): ModelDescriptor => ({
  available: true,
  billingMode: 'platform_credit',
  capabilities: {},
  defaults: defaults ?? {},
  displayName: `${provider} ${model}`,
  fields: [],
  kind,
  model,
  provider,
})

export const fieldByKey = (model: ModelDescriptor | undefined, key: string): TaskModelField | undefined =>
  model?.fields.find((field) => field.key === key)

export const optionsForField = (model: ModelDescriptor | undefined, key: string): SelectOption[] =>
  fieldByKey(model, key)?.options ?? []

export const imageAspectRatioOptions: SelectOption[] = [
  '1:1',
  '3:2',
  '4:3',
  '16:9',
  '9:16',
  '21:9',
].map((value) => ({ label: value, value }))

const stringDefault = (model: ModelDescriptor | undefined, keys: readonly string[], fallback: string): string => {
  for (const key of keys) {
    const value = model?.defaults[key] ?? fieldByKey(model, key)?.defaultValue
    if (typeof value === 'string' && value.length > 0) {
      return value
    }
  }
  return fallback
}

const numberDefault = (model: ModelDescriptor | undefined, key: string, fallback: number): number => {
  const value = model?.defaults[key] ?? fieldByKey(model, key)?.defaultValue
  if (typeof value === 'number' && Number.isFinite(value)) {
    return value
  }
  if (typeof value === 'string') {
    const parsed = Number.parseInt(value, 10)
    return Number.isFinite(parsed) ? parsed : fallback
  }
  return fallback
}

export const withParam = (
  params: Record<string, unknown>,
  keys: readonly string[],
  value: string | number,
): Record<string, unknown> => {
  const next = { ...params }
  for (const key of keys) {
    next[key] = value
  }
  return next
}

export const imageResolutionKeys = (model: ModelDescriptor | undefined): readonly string[] => {
  if (fieldByKey(model, 'imageSize')) {
    return ['imageSize']
  }
  if (fieldByKey(model, 'resolution')) {
    return ['resolution']
  }
  return ['size']
}

export const imageResolutionValue = (
  defaults: ImageGenerationDefaults,
  model: ModelDescriptor | undefined,
): string =>
  String(
    defaults.size
      ?? defaults.resolution
      ?? model?.defaults.imageSize
      ?? model?.defaults.size
      ?? model?.defaults.resolution
      ?? fieldByKey(model, 'imageSize')?.defaultValue
      ?? fieldByKey(model, 'size')?.defaultValue
      ?? fieldByKey(model, 'resolution')?.defaultValue
      ?? '',
  )

/**
 * What the frame picker should show. The profile keeps its own mirrors of the
 * chosen frame next to the raw params, and those mirrors are what the chains
 * read, so they win when the two disagree.
 */
export const imageFrameParams = (
  defaults: ImageGenerationDefaults,
  model: ModelDescriptor | undefined,
  selector: FrameSelector,
): Record<string, unknown> => ({
  ...defaults.params,
  [selector.resolutionKey]: imageResolutionValue(defaults, model),
  ...(selector.ratioKey ? { [selector.ratioKey]: imageAspectValue(defaults, model) } : {}),
})

export const videoFrameParams = (
  defaults: VideoGenerationDefaults,
  model: ModelDescriptor | undefined,
  selector: FrameSelector,
): Record<string, unknown> => ({
  ...defaults.params,
  [selector.resolutionKey]: defaults.resolution,
  ...(selector.ratioKey ? { [selector.ratioKey]: videoAspectValue(defaults, model) } : {}),
})

/** Writes a frame patch into the params and back into the mirrors. */
export const applyImageFramePatch = (
  defaults: ImageGenerationDefaults,
  selector: FrameSelector,
  patch: Readonly<Record<string, string>>,
): ImageGenerationDefaults => {
  const next: ImageGenerationDefaults = { ...defaults, params: { ...defaults.params, ...patch } }
  const resolution = patch[selector.resolutionKey]
  if (resolution) {
    if (selector.resolutionKey === 'resolution') {
      delete next.size
      next.resolution = resolution
    } else {
      delete next.resolution
      next.size = resolution
    }
  }
  const ratio = selector.ratioKey ? patch[selector.ratioKey] : undefined
  if (ratio) {
    next.aspectRatio = ratio
  }
  // A folded model has no ratio of its own; leaving a stale one behind would
  // outlive the model it was picked for.
  if (!selector.ratioKey) {
    delete next.aspectRatio
  }
  return next
}

export const applyVideoFramePatch = (
  defaults: VideoGenerationDefaults,
  selector: FrameSelector,
  patch: Readonly<Record<string, string>>,
): VideoGenerationDefaults => {
  const resolution = patch[selector.resolutionKey]
  const ratio = selector.ratioKey ? patch[selector.ratioKey] : undefined
  return {
    ...defaults,
    ...(resolution ? { resolution } : {}),
    ...(ratio ? { aspectRatio: ratio } : {}),
    params: { ...defaults.params, ...patch },
  }
}

export const videoAspectParamKeys = (model: ModelDescriptor | undefined): readonly string[] =>
  fieldByKey(model, 'ratio') ? ['ratio'] : ['aspectRatio']

export const videoAspectValue = (
  defaults: VideoGenerationDefaults,
  model: ModelDescriptor | undefined,
): string =>
  defaults.aspectRatio
    ?? stringDefault(model, videoAspectParamKeys(model), '')

export const imageAspectValue = (
  defaults: ImageGenerationDefaults,
  model: ModelDescriptor | undefined,
): string =>
  defaults.aspectRatio
    ?? stringDefault(model, ['aspectRatio'], '1:1')

export const createImageDefaultsForModel = (
  model: ModelDescriptor,
  previous: ImageGenerationDefaults,
): ImageGenerationDefaults => {
  const params = { ...model.defaults }
  const resolution = stringDefault(model, imageResolutionKeys(model), previous.size ?? previous.resolution ?? '')
  const aspectRatio = fieldByKey(model, 'aspectRatio')
    ? stringDefault(model, ['aspectRatio'], previous.aspectRatio ?? '1:1')
    : undefined
  const resolutionDefaults = imageResolutionKeys(model).includes('resolution')
    ? { resolution }
    : { size: resolution }
  return {
    providerName: model.provider,
    model: model.model,
    ...(aspectRatio ? { aspectRatio } : {}),
    ...(resolution ? resolutionDefaults : {}),
    params: resolution
      ? withParam(fieldByKey(model, 'aspectRatio') ? { ...params, aspectRatio } : params, imageResolutionKeys(model), resolution)
      : fieldByKey(model, 'aspectRatio')
        ? { ...params, aspectRatio }
        : params,
  }
}

export const createVideoDefaultsForModel = (
  model: ModelDescriptor,
  previous: VideoGenerationDefaults,
): VideoGenerationDefaults => {
  const modelDuration = numberDefault(model, 'durationSeconds', previous.defaultDurationSeconds)
  // 账户默认时长用于分镜规划，需要具体秒数；模型的 -1 仅在任务表单中表示自动时长。
  const fixedDurations = optionsForField(model, 'durationSeconds').map((option) => Number(option.value)).filter((value) => Number.isInteger(value) && value > 0)
  const durationSeconds = modelDuration > 0 ? modelDuration
    : fixedDurations.includes(previous.defaultDurationSeconds) ? previous.defaultDurationSeconds : fixedDurations[0] ?? 5
  const resolution = stringDefault(model, ['resolution'], previous.resolution)
  const aspectRatio = stringDefault(model, videoAspectParamKeys(model), previous.aspectRatio ?? '16:9')
  const supportsGenerateAudio = fieldByKey(model, 'generateAudio')?.kind === 'boolean'
  const { generateAudio: _modelGenerateAudio, ...modelParams } = model.defaults
  const params = withParam({
    ...modelParams,
    durationSeconds,
    resolution,
  }, videoAspectParamKeys(model), aspectRatio)
  return {
    providerName: model.provider,
    model: model.model,
    aspectRatio,
    resolution,
    defaultDurationSeconds: durationSeconds,
    ...(supportsGenerateAudio ? { generateAudio: previous.generateAudio ?? true } : {}),
    characterImageFallback: previous.characterImageFallback,
    params,
  }
}

export const supportsVideoAudio = (model: ModelDescriptor | undefined): boolean =>
  fieldByKey(model, 'generateAudio')?.kind === 'boolean'
