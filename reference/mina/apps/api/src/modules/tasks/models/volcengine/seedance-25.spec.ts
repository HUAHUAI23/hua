/** Seedance 2.5 的素材、任务类型约束及按实际秒数结算。 */
import type { MediaInput, Task, TaskConfig } from '@mina/contracts/modules/tasks'
import {
  VOLCENGINE_SEEDANCE_2_5_MODEL,
  VOLCENGINE_SEEDANCE_2_5_DURATIONS,
  VOLCENGINE_SEEDANCE_2_5_TASK_TYPES,
  VOLCENGINE_SEEDANCE_2_5_OUTPUT_FORMATS,
  VOLCENGINE_VIDEO_FRAME,
  VOLCENGINE_VIDEO_RATIOS,
  VOLCENGINE_VIDEO_RESOLUTIONS,
  VolcengineSeedance25ParamsSchema,
  type VolcengineSeedance25Params,
} from '@mina/contracts/modules/tasks/video-model-params'
import { TaskConfigValidationError } from '../../config/validation-error'
import type { ModelSpec, ParsedTask, ParsedTaskConfig, PrepareConfigInput } from '../model-spec'
import { assertMediaLimit, assertNoMediaItems, collectMediaInputs, mediaConfigFromEnvelope, mediaEnvelopeFromConfig, parseConfigForModel, parseParams } from '../model-spec-base'
const options = (values: readonly string[]) => values.map((value) => ({ label: value, value }))

const validateKnownDurations = (inputs: MediaInput[], label: string, min = 2): number => {
  let total = 0
  for (const input of inputs) {
    const duration = input.metadata?.durationSeconds
    // 外链和仅提供素材数量的估价没有时长信息，由上游校验实际媒体内容。
    if (duration === undefined) continue
    if (typeof duration !== 'number' || !Number.isFinite(duration) || duration < min || duration > 30) {
      throw new TaskConfigValidationError(`Seedance 2.5 ${label} duration must be ${min}-30 seconds.`)
    }
    total += duration
  }
  if (total > 30) throw new TaskConfigValidationError(`Seedance 2.5 ${label} total duration must not exceed 30 seconds.`)
  return total
}

export class VolcengineSeedance25Spec implements ModelSpec<VolcengineSeedance25Params> {
  readonly key = { kind: 'video_generation', provider: 'volcengine', model: VOLCENGINE_SEEDANCE_2_5_MODEL } as const
  readonly paramsSchema = VolcengineSeedance25ParamsSchema
  readonly pricingProfile = {
    billingMetric: 'duration_second',
    tiers: VOLCENGINE_VIDEO_RESOLUTIONS.map((resolution) => `resolution:${resolution}`),
  } as const

  readonly capabilities = {
    media: { firstFrame: true, lastFrame: true, referenceImages: { max: 30 }, referenceVideos: { max: 10 }, referenceAudios: { max: 10 } },
    output: { video: true, lastFrame: true },
  } as const
  readonly publicDescriptor: NonNullable<ModelSpec['publicDescriptor']> = {
    defaults: this.paramsSchema.parse({}),
    frame: VOLCENGINE_VIDEO_FRAME,
    fields: [
      { key: 'omniReferenceTaskType', label: 'Reference task type', kind: 'select', section: 'basic', defaultValue: 'auto', options: options(VOLCENGINE_SEEDANCE_2_5_TASK_TYPES) },
      { key: 'durationSeconds', label: 'Duration', kind: 'select', section: 'basic', defaultValue: -1, options: VOLCENGINE_SEEDANCE_2_5_DURATIONS.map((value) => ({ label: value === -1 ? 'Auto' : `${value}s`, value: String(value) })) },
      { key: 'ratio', label: 'Ratio', kind: 'select', section: 'basic', defaultValue: 'adaptive', options: options(VOLCENGINE_VIDEO_RATIOS) },
      { key: 'resolution', label: 'Resolution', kind: 'select', section: 'basic', defaultValue: '720p', options: options(VOLCENGINE_VIDEO_RESOLUTIONS) },
      { key: 'outputFormat', label: 'Output format', kind: 'select', section: 'advanced', defaultValue: 'mp4', options: options(VOLCENGINE_SEEDANCE_2_5_OUTPUT_FORMATS) },
      ...(['generateAudio', 'returnLastFrame', 'watermark', 'webSearch'] as const).map((key) => ({ key, label: key, kind: 'boolean' as const, section: 'advanced' as const, defaultValue: key === 'generateAudio' })),
    ],
  }


