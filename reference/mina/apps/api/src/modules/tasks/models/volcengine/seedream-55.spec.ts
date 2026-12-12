/** Seedream 5.5: ordinary generation/editing and up to 100-image layer decomposition. */
import type { MediaInput, Task, TaskConfig } from '@mina/contracts/modules/tasks'
import { mediaModelDisplayName } from '@mina/contracts/modules/tasks/model-display-names'
import {
  VOLCENGINE_SEEDREAM_5_5_FRAME,
  VOLCENGINE_SEEDREAM_5_5_MODEL,
  VOLCENGINE_SEEDREAM_5_5_PIXEL_SIZES,
  VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS,
  VOLCENGINE_SEEDREAM_5_5_SIZE_OPTIONS,
  VolcengineSeedream55ParamsSchema,
  type VolcengineSeedream55Params,
} from '@mina/contracts/modules/tasks/image-model-params'

import { TaskConfigValidationError } from '../../config/validation-error'
import type { ModelSpec, ParsedTaskConfig, ParsedTask, PrepareConfigInput } from '../model-spec'
import { assertMediaLimit, assertNoMediaItem, assertNoMediaItems, mediaConfigFromEnvelope, mediaEnvelopeFromConfig, parseConfigForModel, parseParams } from '../model-spec-base'

const defaults = VolcengineSeedream55ParamsSchema.parse({})

const pricingSize = (size: string): string => {
  const preset = VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS.find((label) =>
    (VOLCENGINE_SEEDREAM_5_5_PIXEL_SIZES[label] as readonly string[]).includes(size),
  )
  return preset ?? (/^\d+x\d+$/.test(size) ? 'custom' : size)
}


export class VolcengineSeedream55Spec implements ModelSpec<VolcengineSeedream55Params> {
  readonly key = { kind: 'image_generation', provider: 'volcengine', model: VOLCENGINE_SEEDREAM_5_5_MODEL } as const
  readonly paramsSchema = VolcengineSeedream55ParamsSchema
  readonly pricingProfile = {
    billingMetric: 'image',
    tiers: [...VOLCENGINE_SEEDREAM_5_5_SIZE_LABELS, 'auto', 'custom'].map((size) => `size:${size}`),
  } as const

  readonly capabilities = { media: { inputImages: { max: 10 } }, output: { images: true } } as const
  readonly publicDescriptor: NonNullable<ModelSpec['publicDescriptor']> = {
    displayName: mediaModelDisplayName(VOLCENGINE_SEEDREAM_5_5_MODEL),
    defaults,
    frame: VOLCENGINE_SEEDREAM_5_5_FRAME,
    fields: [
      { key: 'size', label: 'Size', kind: 'select', section: 'basic', defaultValue: '2K', options: VOLCENGINE_SEEDREAM_5_5_SIZE_OPTIONS },
      { key: 'count', label: 'Count', kind: 'integer', section: 'basic', defaultValue: 1, min: 1, max: 1, step: 1 },
      { key: 'layerDecomposition', label: 'Layer decomposition', kind: 'boolean', section: 'basic', defaultValue: false },
      { key: 'maxImages', label: 'Max images', kind: 'integer', section: 'advanced', defaultValue: 30, min: 2, max: 100, step: 1 },
      { key: 'textRecognition', label: 'Text recognition', kind: 'boolean', section: 'advanced', defaultValue: false },
      { key: 'background', label: 'Background', kind: 'select', section: 'advanced', defaultValue: 'auto', options: ['auto', 'transparent', 'opaque'].map((value) => ({ label: value, value })) },
      { key: 'optimizePromptMode', label: 'Prompt optimization', kind: 'select', section: 'advanced', defaultValue: 'standard', options: [{ label: 'standard', value: 'standard' }] },
      { key: 'outputFormat', label: 'Output format', kind: 'select', section: 'advanced', defaultValue: 'png', options: ['png', 'jpeg'].map((value) => ({ label: value, value })) },
      { key: 'watermark', label: 'Watermark', kind: 'boolean', section: 'advanced', defaultValue: false },
    ],
  }

  isPromptOptional(params: Record<string, unknown>): boolean {
    return params.layerDecomposition === true
  }

  prepareConfig(input: PrepareConfigInput): TaskConfig {
    const params = parseParams(this.paramsSchema, {
      ...input.draft.params,
      size: input.draft.params.size ?? (input.draft.params.layerDecomposition === true ? 'auto' : defaults.size),
    })
    const media = input.media
    assertNoMediaItem('Seedream 5.5 firstFrame', media.firstFrame)
    assertNoMediaItem('Seedream 5.5 lastFrame', media.lastFrame)
    assertNoMediaItems('Seedream 5.5 referenceImages', media.referenceImages)
    assertNoMediaItems('Seedream 5.5 referenceAudios', media.referenceAudios)
    assertNoMediaItems('Seedream 5.5 referenceVideos', media.referenceVideos)
    assertMediaLimit('Seedream 5.5 inputImages', media.inputImages, params.layerDecomposition ? 1 : 0, params.layerDecomposition ? 1 : 10)
    if (!this.isPromptOptional(params) && !input.draft.prompt.trim()) {
      throw new TaskConfigValidationError('Prompt is required.')
    }
    return {
      ...this.key,
      prompt: input.draft.prompt,
      media: mediaConfigFromEnvelope(media),
      params: params.layerDecomposition ? params : { ...params, maxImages: defaults.maxImages },
    }
  }

  parseConfig(config: TaskConfig): ParsedTaskConfig<VolcengineSeedream55Params> {
    const allowEmptyPrompt = this.isPromptOptional(config.params)
    parseConfigForModel(this.key, this.paramsSchema, config, allowEmptyPrompt)
    return parseConfigForModel(this.key, this.paramsSchema, this.prepareConfig({ draft: config, media: mediaEnvelopeFromConfig(config) }), allowEmptyPrompt)
  }

  parseTask(task: Task): ParsedTask<VolcengineSeedream55Params> {
    return { ...task, config: this.parseConfig(task.config) }
  }

  getTaskMode(): 'sync' { return 'sync' }

  getPricingInput(config: ParsedTaskConfig<VolcengineSeedream55Params>) {
    return {
      taskKind: config.kind,
      provider: config.provider,
      model: config.model,
      pricingKey: `size:${pricingSize(config.params.size)}`,
      billingMetric: 'image' as const,
      usageAmount: config.params.layerDecomposition ? config.params.maxImages : 1,
    }
  }

  collectInputResources(config: ParsedTaskConfig<VolcengineSeedream55Params>): MediaInput[] {
    return config.media.inputImages
  }
}
