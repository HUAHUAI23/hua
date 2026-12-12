/** Seedance 2.5 Flash's independent capability contract. */
import type { MediaInput, Task, TaskConfig } from '@mina/contracts/modules/tasks'
import {
  VOLCENGINE_SEEDANCE_2_5_FLASH_DURATIONS,
  VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL,
  VOLCENGINE_SEEDANCE_2_5_OUTPUT_FORMATS,
  VOLCENGINE_SEEDANCE_2_5_TASK_TYPES,
  VOLCENGINE_VIDEO_FRAME,
  VOLCENGINE_VIDEO_RATIOS,
  VolcengineSeedance25FlashParamsSchema,
  type VolcengineSeedance25FlashParams,
} from '@mina/contracts/modules/tasks/video-model-params'
import { filterFrameSelector } from '@mina/contracts/modules/tasks/frame-options'
import { TaskConfigValidationError } from '../../config/validation-error'
import type { ModelSpec, ParsedTask, ParsedTaskConfig, PrepareConfigInput } from '../model-spec'
import { assertMediaLimit, assertNoMediaItems, collectMediaInputs, mediaConfigFromEnvelope, mediaEnvelopeFromConfig, parseConfigForModel, parseParams } from '../model-spec-base'

const options = (values: readonly string[]) => values.map((value) => ({ label: value, value }))
const frame = filterFrameSelector(VOLCENGINE_VIDEO_FRAME, { resolutions: ['480p', '720p'] })

const validateKnownDurations = (inputs: MediaInput[], label: string, min = 2): number => {
  let total = 0
  for (const input of inputs) {
    const duration = input.metadata?.durationSeconds
    if (duration === undefined) continue
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < min || duration > 30) {
      throw new TaskConfigValidationError(`Seedance 2.5 Flash ${label} duration must be ${min}-30 seconds.`)
    }
    total += duration
  }
  if (total > 30) throw new TaskConfigValidationError(`Seedance 2.5 Flash ${label} total duration must not exceed 30 seconds.`)
  return total
}

export class VolcengineSeedance25FlashSpec implements ModelSpec<VolcengineSeedance25FlashParams> {
  readonly key = { kind: 'video_generation', provider: 'volcengine', model: VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL } as const
  readonly paramsSchema = VolcengineSeedance25FlashParamsSchema
  readonly pricingProfile = { billingMetric: 'duration_second', tiers: ['resolution:480p', 'resolution:720p'] } as const
  readonly capabilities = {
    media: { firstFrame: true, lastFrame: true, referenceImages: { max: 10 }, referenceVideos: { max: 5 }, referenceAudios: { max: 5 } },
    output: { video: true, lastFrame: true },
  } as const
  readonly publicDescriptor: NonNullable<ModelSpec['publicDescriptor']> = {
    defaults: this.paramsSchema.parse({}), frame,
    fields: [
      { key: 'omniReferenceTaskType', label: 'Reference task type', kind: 'select', section: 'basic', defaultValue: 'auto', options: options(VOLCENGINE_SEEDANCE_2_5_TASK_TYPES) },
      { key: 'durationSeconds', label: 'Duration', kind: 'select', section: 'basic', defaultValue: -1, options: VOLCENGINE_SEEDANCE_2_5_FLASH_DURATIONS.map((value) => ({ label: value === -1 ? 'Auto' : `${value}s`, value: String(value) })) },
      { key: 'ratio', label: 'Ratio', kind: 'select', section: 'basic', defaultValue: 'adaptive', options: options(VOLCENGINE_VIDEO_RATIOS) },
      { key: 'resolution', label: 'Resolution', kind: 'select', section: 'basic', defaultValue: '720p', options: options(['480p', '720p']) },
      { key: 'outputFormat', label: 'Output format', kind: 'select', section: 'advanced', defaultValue: 'mp4', options: options(VOLCENGINE_SEEDANCE_2_5_OUTPUT_FORMATS) },
      ...(['generateAudio', 'returnLastFrame', 'watermark', 'webSearch'] as const).map((key) => ({ key, label: key, kind: 'boolean' as const, section: 'advanced' as const, defaultValue: key === 'generateAudio' })),
    ],
  }

  prepareConfig({ draft, media }: PrepareConfigInput): TaskConfig {
    const params = parseParams(this.paramsSchema, draft.params)
    assertNoMediaItems('Seedance 2.5 Flash inputImages', media.inputImages)
    assertMediaLimit('Seedance 2.5 Flash referenceImages', media.referenceImages, undefined, 10)
    assertMediaLimit('Seedance 2.5 Flash referenceVideos', media.referenceVideos, undefined, 5)
    assertMediaLimit('Seedance 2.5 Flash referenceAudios', media.referenceAudios, undefined, 5)
    const imageCount = media.referenceImages.length + (media.firstFrame ? 1 : 0) + (media.lastFrame ? 1 : 0)
    if (imageCount > 10) throw new TaskConfigValidationError('Seedance 2.5 Flash supports at most 10 image inputs.')
    const references = media.referenceImages.length + media.referenceVideos.length + media.referenceAudios.length
    if (references > 20) throw new TaskConfigValidationError('Seedance 2.5 Flash supports at most 20 reference media items.')
    if (media.lastFrame && !media.firstFrame) throw new TaskConfigValidationError('Seedance 2.5 Flash lastFrame requires firstFrame.')
    if (media.firstFrame) {
      if (references > 0) throw new TaskConfigValidationError('Seedance 2.5 Flash first/last frames cannot be mixed with reference media.')
      if (params.ratio !== 'adaptive') throw new TaskConfigValidationError('Seedance 2.5 Flash first/last frames require adaptive ratio.')
    }
    if (params.omniReferenceTaskType !== 'auto' && references === 0) throw new TaskConfigValidationError('Seedance 2.5 Flash task type requires reference media.')
    if (params.omniReferenceTaskType === 'edit' || params.omniReferenceTaskType === 'extend') assertMediaLimit('Seedance 2.5 Flash edit/extend referenceVideos', media.referenceVideos, 1, 5)
    const videoDuration = validateKnownDurations(media.referenceVideos, 'referenceVideos', params.omniReferenceTaskType === 'edit' && media.referenceVideos.length === 1 ? 4 : 2)
    const audioDuration = validateKnownDurations(media.referenceAudios, 'referenceAudios')
    if (videoDuration + audioDuration > 30) throw new TaskConfigValidationError('Seedance 2.5 Flash reference media total duration must not exceed 30 seconds.')
    return { ...this.key, prompt: draft.prompt, media: mediaConfigFromEnvelope(media), params }
  }
  parseConfig(config: TaskConfig): ParsedTaskConfig<VolcengineSeedance25FlashParams> {
    const parsed = parseConfigForModel(this.key, this.paramsSchema, config)
    return parseConfigForModel(this.key, this.paramsSchema, this.prepareConfig({ draft: parsed, media: mediaEnvelopeFromConfig(parsed) }))
  }
  parseTask(task: Task): ParsedTask<VolcengineSeedance25FlashParams> { return { ...task, config: this.parseConfig(task.config) } }
  getTaskMode(): 'async' { return 'async' }
  getPricingInput(config: ParsedTaskConfig<VolcengineSeedance25FlashParams>) {
    return { taskKind: config.kind, provider: config.provider, model: config.model, pricingKey: `resolution:${config.params.resolution}`, billingMetric: 'duration_second' as const, usageAmount: config.params.durationSeconds === -1 ? 30 : config.params.durationSeconds }
  }
  collectInputResources(config: ParsedTaskConfig<VolcengineSeedance25FlashParams>): MediaInput[] { return collectMediaInputs(config) }
}
