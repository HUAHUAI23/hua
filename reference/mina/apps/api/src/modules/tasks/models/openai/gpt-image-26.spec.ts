/** OpenAI GPT Image 2.6: official Images API generation and editing models. */
import type { MediaInput, Task, TaskConfig } from '@mina/contracts/modules/tasks'
import {
  GptImage26ParamsSchema,
  OPENAI_GPT_IMAGE_2_6_COMPLEXITIES,
  OPENAI_GPT_IMAGE_2_6_FLARE_MODEL,
  OPENAI_IMAGE_MAX_INPUT_IMAGES,
  OPENAI_IMAGE_OUTPUT_FORMATS,
  OPENAI_IMAGE_QUALITIES,
  OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL,
  OPENAI_IMAGE_BACKGROUNDS,
  OPENAI_IMAGE_FRAME,
  OPENAI_IMAGE_MODERATIONS,
  type GptImage26Params,
} from '@mina/contracts/modules/tasks/image-model-params'
import { mediaModelDisplayName } from '@mina/contracts/modules/tasks/model-display-names'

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

const models = new Set<string>([OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL, OPENAI_GPT_IMAGE_2_6_FLARE_MODEL])
const selectOptions = (values: readonly string[]) => values.map((value) => ({ label: value, value }))
const defaults = GptImage26ParamsSchema.parse({})

export class OpenAiGptImage26Spec implements ModelSpec<GptImage26Params> {
  readonly key: { kind: 'image_generation'; provider: 'openai'; model: string }
  readonly paramsSchema = GptImage26ParamsSchema
  readonly pricingProfile: ModelPricingProfile
  readonly publicDescriptor: NonNullable<ModelSpec['publicDescriptor']>
  readonly capabilities = {
    media: { inputImages: { max: OPENAI_IMAGE_MAX_INPUT_IMAGES } },
    output: { images: true },
  } as const

  constructor(model: string = OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL) {
    if (!models.has(model)) throw new Error(`Unsupported OpenAI GPT Image 2.6 model: ${model}`)
    this.key = { kind: 'image_generation', provider: 'openai', model }
    this.pricingProfile = {
      billingMetric: 'image',
      tiers: OPENAI_IMAGE_QUALITIES.map((quality) => `quality:${quality}`),
    }
    this.publicDescriptor = {
      displayName: mediaModelDisplayName(model),
      defaults,
      frame: OPENAI_IMAGE_FRAME,
      fields: [
        {
          key: 'size', label: 'Size', kind: 'select', section: 'basic', defaultValue: defaults.size,
          options: [{ label: 'auto', value: 'auto' }, ...OPENAI_IMAGE_FRAME.resolutions.flatMap((resolution) =>
            Object.entries(OPENAI_IMAGE_FRAME.sizes?.[resolution.value] ?? {}).map(([ratio, size]) => ({
              label: `${resolution.label} · ${ratio} · ${size}`, value: size,
            })))],
        },
        { key: 'count', label: 'Count', kind: 'integer', section: 'basic', defaultValue: defaults.count, min: 1, max: 10, step: 1 },
        { key: 'quality', label: 'Quality', kind: 'select', section: 'basic', defaultValue: defaults.quality, options: selectOptions(OPENAI_IMAGE_QUALITIES) },
        { key: 'complexity', label: 'Complexity', kind: 'select', section: 'basic', defaultValue: defaults.complexity, options: selectOptions(OPENAI_GPT_IMAGE_2_6_COMPLEXITIES) },
        { key: 'background', label: 'Background', kind: 'select', section: 'advanced', defaultValue: defaults.background, options: selectOptions(OPENAI_IMAGE_BACKGROUNDS) },
        { key: 'outputFormat', label: 'Output format', kind: 'select', section: 'advanced', defaultValue: defaults.outputFormat, options: selectOptions(OPENAI_IMAGE_OUTPUT_FORMATS) },
        { key: 'moderation', label: 'Moderation', kind: 'select', section: 'advanced', defaultValue: defaults.moderation, options: selectOptions(OPENAI_IMAGE_MODERATIONS) },
      ],
    }
  }

  prepareConfig(input: PrepareConfigInput): TaskConfig {
    const params = parseParams(this.paramsSchema, input.draft.params)
    const media = imageMediaEnvelope(input.media)
    assertNoMediaItem('OpenAI GPT Image 2.6 firstFrame', media.firstFrame)
    assertNoMediaItem('OpenAI GPT Image 2.6 lastFrame', media.lastFrame)
    assertNoMediaItems('OpenAI GPT Image 2.6 referenceImages', media.referenceImages)
    assertNoMediaItems('OpenAI GPT Image 2.6 referenceAudios', media.referenceAudios)
    assertNoMediaItems('OpenAI GPT Image 2.6 referenceVideos', media.referenceVideos)
    assertMediaLimit('OpenAI GPT Image 2.6 inputImages', media.inputImages, undefined, OPENAI_IMAGE_MAX_INPUT_IMAGES)
    if (Array.from(input.draft.prompt).length > 32_000) throw new TaskConfigValidationError('Prompt must not exceed 32,000 characters.')
    if (!input.draft.prompt.trim()) throw new TaskConfigValidationError('Prompt is required.')
    return { ...this.key, prompt: input.draft.prompt, media: mediaConfigFromEnvelope(media), params }
  }

  parseConfig(config: TaskConfig): ParsedTaskConfig<GptImage26Params> {
    return parseConfigForModel(this.key, this.paramsSchema, this.prepareConfig({
      draft: config,
      media: mediaEnvelopeFromConfig(config),
    }))
  }

  parseTask(task: Task): ParsedTask<GptImage26Params> {
    return { ...task, config: this.parseConfig(task.config) }
  }

  getTaskMode(): 'sync' { return 'sync' }

  getPricingInput(config: ParsedTaskConfig<GptImage26Params>) {
    return {
      taskKind: config.kind,
      provider: config.provider,
      model: config.model,
      pricingKey: `quality:${config.params.quality}`,
      billingMetric: 'image' as const,
      usageAmount: config.params.count,
    }
  }

  collectInputResources(config: ParsedTaskConfig<GptImage26Params>): MediaInput[] {
    return config.media.inputImages
  }
}
