import type { MediaInput, TaskConfig } from '@mina/contracts/modules/tasks'
import { filterFrameSelector } from '@mina/contracts/modules/tasks/frame-options'
import {
  VOLCENGINE_VIDEO_FRAME,
  VOLCENGINE_VIDEO_RESOLUTIONS,
  VolcengineSeedanceParamsSchema,
  type VolcengineSeedanceParams,
} from '@mina/contracts/modules/tasks/video-model-params'

import {
  assertMediaLimit,
  assertNoMediaItems,
  collectMediaInputs,
  mediaConfigFromEnvelope,
  mediaEnvelopeFromConfig,
  parseConfigForModel,
  parseParams,
} from '../model-spec-base'
import { TaskConfigValidationError } from '../../config/validation-error'
import type { ModelCapabilities, ModelPricingProfile, ModelSpec, ParsedTask, ParsedTaskConfig, PrepareConfigInput } from '../model-spec'

interface SeedanceModelCapability {
  audios: number
  cameraFixed: boolean
  duration: { max: number; min: number }
  generateAudio: boolean
  images: number
  referenceImages: number
  returnLastFrame: boolean
  serviceTier: boolean
  smartDuration: boolean
  supports1080p: boolean
  videos: number
  webSearch: boolean
}

const modelCapabilities = new Map<string, SeedanceModelCapability>([
  ['doubao-seedance-2-0-260128', { audios: 3, cameraFixed: false, duration: { min: 4, max: 15 }, generateAudio: true, images: 9, referenceImages: 9, returnLastFrame: true, serviceTier: false, smartDuration: true, supports1080p: true, videos: 3, webSearch: true }],
  ['doubao-seedance-2-0-fast-260128', { audios: 3, cameraFixed: false, duration: { min: 4, max: 15 }, generateAudio: true, images: 9, referenceImages: 9, returnLastFrame: true, serviceTier: false, smartDuration: true, supports1080p: false, videos: 3, webSearch: true }],
  ['doubao-seedance-1-5-pro-251215', { audios: 0, cameraFixed: true, duration: { min: 4, max: 12 }, generateAudio: true, images: 2, referenceImages: 0, returnLastFrame: true, serviceTier: true, smartDuration: true, supports1080p: true, videos: 0, webSearch: false }],
])

const capabilityForModel = (model: string): SeedanceModelCapability | undefined =>
  modelCapabilities.get(model)

const pricingDurationSeconds = (capability: SeedanceModelCapability, durationSeconds: number): number =>
  durationSeconds === -1 ? capability.duration.max : durationSeconds

export class VolcengineSeedanceSpec implements ModelSpec<VolcengineSeedanceParams> {
  readonly key: { kind: 'video_generation'; provider: 'volcengine'; model: string }

  readonly paramsSchema = VolcengineSeedanceParamsSchema

  readonly publicDescriptor: NonNullable<ModelSpec['publicDescriptor']>

  readonly capabilities: ModelCapabilities

  readonly pricingProfile: ModelPricingProfile

  constructor(model = 'doubao-seedance-2-0-260128') {
    const capability = capabilityForModel(model)
    if (!capability) {
      throw new TaskConfigValidationError(`Unknown Volcengine Seedance model ${model}.`)
    }
    this.key = {
      kind: 'video_generation',
      provider: 'volcengine',
      model,
    }
    this.publicDescriptor = {
      defaults: { generateAudio: true },
      frame: filterFrameSelector(VOLCENGINE_VIDEO_FRAME, {
        resolutions: VOLCENGINE_VIDEO_RESOLUTIONS.filter((resolution) => resolution !== '1080p' || capability.supports1080p),
      }),
    }
    this.pricingProfile = {
      billingMetric: 'duration_second',
      tiers: VOLCENGINE_VIDEO_RESOLUTIONS
        .filter((resolution) => resolution !== '1080p' || capability.supports1080p)
        .map((resolution) => `resolution:${resolution}`),
    }
    this.capabilities = {
      media: {
        firstFrame: true,
        lastFrame: true,
        referenceAudios: { max: capability.audios },
        referenceImages: { max: capability.referenceImages },
        referenceVideos: { max: capability.videos },
      },
      output: {
        lastFrame: capability.returnLastFrame,
        video: true,
      },
    }
  }

