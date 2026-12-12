/** 接入 Seedream Pro 的单图生成、透明编辑与图层拆分，保留独立的型号约束。 */
import type { MediaInput, Task, TaskConfig } from '@mina/contracts/modules/tasks'
import {
  VOLCENGINE_SEEDREAM_5_PRO_MODEL,
  VOLCENGINE_SEEDREAM_5_PRO_FRAME,
  VOLCENGINE_SEEDREAM_5_PRO_SIZE_LABELS,
  VOLCENGINE_SEEDREAM_5_PRO_SIZE_OPTIONS,
  VolcengineSeedreamProParamsSchema,
  type VolcengineSeedreamProParams,
} from '@mina/contracts/modules/tasks/image-model-params'

import { TaskConfigValidationError } from '../../config/validation-error'
import type { ModelSpec, ParsedTaskConfig, ParsedTask, PrepareConfigInput } from '../model-spec'
import { assertMediaLimit, assertNoMediaItem, assertNoMediaItems, mediaConfigFromEnvelope, mediaEnvelopeFromConfig, parseConfigForModel, parseParams } from '../model-spec-base'

export class VolcengineSeedreamProSpec implements ModelSpec<VolcengineSeedreamProParams> {
  readonly key = { kind: 'image_generation', provider: 'volcengine', model: VOLCENGINE_SEEDREAM_5_PRO_MODEL } as const
  readonly paramsSchema = VolcengineSeedreamProParamsSchema
  /** `auto` is the layer-decomposition size; any explicit pixel size bills as `custom`. */
  readonly pricingProfile = {
    billingMetric: 'image',
    tiers: [...VOLCENGINE_SEEDREAM_5_PRO_SIZE_LABELS, 'auto', 'custom'].map((size) => `size:${size}`),
  } as const

  readonly capabilities = { media: { inputImages: { max: 10 } }, output: { images: true } } as const
  readonly publicDescriptor: NonNullable<ModelSpec['publicDescriptor']> = {
    defaults: this.paramsSchema.parse({}),
    frame: VOLCENGINE_SEEDREAM_5_PRO_FRAME,
    fields: [
      { key: 'size', label: 'Size', kind: 'select', section: 'basic', defaultValue: '2K', options: VOLCENGINE_SEEDREAM_5_PRO_SIZE_OPTIONS },
      { key: 'count', label: 'Count', kind: 'integer', section: 'basic', defaultValue: 1, min: 1, max: 1, step: 1 },
      { key: 'layerDecomposition', label: 'Layer decomposition', kind: 'boolean', section: 'advanced', defaultValue: false },
      { key: 'background', label: 'Background', kind: 'select', section: 'advanced', defaultValue: 'opaque', options: ['opaque', 'transparent'].map((value) => ({ label: value, value })) },
      { key: 'optimizePromptMode', label: 'Prompt optimization', kind: 'select', section: 'advanced', defaultValue: 'standard', options: ['standard', 'fast'].map((value) => ({ label: value, value })) },
      { key: 'outputFormat', label: 'Output format', kind: 'select', section: 'advanced', options: ['png', 'jpeg'].map((value) => ({ label: value, value })) },
      { key: 'watermark', label: 'Watermark', kind: 'boolean', section: 'advanced', defaultValue: false },
    ],
  }


  isPromptOptional(params: Record<string, unknown>): boolean {
    return params.layerDecomposition === true
  }

  prepareConfig(input: PrepareConfigInput): TaskConfig {
    const params = parseParams(this.paramsSchema, {
      ...input.draft.params,
      size: input.draft.params.size ?? (input.draft.params.layerDecomposition === true ? 'auto' : '2K'),
    })
    const media = input.media
    assertNoMediaItem('Seedream Pro firstFrame', media.firstFrame)
    assertNoMediaItem('Seedream Pro lastFrame', media.lastFrame)
    assertNoMediaItems('Seedream Pro referenceImages', media.referenceImages)
    assertNoMediaItems('Seedream Pro referenceAudios', media.referenceAudios)
    assertNoMediaItems('Seedream Pro referenceVideos', media.referenceVideos)
    const singleInput = params.layerDecomposition || params.background === 'transparent'
    assertMediaLimit('Seedream Pro inputImages', media.inputImages, singleInput ? 1 : undefined, singleInput ? 1 : 10)
    if (!this.isPromptOptional(params) && !input.draft.prompt.trim()) {
      throw new TaskConfigValidationError('Prompt is required.')
    }
    if (params.background === 'transparent') {
      const inputImage = media.inputImages[0]
      const mimeType = inputImage?.metadata?.mimeType ?? /^data:([^;,]+)/.exec(inputImage?.url ?? '')?.[1]
      if (mimeType === 'image/jpeg' || inputImage?.metadata?.hasAlpha === false) {
        throw new TaskConfigValidationError('Transparent image editing requires an input image with an alpha channel.')
      }
    }
    return { ...this.key, prompt: input.draft.prompt, media: mediaConfigFromEnvelope(media), params }
  }

  parseConfig(config: TaskConfig): ParsedTaskConfig<VolcengineSeedreamProParams> {
    // 先确认身份，避免 prepareConfig 的规范信封掩盖错误的 model/provider。
    const allowEmptyPrompt = this.isPromptOptional(config.params)
    parseConfigForModel(this.key, this.paramsSchema, config, allowEmptyPrompt)
    return parseConfigForModel(this.key, this.paramsSchema, this.prepareConfig({ draft: config, media: mediaEnvelopeFromConfig(config) }), allowEmptyPrompt)
  }

  parseTask(task: Task): ParsedTask<VolcengineSeedreamProParams> {
    return { ...task, config: this.parseConfig(task.config) }
  }

  getTaskMode(): 'sync' { return 'sync' }

  getPricingInput(config: ParsedTaskConfig<VolcengineSeedreamProParams>) {
    return {
      taskKind: config.kind, provider: config.provider, model: config.model,
      pricingKey: `size:${/^\d+x\d+$/.test(config.params.size) ? 'custom' : config.params.size}`,
      billingMetric: 'image' as const,
      usageAmount: config.params.layerDecomposition ? 17 : 1,
    }
  }

  collectInputResources(config: ParsedTaskConfig<VolcengineSeedreamProParams>): MediaInput[] {
    return config.media.inputImages
  }
}
