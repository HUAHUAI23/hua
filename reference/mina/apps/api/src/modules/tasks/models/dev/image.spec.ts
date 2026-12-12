import { z } from 'zod'
import type { TaskConfig } from '@mina/contracts/modules/tasks'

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
import type { ModelSpec, ParsedTask, ParsedTaskConfig, PrepareConfigInput } from '../model-spec'

export const DevImageParamsSchema = z.object({
  size: z.string().min(1).default('1024x1024'),
  count: z.number().int().min(1).max(16).default(1),
})

export type DevImageParams = z.infer<typeof DevImageParamsSchema>

export class DevImageSpec implements ModelSpec<DevImageParams> {
  readonly key = {
    kind: 'image_generation',
    provider: 'dev',
    model: 'dev-image',
  } as const

  readonly paramsSchema = DevImageParamsSchema

  readonly pricingProfile = { billingMetric: 'image', tiers: [] } as const

  readonly capabilities = {
    media: {
      inputImages: { max: 16 },
    },
    output: {
      images: true,
    },
  } as const

  prepareConfig(input: PrepareConfigInput): TaskConfig {
    const params = parseParams(this.paramsSchema, input.draft.params)
    const media = imageMediaEnvelope(input.media)
    assertNoMediaItem('Dev image firstFrame', media.firstFrame)
    assertNoMediaItem('Dev image lastFrame', media.lastFrame)
    assertNoMediaItems('Dev image referenceImages', media.referenceImages)
    assertNoMediaItems('Dev image referenceAudios', media.referenceAudios)
    assertNoMediaItems('Dev image referenceVideos', media.referenceVideos)
    assertMediaLimit('Dev image inputImages', media.inputImages, undefined, 16)
    return {
      kind: this.key.kind,
      provider: this.key.provider,
      model: this.key.model,
      prompt: input.draft.prompt,
      media: mediaConfigFromEnvelope(media),
      params,
    }
  }

  parseConfig(config: TaskConfig): ParsedTaskConfig<DevImageParams> {
    return parseConfigForModel(this.key, this.paramsSchema, this.prepareConfig({
      draft: config,
      media: mediaEnvelopeFromConfig(config),
    }))
  }

  parseTask(task: ParsedTask<Record<string, unknown>>): ParsedTask<DevImageParams> {
    return {
      ...task,
      config: this.parseConfig(task.config),
    }
  }

  getTaskMode(): 'sync' {
    return 'sync'
  }

  getPricingInput(config: ParsedTaskConfig<DevImageParams>) {
    return {
      taskKind: config.kind,
      provider: config.provider,
      model: config.model,
      billingMetric: 'image' as const,
      usageAmount: config.params.count,
    }
  }

  collectInputResources(config: ParsedTaskConfig<DevImageParams>) {
    return config.media.inputImages
  }
}