  prepareConfig(input: PrepareConfigInput): TaskConfig {
    const params = parseParams(this.paramsSchema, input.draft.params)
    const capability = capabilityForModel(this.key.model)
    if (!capability) {
      throw new TaskConfigValidationError(`Unknown Volcengine Seedance model ${this.key.model}.`)
    }
    assertNoMediaItems('Volcengine Seedance inputImages', input.media.inputImages)
    const imageInputCount = input.media.referenceImages.length + (input.media.firstFrame ? 1 : 0) + (input.media.lastFrame ? 1 : 0)
    assertMediaLimit('Volcengine Seedance image inputs', Array.from({ length: imageInputCount }), undefined, capability.images)
    assertMediaLimit('Volcengine Seedance referenceImages', input.media.referenceImages, undefined, capability.referenceImages)
    assertMediaLimit('Volcengine Seedance referenceAudios', input.media.referenceAudios, undefined, capability.audios)
    assertMediaLimit('Volcengine Seedance referenceVideos', input.media.referenceVideos, undefined, capability.videos)
    if (params.durationSeconds === -1 && !capability.smartDuration) {
      throw new TaskConfigValidationError(`Volcengine Seedance model ${this.key.model} does not support smart duration.`)
    }
    if (params.durationSeconds !== -1 && (params.durationSeconds < capability.duration.min || params.durationSeconds > capability.duration.max)) {
      throw new TaskConfigValidationError(`Volcengine Seedance model ${this.key.model} supports duration ${capability.duration.min}-${capability.duration.max} seconds.`)
    }
    if (params.resolution === '1080p' && !capability.supports1080p) {
      throw new TaskConfigValidationError(`Volcengine Seedance model ${this.key.model} does not support 1080p.`)
    }
    if (params.returnLastFrame && !capability.returnLastFrame) {
      throw new TaskConfigValidationError(`Volcengine Seedance model ${this.key.model} does not support returnLastFrame.`)
    }
    if (params.serviceTier && !capability.serviceTier) {
      throw new TaskConfigValidationError(`Volcengine Seedance model ${this.key.model} does not support serviceTier.`)
    }
    if (params.webSearch && !capability.webSearch) {
      throw new TaskConfigValidationError(`Volcengine Seedance model ${this.key.model} does not support webSearch.`)
    }
    if (params.cameraFixed !== undefined && !capability.cameraFixed) {
      throw new TaskConfigValidationError(`Volcengine Seedance model ${this.key.model} does not support cameraFixed.`)
    }
    if (params.generateAudio !== undefined && !capability.generateAudio) {
      throw new TaskConfigValidationError(`Volcengine Seedance model ${this.key.model} does not support generateAudio.`)
    }
    return {
      kind: this.key.kind,
      provider: this.key.provider,
      model: this.key.model,
      prompt: input.draft.prompt,
      media: mediaConfigFromEnvelope(input.media),
      params,
    }
  }

  parseConfig(config: TaskConfig): ParsedTaskConfig<VolcengineSeedanceParams> {
    return parseConfigForModel(this.key, this.paramsSchema, this.prepareConfig({
      draft: config,
      media: mediaEnvelopeFromConfig(config),
    }))
  }

  parseTask(task: ParsedTask<Record<string, unknown>>): ParsedTask<VolcengineSeedanceParams> {
    return {
      ...task,
      config: this.parseConfig(task.config),
    }
  }

  getTaskMode(): 'async' {
    return 'async'
  }

  getPricingInput(config: ParsedTaskConfig<VolcengineSeedanceParams>) {
    const capability = capabilityForModel(config.model)
    if (!capability) {
      throw new TaskConfigValidationError(`Unknown Volcengine Seedance model ${config.model}.`)
    }
    return {
      taskKind: config.kind,
      provider: config.provider,
      model: config.model,
      pricingKey: `resolution:${config.params.resolution}`,
      billingMetric: 'duration_second' as const,
      usageAmount: pricingDurationSeconds(capability, config.params.durationSeconds),
    }
  }

  collectInputResources(config: ParsedTaskConfig<VolcengineSeedanceParams>): MediaInput[] {
    return collectMediaInputs(config)
  }
}
