import type { ImageGenerationDefaults, VideoGenerationDefaults } from '@mina/contracts/modules/agent/generation-profile'
import type { TaskConfig, TaskKind } from '@mina/contracts/modules/tasks'
import { HttpError } from '../../../lib/http/http-error'
import { TaskConfigValidationError } from '../../tasks/config/validation-error'
import { modelKey } from '../../tasks/models/model-key'
import type { ModelRegistry } from '../../tasks/models/model-registry'

/** Validate and normalize defaults with the same model schemas used when creating a task. */
export class GenerationDefaultsValidator {
  constructor(private readonly modelRegistry: ModelRegistry) {}
  private generationProfileInvalid(reason: string): HttpError {
    return new HttpError(422, 'GENERATION_PROFILE_MODEL_UNKNOWN', {
      fallbackMessage: 'Generation profile model or model parameters are invalid.',
      messageKey: 'api_error_generation_profile_model_unknown',
      params: {
        reason,
      },
    })
  }

  private baseConfig(
    kind: TaskKind,
    defaults: ImageGenerationDefaults | VideoGenerationDefaults,
    params: Record<string, unknown>,
  ): TaskConfig {
    return {
      kind,
      provider: defaults.providerName,
      model: defaults.model,
      prompt: 'Generation profile validation.',
      media: {
        inputImages: [],
        referenceImages: [],
        referenceAudios: [],
        referenceVideos: [],
      },
      params,
    }
  }

  private assertModelAvailable(
    kind: TaskKind,
    defaults: ImageGenerationDefaults | VideoGenerationDefaults,
    availableModelKeys?: ReadonlySet<string>,
  ): void {
    const key = modelKey({ kind, provider: defaults.providerName, model: defaults.model })
    if (availableModelKeys && !availableModelKeys.has(key)) {
      throw this.generationProfileInvalid(`Model ${key} has no usable connection or platform offering.`)
    }
  }

  image(
    input: ImageGenerationDefaults,
    availableModelKeys?: ReadonlySet<string>,
  ): ImageGenerationDefaults {
    try {
      this.assertModelAvailable('image_generation', input, availableModelKeys)
      const spec = this.modelRegistry.get('image_generation', input.providerName, input.model)
      const shape = (spec.paramsSchema as { shape?: unknown }).shape
      const paramKeys = shape && typeof shape === 'object' ? new Set(Object.keys(shape)) : new Set<string>()
      const hasNativeAspectRatio = paramKeys.has('aspectRatio')
      const sizeValue = input.size ?? (!paramKeys.has('resolution') && paramKeys.has('size') ? input.resolution : undefined)
      const params = {
        ...input.params,
        ...(input.aspectRatio && hasNativeAspectRatio ? { aspectRatio: input.aspectRatio } : {}),
        ...(input.resolution && paramKeys.has('resolution') ? { resolution: input.resolution } : {}),
        ...(sizeValue && paramKeys.has('imageSize') ? { imageSize: sizeValue } : {}),
        ...(sizeValue && paramKeys.has('size') ? { size: sizeValue } : {}),
      }
      const parsed = spec.parseConfig(this.baseConfig('image_generation', input, params))
      const parsedParams = parsed.params as Record<string, unknown>
      const normalized: ImageGenerationDefaults = {
        ...input,
        params: parsed.params,
      }
      if (!hasNativeAspectRatio) {
        delete normalized.aspectRatio
      }
      if (!paramKeys.has('resolution')) {
        delete normalized.resolution
      }
      const normalizedSize = typeof parsedParams.size === 'string'
        ? parsedParams.size
        : typeof parsedParams.imageSize === 'string'
          ? parsedParams.imageSize
          : undefined
      if (normalizedSize) {
        normalized.size = normalizedSize
      }
      return normalized
    } catch (error) {
      if (error instanceof HttpError || error instanceof TaskConfigValidationError) {
        throw this.generationProfileInvalid(error.message)
      }
      throw error
    }
  }

  video(
    input: VideoGenerationDefaults,
    availableModelKeys?: ReadonlySet<string>,
  ): VideoGenerationDefaults {
    try {
      this.assertModelAvailable('video_generation', input, availableModelKeys)
      const spec = this.modelRegistry.get('video_generation', input.providerName, input.model)
      const shape = (spec.paramsSchema as { shape?: unknown }).shape
      const paramKeys = shape && typeof shape === 'object' ? new Set(Object.keys(shape)) : new Set<string>()
      const params: Record<string, unknown> = {
        ...input.params,
        ...(input.aspectRatio && paramKeys.has('aspectRatio') ? { aspectRatio: input.aspectRatio } : {}),
        ...(input.aspectRatio && paramKeys.has('ratio') ? { ratio: input.aspectRatio } : {}),
        durationSeconds: input.defaultDurationSeconds,
        resolution: input.resolution,
      }
      delete params.generateAudio
      if (paramKeys.has('generateAudio')) params.generateAudio = input.generateAudio ?? true
      else delete params.generateAudio
      const parsed = spec.parseConfig(this.baseConfig('video_generation', input, params))
      const normalizedParams = { ...parsed.params }
      delete normalizedParams.generateAudio
      return {
        ...input,
        params: normalizedParams,
      }
    } catch (error) {
      if (error instanceof HttpError || error instanceof TaskConfigValidationError) {
        throw this.generationProfileInvalid(error.message)
      }
      throw error
    }
  }
}