  prepareConfig({ draft, media }: PrepareConfigInput): TaskConfig {
    const params = parseParams(this.paramsSchema, draft.params)
    assertNoMediaItems('Seedance 2.5 inputImages', media.inputImages)
    assertMediaLimit('Seedance 2.5 referenceImages', media.referenceImages, undefined, 30)
    assertMediaLimit('Seedance 2.5 referenceVideos', media.referenceVideos, undefined, 10)
    assertMediaLimit('Seedance 2.5 referenceAudios', media.referenceAudios, undefined, 10)
    const references = media.referenceImages.length + media.referenceVideos.length + media.referenceAudios.length
    if (media.lastFrame && !media.firstFrame) throw new TaskConfigValidationError('Seedance 2.5 lastFrame requires firstFrame.')
    if (media.firstFrame) {
      if (references > 0) throw new TaskConfigValidationError('Seedance 2.5 first/last frames cannot be mixed with reference media.')
      if (params.ratio !== 'adaptive') throw new TaskConfigValidationError('Seedance 2.5 first/last frames require adaptive ratio.')
    }
    if (params.omniReferenceTaskType !== 'auto' && references === 0) {
      throw new TaskConfigValidationError('Seedance 2.5 reference task type requires reference media.')
    }
    if (params.omniReferenceTaskType === 'edit' || params.omniReferenceTaskType === 'extend') {
      assertMediaLimit('Seedance 2.5 edit/extend referenceVideos', media.referenceVideos, 1, 10)
    }
    // 多视频编辑的目标由上游按提示词选择，本地不猜测哪一个是待编辑视频。
    const videoDuration = validateKnownDurations(media.referenceVideos, 'referenceVideos', params.omniReferenceTaskType === 'edit' && media.referenceVideos.length === 1 ? 4 : 2)
    const audioDuration = validateKnownDurations(media.referenceAudios, 'referenceAudios')
    if (videoDuration + audioDuration > 30) throw new TaskConfigValidationError('Seedance 2.5 reference media total duration must not exceed 30 seconds.')
    return { ...this.key, prompt: draft.prompt, media: mediaConfigFromEnvelope(media), params }
  }

  parseConfig(config: TaskConfig): ParsedTaskConfig<VolcengineSeedance25Params> {
    const parsed = parseConfigForModel(this.key, this.paramsSchema, config)
    return parseConfigForModel(this.key, this.paramsSchema, this.prepareConfig({ draft: parsed, media: mediaEnvelopeFromConfig(parsed) }))
  }

  parseTask(task: Task): ParsedTask<VolcengineSeedance25Params> {
    return { ...task, config: this.parseConfig(task.config) }
  }

  getTaskMode(): 'async' { return 'async' }

  getPricingInput(config: ParsedTaskConfig<VolcengineSeedance25Params>) {
    return {
      taskKind: config.kind, provider: config.provider, model: config.model,
      pricingKey: `resolution:${config.params.resolution}`, billingMetric: 'duration_second' as const,
      usageAmount: config.params.durationSeconds === -1 ? 30 : config.params.durationSeconds,
    }
  }

  collectInputResources(config: ParsedTaskConfig<VolcengineSeedance25Params>): MediaInput[] { return collectMediaInputs(config) }
}
