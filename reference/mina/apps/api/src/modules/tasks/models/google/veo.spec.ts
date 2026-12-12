import type { MediaInput, TaskConfig } from '@mina/contracts/modules/tasks'
import {
  GOOGLE_VIDEO_FRAME,
  GOOGLE_VIDEO_RESOLUTIONS,
  GoogleVeoParamsSchema,
  type GoogleVeoParams,
} from '@mina/contracts/modules/tasks/video-model-params'

import {
  assertMediaLimit,
  assertNoMediaItems,
  mediaConfigFromEnvelope,
  mediaEnvelopeFromConfig,
  parseConfigForModel,
  parseParams,
} from '../model-spec-base'
import type { ModelSpec, ParsedTask, ParsedTaskConfig, PrepareConfigInput } from '../model-spec'

export class GoogleVeoSpec implements ModelSpec<GoogleVeoParams> {
  readonly key: { kind: 'video_generation'; provider: 'google'; model: string }

  readonly paramsSchema = GoogleVeoParamsSchema

  readonly pricingProfile = {
    billingMetric: 'duration_second',
    tiers: GOOGLE_VIDEO_RESOLUTIONS.map((resolution) => `resolution:${resolution}`),
  } as const

  readonly capabilities = {
    media: {
      firstFrame: true,
      lastFrame: true,
      referenceImages: { max: 3 },
    },
    output: {
      video: true,
    },
  } as const

  readonly publicDescriptor: NonNullable<ModelSpec['publicDescriptor']> = {
    frame: GOOGLE_VIDEO_FRAME,
  }

  constructor(model = 'veo-3.1-generate-preview') {
    this.key = {
      kind: 'video_generation',
      provider: 'google',
      model,
    }
  }

  prepareConfig(input: PrepareConfigInput): TaskConfig {
    const params = parseParams(this.paramsSchema, input.draft.params)
    assertNoMediaItems('Google Veo inputImages', input.media.inputImages)
    assertNoMediaItems('Google Veo referenceAudios', input.media.referenceAudios)
    assertNoMediaItems('Google Veo referenceVideos', input.media.referenceVideos)
    assertMediaLimit('Google Veo referenceImages', input.media.referenceImages, undefined, 3)
    if (input.media.lastFrame && !input.media.firstFrame) {
      throw new Error('Google Veo lastFrame requires firstFrame.')
    }
    if (input.media.referenceImages.length > 0 && (input.media.firstFrame || input.media.lastFrame)) {
      throw new Error('Google Veo referenceImages cannot be combined with firstFrame or lastFrame.')
    }
    if ((params.resolution === '1080p' || params.resolution === '4k') && params.durationSeconds !== 8) {
      throw new Error('Google Veo 1080p and 4k generation requires durationSeconds to be 8.')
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

  parseConfig(config: TaskConfig): ParsedTaskConfig<GoogleVeoParams> {
    return parseConfigForModel(this.key, this.paramsSchema, this.prepareConfig({
      draft: config,
      media: mediaEnvelopeFromConfig(config),
    }))
  }

  parseTask(task: ParsedTask<Record<string, unknown>>): ParsedTask<GoogleVeoParams> {
    return {
      ...task,
      config: this.parseConfig(task.config),
    }
  }

  getTaskMode(): 'async' {
    return 'async'
  }

  getPricingInput(config: ParsedTaskConfig<GoogleVeoParams>) {
    return {
      taskKind: config.kind,
      provider: config.provider,
      model: config.model,
      pricingKey: `resolution:${config.params.resolution}`,
      billingMetric: 'duration_second' as const,
      usageAmount: config.params.durationSeconds,
    }
  }

  collectInputResources(config: ParsedTaskConfig<GoogleVeoParams>): MediaInput[] {
    return [
      ...(config.media.firstFrame ? [config.media.firstFrame] : []),
      ...(config.media.lastFrame ? [config.media.lastFrame] : []),
      ...config.media.referenceImages,
    ]
  }
}
