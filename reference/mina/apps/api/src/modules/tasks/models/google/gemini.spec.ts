import type { MediaInput, TaskConfig } from '@mina/contracts/modules/tasks'
import {
  GOOGLE_IMAGE_ASPECT_RATIOS,
  GOOGLE_IMAGE_FRAME,
  GOOGLE_IMAGE_PRO_ASPECT_RATIOS,
  GOOGLE_IMAGE_PRO_FRAME,
  GOOGLE_IMAGE_PRO_SIZES,
  GOOGLE_IMAGE_SIZES,
  GoogleGeminiImageParamsSchema,
  type GoogleGeminiImageParams,
} from '@mina/contracts/modules/tasks/image-model-params'

import { imageMediaEnvelope } from '../../config/media-envelope'
import {
  assertMediaLimit,
  assertNoMediaItem,
  assertNoMediaItems,
  mediaConfigFromEnvelope,
  mediaEnvelopeFromConfig,
  parseConfigForModel,
  parseParams,
} from '../model-spec-base'
import type { ModelPricingProfile, ModelSpec, ParsedTask, ParsedTaskConfig, PrepareConfigInput } from '../model-spec'

const modelCapabilities = new Map<string, {
  aspectRatios: readonly string[]
  imageSearch: boolean
  sizes: readonly string[]
  thinking: boolean
}>([
  ['gemini-3.1-flash-image-preview', {
    aspectRatios: GOOGLE_IMAGE_ASPECT_RATIOS,
    imageSearch: true,
    sizes: GOOGLE_IMAGE_SIZES,
    thinking: true,
  }],
  ['gemini-3-pro-image-preview', {
    aspectRatios: GOOGLE_IMAGE_PRO_ASPECT_RATIOS,
    imageSearch: false,
    sizes: GOOGLE_IMAGE_PRO_SIZES,
    thinking: false,
  }],
])

export class GoogleGeminiImageSpec implements ModelSpec<GoogleGeminiImageParams> {
  readonly key: { kind: 'image_generation'; provider: 'google'; model: string }

  readonly paramsSchema = GoogleGeminiImageParamsSchema

  readonly pricingProfile: ModelPricingProfile

  readonly publicDescriptor: NonNullable<ModelSpec['publicDescriptor']>

  readonly capabilities = {
    media: {
      inputImages: { max: 14 },
    },
    output: {
      images: true,
    },
  } as const

  constructor(model = 'gemini-3.1-flash-image-preview') {
    this.key = {
      kind: 'image_generation',
      provider: 'google',
      model,
    }
    // `getPricingInput` keys on `imageSize` verbatim, so the tiers are exactly
    // the sizes this model accepts.
    const sizes = modelCapabilities.get(model)?.sizes ?? GOOGLE_IMAGE_SIZES
    this.publicDescriptor = {
      frame: model === 'gemini-3-pro-image-preview' ? GOOGLE_IMAGE_PRO_FRAME : GOOGLE_IMAGE_FRAME,
    }
    this.pricingProfile = {
      billingMetric: 'image',
      tiers: sizes.map((size) => `size:${size}`),
    }
  }

  prepareConfig(input: PrepareConfigInput): TaskConfig {
    const params = parseParams(this.paramsSchema, input.draft.params)
    const media = imageMediaEnvelope(input.media)
    const capability = modelCapabilities.get(this.key.model) ?? modelCapabilities.get('gemini-3.1-flash-image-preview')
    const aspectRatio = params.aspectRatio
    const imageSize = params.imageSize
    if (!capability?.aspectRatios.includes(aspectRatio)) {
      throw new Error(`Google Gemini model ${this.key.model} does not support aspect ratio ${params.aspectRatio}.`)
    }
    if (!capability.sizes.includes(imageSize)) {
      throw new Error(`Google Gemini model ${this.key.model} does not support image size ${params.imageSize}.`)
    }
    if (params.imageSearch && !capability.imageSearch) {
      throw new Error(`Google Gemini model ${this.key.model} does not support image search grounding.`)
    }
    if ((params.thinkingLevel || params.includeThoughts) && !capability.thinking) {
      throw new Error(`Google Gemini model ${this.key.model} does not support thinking controls.`)
    }
    assertNoMediaItem('Google Gemini firstFrame', media.firstFrame)
    assertNoMediaItem('Google Gemini lastFrame', media.lastFrame)
    assertNoMediaItems('Google Gemini referenceImages', media.referenceImages)
    assertNoMediaItems('Google Gemini referenceAudios', media.referenceAudios)
    assertNoMediaItems('Google Gemini referenceVideos', media.referenceVideos)
    assertMediaLimit('Google Gemini inputImages', media.inputImages, undefined, 14)
    return {
      kind: this.key.kind,
      provider: this.key.provider,
      model: this.key.model,
      prompt: input.draft.prompt,
      media: mediaConfigFromEnvelope(media),
      params,
    }
  }

  parseConfig(config: TaskConfig): ParsedTaskConfig<GoogleGeminiImageParams> {
    return parseConfigForModel(this.key, this.paramsSchema, this.prepareConfig({
      draft: config,
      media: mediaEnvelopeFromConfig(config),
    }))
  }

  parseTask(task: ParsedTask<Record<string, unknown>>): ParsedTask<GoogleGeminiImageParams> {
    return {
      ...task,
      config: this.parseConfig(task.config),
    }
  }

  getTaskMode(): 'sync' {
    return 'sync'
  }

  getPricingInput(config: ParsedTaskConfig<GoogleGeminiImageParams>) {
    return {
      taskKind: config.kind,
      provider: config.provider,
      model: config.model,
      pricingKey: `size:${config.params.imageSize}`,
      billingMetric: 'image' as const,
      usageAmount: config.params.count,
    }
  }

  collectInputResources(config: ParsedTaskConfig<GoogleGeminiImageParams>): MediaInput[] {
    return config.media.inputImages
  }
}
