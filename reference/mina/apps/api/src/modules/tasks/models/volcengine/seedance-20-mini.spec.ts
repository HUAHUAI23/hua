/** Seedance 2.0 mini's independent capability contract. */
import type { MediaInput, Task, TaskConfig } from '@mina/contracts/modules/tasks'
import {
  VOLCENGINE_SEEDANCE_2_0_MINI_DURATIONS,
  VOLCENGINE_SEEDANCE_2_0_MINI_MODEL,
  VOLCENGINE_VIDEO_FRAME,
  VOLCENGINE_VIDEO_RATIOS,
  VolcengineSeedance20MiniParamsSchema,
  type VolcengineSeedance20MiniParams,
} from '@mina/contracts/modules/tasks/video-model-params'
import { filterFrameSelector } from '@mina/contracts/modules/tasks/frame-options'
import { TaskConfigValidationError } from '../../config/validation-error'
import type { ModelSpec, ParsedTask, ParsedTaskConfig, PrepareConfigInput } from '../model-spec'
import { assertMediaLimit, assertNoMediaItems, collectMediaInputs, mediaConfigFromEnvelope, mediaEnvelopeFromConfig, parseConfigForModel, parseParams } from '../model-spec-base'

const options = (values: readonly string[]) => values.map((value) => ({ label: value, value }))
const frame = filterFrameSelector(VOLCENGINE_VIDEO_FRAME, { resolutions: ['480p', '720p'] })

export class VolcengineSeedance20MiniSpec implements ModelSpec<VolcengineSeedance20MiniParams> {
  readonly key = { kind: 'video_generation', provider: 'volcengine', model: VOLCENGINE_SEEDANCE_2_0_MINI_MODEL } as const
  readonly paramsSchema = VolcengineSeedance20MiniParamsSchema
  readonly pricingProfile = {
    billingMetric: 'duration_second',
    tiers: ['resolution:480p', 'resolution:720p'],
  } as const
  readonly capabilities = {
    media: { firstFrame: true, lastFrame: true, referenceImages: { max: 9 }, referenceVideos: { max: 3 }, referenceAudios: { max: 3 } },
    output: { video: true, lastFrame: true },
  } as const
  readonly publicDescriptor: NonNullable<ModelSpec['publicDescriptor']> = {
    defaults: this.paramsSchema.parse({}),
    frame,
    fields: [
      { key: 'durationSeconds', label: 'Duration', kind: 'select', section: 'basic', defaultValue: 5, options: VOLCENGINE_SEEDANCE_2_0_MINI_DURATIONS.map((value) => ({ label: value === -1 ? 'Auto' : `${value}s`, value: String(value) })) },
      { key: 'ratio', label: 'Ratio', kind: 'select', section: 'basic', defaultValue: '16:9', options: options(VOLCENGINE_VIDEO_RATIOS) },
      { key: 'resolution', label: 'Resolution', kind: 'select', section: 'basic', defaultValue: '720p', options: options(['480p', '720p']) },
      ...(['generateAudio', 'returnLastFrame', 'watermark', 'webSearch'] as const).map((key) => ({ key, label: key, kind: 'boolean' as const, section: 'advanced' as const, defaultValue: key === 'generateAudio' })),
    ],
  }

  prepareConfig({ draft, media }: PrepareConfigInput): TaskConfig {
    const params = parseParams(this.paramsSchema, draft.params)
    assertNoMediaItems('Seedance 2.0 mini inputImages', media.inputImages)
    assertMediaLimit('Seedance 2.0 mini referenceImages', media.referenceImages, undefined, 9)
    assertMediaLimit('Seedance 2.0 mini referenceVideos', media.referenceVideos, undefined, 3)
    assertMediaLimit('Seedance 2.0 mini referenceAudios', media.referenceAudios, undefined, 3)
    const imageCount = media.referenceImages.length + (media.firstFrame ? 1 : 0) + (media.lastFrame ? 1 : 0)
    if (imageCount > 9) throw new TaskConfigValidationError('Seedance 2.0 mini supports at most 9 image inputs.')
    const references = media.referenceImages.length + media.referenceVideos.length + media.referenceAudios.length
    if (references > 15) throw new TaskConfigValidationError('Seedance 2.0 mini supports at most 15 reference media items.')
    if (media.lastFrame && !media.firstFrame) throw new TaskConfigValidationError('Seedance 2.0 mini lastFrame requires firstFrame.')
    if (media.firstFrame) {
      if (references > 0) throw new TaskConfigValidationError('Seedance 2.0 mini first/last frames cannot be mixed with reference media.')
      if (params.ratio !== 'adaptive') throw new TaskConfigValidationError('Seedance 2.0 mini first/last frames require adaptive ratio.')
    }
    if (media.referenceAudios.length > 0 && media.referenceImages.length + media.referenceVideos.length + (media.firstFrame ? 1 : 0) === 0) {
      throw new TaskConfigValidationError('Seedance 2.0 mini audio references require an image or video reference.')
    }
    return { ...this.key, prompt: draft.prompt, media: mediaConfigFromEnvelope(media), params }
  }

  parseConfig(config: TaskConfig): ParsedTaskConfig<VolcengineSeedance20MiniParams> {
    const parsed = parseConfigForModel(this.key, this.paramsSchema, config)
    return parseConfigForModel(this.key, this.paramsSchema, this.prepareConfig({ draft: parsed, media: mediaEnvelopeFromConfig(parsed) }))
  }
  parseTask(task: Task): ParsedTask<VolcengineSeedance20MiniParams> { return { ...task, config: this.parseConfig(task.config) } }
  getTaskMode(): 'async' { return 'async' }
  getPricingInput(config: ParsedTaskConfig<VolcengineSeedance20MiniParams>) {
    return { taskKind: config.kind, provider: config.provider, model: config.model, pricingKey: `resolution:${config.params.resolution}`, billingMetric: 'duration_second' as const, usageAmount: config.params.durationSeconds === -1 ? 15 : config.params.durationSeconds }
  }
  collectInputResources(config: ParsedTaskConfig<VolcengineSeedance20MiniParams>): MediaInput[] { return collectMediaInputs(config) }
}
