/** GPT Image: quality tiers, transparent backgrounds and up to 16 input images. */
import type { MediaInput, Task, TaskConfig } from '@mina/contracts/modules/tasks'
import {
  OPENAI_GPT_IMAGE_2_5_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL,
  OPENAI_IMAGE_BACKGROUNDS,
  OPENAI_IMAGE_FRAME,
  OPENAI_IMAGE_MAX_COUNT,
  OPENAI_IMAGE_MAX_INPUT_IMAGES,
  OPENAI_IMAGE_MODERATIONS,
  OPENAI_IMAGE_OUTPUT_FORMATS,
  OPENAI_IMAGE_QUALITIES,
  OpenAiImageParamsSchema,
  type OpenAiImageParams,
} from '@mina/contracts/modules/tasks/image-model-params'

import { imageMediaEnvelope } from '../../config/media-envelope'
import { TaskConfigValidationError } from '../../config/validation-error'
import type { ModelPricingProfile, ModelSpec, ParsedTask, ParsedTaskConfig, PrepareConfigInput } from '../model-spec'
import {
  assertMediaLimit,
  assertNoMediaItem,
  assertNoMediaItems,
  mediaConfigFromEnvelope,
  mediaEnvelopeFromConfig,
  parseConfigForModel,
  parseParams,
} from '../model-spec-base'

interface GptImageCapability {
  qualities: readonly OpenAiImageParams['quality'][]
  /** OpenAI documents transparent output for the 2.5 family; earlier models are left opaque. */
  transparentBackground: boolean
}

const modelCapabilities = new Map<string, GptImageCapability>([
  [OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL, { qualities: OPENAI_IMAGE_QUALITIES, transparentBackground: true }],
  [OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, { qualities: OPENAI_IMAGE_QUALITIES, transparentBackground: true }],
])

const selectOptions = (values: readonly string[]) => values.map((value) => ({ label: value, value }))

export class OpenAiGptImageSpec implements ModelSpec<OpenAiImageParams> {
  readonly key: { kind: 'image_generation'; provider: 'openai'; model: string }

  readonly paramsSchema = OpenAiImageParamsSchema

  readonly pricingProfile: ModelPricingProfile

  readonly publicDescriptor: NonNullable<ModelSpec['publicDescriptor']>

  readonly capabilities = {
    media: {
      inputImages: { max: OPENAI_IMAGE_MAX_INPUT_IMAGES },
    },
    output: {
      images: true,
    },
  } as const

  private readonly capability: GptImageCapability

  constructor(model: string = OPENAI_GPT_IMAGE_2_5_FLARE_MODEL) {
    const capability = modelCapabilities.get(model)
    if (!capability) throw new Error(`Unsupported OpenAI image model: ${model}`)
    this.capability = capability
    this.key = { kind: 'image_generation', provider: 'openai', model }
    const defaults = this.paramsSchema.parse({})
    this.publicDescriptor = {
      defaults,
      frame: OPENAI_IMAGE_FRAME,
      fields: [
        {
          key: 'size',
          label: 'Size',
          kind: 'select',
          section: 'basic',
          defaultValue: defaults.size,
          options: [
            { label: 'auto', value: 'auto' },
            ...OPENAI_IMAGE_FRAME.resolutions.flatMap((resolution) =>
              Object.entries(OPENAI_IMAGE_FRAME.sizes?.[resolution.value] ?? {}).map(([ratio, size]) => ({
                label: `${resolution.label} · ${ratio} · ${size}`,
                value: size,
              }))),
          ],
        },
        { key: 'count', label: 'Count', kind: 'integer', section: 'basic', defaultValue: defaults.count, min: 1, max: OPENAI_IMAGE_MAX_COUNT, step: 1 },
        { key: 'quality', label: 'Quality', kind: 'select', section: 'basic', defaultValue: defaults.quality, options: selectOptions(capability.qualities) },
        {
          key: 'background',
          label: 'Background',
          kind: 'select',
          section: 'advanced',
          defaultValue: defaults.background,
          options: selectOptions(capability.transparentBackground ? OPENAI_IMAGE_BACKGROUNDS : ['auto', 'opaque']),
        },
        { key: 'outputFormat', label: 'Output format', kind: 'select', section: 'advanced', defaultValue: defaults.outputFormat, options: selectOptions(OPENAI_IMAGE_OUTPUT_FORMATS) },
        { key: 'moderation', label: 'Moderation', kind: 'select', section: 'advanced', defaultValue: defaults.moderation, options: selectOptions(OPENAI_IMAGE_MODERATIONS) },
      ],
    }
    // Quality moves the upstream cost far more than size does, so it is the billed tier.
    this.pricingProfile = {
      billingMetric: 'image',
      tiers: capability.qualities.map((quality) => `quality:${quality}`),
    }
  }

  prepareConfig(input: PrepareConfigInput): TaskConfig {
    const params = parseParams(this.paramsSchema, input.draft.params)
    const media = imageMediaEnvelope(input.media)
    assertNoMediaItem('OpenAI GPT Image firstFrame', media.firstFrame)
    assertNoMediaItem('OpenAI GPT Image lastFrame', media.lastFrame)
    assertNoMediaItems('OpenAI GPT Image referenceImages', media.referenceImages)
    assertNoMediaItems('OpenAI GPT Image referenceAudios', media.referenceAudios)
    assertNoMediaItems('OpenAI GPT Image referenceVideos', media.referenceVideos)
    assertMediaLimit('OpenAI GPT Image inputImages', media.inputImages, undefined, OPENAI_IMAGE_MAX_INPUT_IMAGES)
    if (!this.capability.qualities.includes(params.quality)) {
      throw new TaskConfigValidationError(`OpenAI model ${this.key.model} does not support quality ${params.quality}.`)
    }
    if (params.background === 'transparent' && !this.capability.transparentBackground) {
      throw new TaskConfigValidationError(`OpenAI model ${this.key.model} does not support transparent backgrounds.`)
    }
    return {
      kind: this.key.kind,
      provider: this.key.provider,
      model: this.key.model,
      prompt: input.draft.prompt,
      media: mediaConfigFromEnvelope(media),
      params,
    }
  }

  parseConfig(config: TaskConfig): ParsedTaskConfig<OpenAiImageParams> {
    return parseConfigForModel(this.key, this.paramsSchema, this.prepareConfig({
      draft: config,
      media: mediaEnvelopeFromConfig(config),
    }))
  }

  parseTask(task: Task): ParsedTask<OpenAiImageParams> {
    return { ...task, config: this.parseConfig(task.config) }
  }

  getTaskMode(): 'sync' {
    return 'sync'
  }

  getPricingInput(config: ParsedTaskConfig<OpenAiImageParams>) {
    return {
      taskKind: config.kind,
      provider: config.provider,
      model: config.model,
      pricingKey: `quality:${config.params.quality}`,
      billingMetric: 'image' as const,
      usageAmount: config.params.count,
    }
  }

  collectInputResources(config: ParsedTaskConfig<OpenAiImageParams>): MediaInput[] {
    return config.media.inputImages
  }
}
