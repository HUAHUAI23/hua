import { filterFrameSelector, type FrameSelector } from '@mina/contracts/modules/tasks/frame-options'
import { mediaModelDisplayName } from '@mina/contracts/modules/tasks/model-display-names'
import {
  GOOGLE_VIDEO_DURATIONS,
  GOOGLE_VIDEO_FRAME,
  GOOGLE_VIDEO_PERSON_GENERATION,
  GoogleVeoParamsSchema,
  VOLCENGINE_VIDEO_FRAME,
  VOLCENGINE_VIDEO_RATIOS,
  VOLCENGINE_VIDEO_SERVICE_TIERS,
  VOLCENGINE_SEEDANCE_2_0_MINI_MODEL,
  VolcengineSeedance20MiniParamsSchema,
  VolcengineSeedanceParamsSchema,
  type GoogleVeoParams,
  type VolcengineSeedanceParams,
} from '@mina/contracts/modules/tasks/video-model-params'

import { applyFramePatch, FramePicker } from '../../../../components/form/FramePicker'
import { useMessages } from '../../../../app/i18n-provider'
import type { ClientModelSpec } from './client-model-registry'
import type { TaskParams } from '../model-form-utils'
import { seedance25ClientModelSpec } from './seedance-25-spec'
import { seedance25FlashClientModelSpec } from './seedance-25-flash-spec'
import { withNodeTaskFieldGroup } from '../form-context'

const option = (value: string) => ({ label: value, value })

/** Seedance Fast is the same grid minus 1080p. */
const seedanceFrame = (supports1080p: boolean): FrameSelector =>
  supports1080p ? VOLCENGINE_VIDEO_FRAME : filterFrameSelector(VOLCENGINE_VIDEO_FRAME, { resolutions: ['480p', '720p'] })
const normalizeLegacySeedanceParams = (params: TaskParams, max: number): TaskParams => ({
  ...params,
  durationSeconds: params.durationSeconds === -1 || (typeof params.durationSeconds === 'number' && Number.isInteger(params.durationSeconds) && params.durationSeconds >= 4 && params.durationSeconds <= max) ? params.durationSeconds : 5,
})
const numericOption = (value: number) => ({ label: `${value}s`, value: String(value) })

const normalizeSeedance20MiniParams = (params: TaskParams): TaskParams => {
  const duration = params.durationSeconds
  const ratio = params.ratio
  return {
    durationSeconds: duration === -1 || (typeof duration === 'number' && Number.isInteger(duration) && duration >= 4 && duration <= 15) ? duration : 5,
    generateAudio: typeof params.generateAudio === 'boolean' ? params.generateAudio : true,
    resolution: params.resolution === '480p' || params.resolution === '720p' ? params.resolution : '720p',
    ratio: typeof ratio === 'string' && (VOLCENGINE_VIDEO_RATIOS as readonly string[]).includes(ratio) ? ratio : '16:9',
    returnLastFrame: typeof params.returnLastFrame === 'boolean' ? params.returnLastFrame : false,
    watermark: typeof params.watermark === 'boolean' ? params.watermark : false,
    webSearch: typeof params.webSearch === 'boolean' ? params.webSearch : false,
  }
}

const googleDurationOptions = GOOGLE_VIDEO_DURATIONS.map(numericOption)
const googlePersonGenerationOptions = GOOGLE_VIDEO_PERSON_GENERATION.map(option)

const GoogleVeoBasicFields = withNodeTaskFieldGroup<Partial<GoogleVeoParams>, unknown>({
  defaultValues: {},
  render: ({ group }) => {
    const m = useMessages()
    return (
      <>
        <group.AppField name="aspectRatio">
          {(ratioField) => (
            <group.AppField name="resolution">
              {(resolutionField) => (
                <FramePicker
                  ariaLabel={m.workflow_canvas_resolution()}
                  onChange={(patch) => applyFramePatch(patch, {
                    aspectRatio: (value) => ratioField.handleChange(value as never),
                    resolution: (value) => resolutionField.handleChange(value as never),
                  })}
                  params={{ aspectRatio: ratioField.state.value, resolution: resolutionField.state.value }}
                  selector={GOOGLE_VIDEO_FRAME}
                />
              )}
            </group.AppField>
          )}
        </group.AppField>
        <group.AppField name="durationSeconds">
          {(field) => <field.SelectField ariaLabel={m.workflow_canvas_duration()} options={googleDurationOptions} valueKind="number" />}
        </group.AppField>
      </>
    )
  },
})

const GoogleVeoAdvancedFields = withNodeTaskFieldGroup<Partial<GoogleVeoParams>, unknown>({
  defaultValues: {},
  render: ({ group }) => {
    const m = useMessages()
    return (
      <>
        <group.AppField name="personGeneration">
          {(field) => <field.SelectField label={m.workflow_canvas_person_generation()} options={googlePersonGenerationOptions} />}
        </group.AppField>
      </>
    )
  },
})

const SeedanceBasicFields = withNodeTaskFieldGroup<Partial<VolcengineSeedanceParams>, unknown, {
  maxDuration: number
  minDuration: number
  supports1080p: boolean
  supportsAutoDuration?: boolean
}>({
  defaultValues: {},
  render: ({ group, maxDuration, minDuration, supports1080p, supportsAutoDuration = false }) => {
    const m = useMessages()
    const frame = seedanceFrame(supports1080p)
    return (
      <>
        <group.AppField name="ratio">
          {(ratioField) => (
            <group.AppField name="resolution">
              {(resolutionField) => (
                <FramePicker
                  ariaLabel={m.workflow_canvas_resolution()}
                  onChange={(patch) => applyFramePatch(patch, {
                    ratio: (value) => ratioField.handleChange(value as never),
                    resolution: (value) => resolutionField.handleChange(value as never),
                  })}
                  params={{ ratio: ratioField.state.value, resolution: resolutionField.state.value }}
                  selector={frame}
                />
              )}
            </group.AppField>
          )}
        </group.AppField>
        <group.AppField name="durationSeconds">
          {(field) => supportsAutoDuration
            ? <field.SelectField ariaLabel={m.workflow_canvas_duration()} valueKind="number" options={[-1, ...Array.from({ length: maxDuration - minDuration + 1 }, (_, index) => minDuration + index)].map((value) => ({ label: value === -1 ? m.workflow_canvas_option_auto() : `${value}s`, value })) as never} />
            : <field.NumberField ariaLabel={m.workflow_canvas_duration()} max={maxDuration} min={minDuration} step={1} />}
        </group.AppField>
      </>
    )
  },
})

const SeedanceAdvancedFields = withNodeTaskFieldGroup<Partial<VolcengineSeedanceParams & { watermark?: boolean }>, unknown, {
  supportsCameraFixed: boolean
  supportsGenerateAudio: boolean
  supportsReturnLastFrame: boolean
  supportsServiceTier: boolean
  supportsWebSearch: boolean
  supportsWatermark?: boolean
}>({
  defaultValues: {},
  render: ({
    group,
    supportsCameraFixed,
    supportsGenerateAudio,
    supportsReturnLastFrame,
    supportsServiceTier,
    supportsWebSearch,
    supportsWatermark = false,
  }) => {
    const m = useMessages()
    const volcengineServiceTierOptions = [{ label: m.workflow_canvas_option_default(), value: '' }, ...VOLCENGINE_VIDEO_SERVICE_TIERS.map(option)]
    return (
      <>
        {supportsGenerateAudio ? (
          <group.AppField name="generateAudio">
            {(field) => <field.SwitchField label={m.workflow_canvas_generate_audio()} />}
          </group.AppField>
        ) : null}
        {supportsCameraFixed ? (
          <group.AppField name="cameraFixed">
            {(field) => <field.SwitchField label={m.workflow_canvas_fixed_camera()} />}
          </group.AppField>
        ) : null}
        {supportsReturnLastFrame ? (
          <group.AppField name="returnLastFrame">
            {(field) => <field.SwitchField label={m.workflow_canvas_return_last_frame()} />}
          </group.AppField>
        ) : null}
        {supportsServiceTier ? (
          <group.AppField name="serviceTier">
            {(field) => <field.SelectField label={m.workflow_canvas_service_tier()} options={volcengineServiceTierOptions} />}
          </group.AppField>
        ) : null}
        {supportsWebSearch ? (
          <group.AppField name="webSearch">
            {(field) => <field.SwitchField label={m.workflow_canvas_web_search()} />}
          </group.AppField>
        ) : null}
        {supportsWatermark ? (
          <group.AppField name="watermark">
            {(field) => <field.SwitchField label={m.workflow_canvas_watermark()} />}
          </group.AppField>
        ) : null}
      </>
    )
  },
})

export const videoClientModelSpecs: ClientModelSpec[] = [

  {
    AdvancedFields: GoogleVeoAdvancedFields,
    BasicFields: GoogleVeoBasicFields,
    defaults: {
      aspectRatio: '16:9',
      durationSeconds: 8,
      personGeneration: 'allow_all',
      resolution: '720p',
    },
    displayName: mediaModelDisplayName('veo-3.1-generate-preview'),
    key: { kind: 'video_generation', provider: 'google', model: 'veo-3.1-generate-preview' },
    mediaCapabilities: { firstFrame: true, lastFrame: true, referenceImages: { max: 3 } },
    paramsSchema: GoogleVeoParamsSchema,
    supportsMedia: true,
    supportsText: true,
  },
  {
    AdvancedFields: GoogleVeoAdvancedFields,
    BasicFields: GoogleVeoBasicFields,
    defaults: {
      aspectRatio: '16:9',
      durationSeconds: 8,
      personGeneration: 'allow_all',
      resolution: '720p',
    },
    displayName: mediaModelDisplayName('veo-3.1-fast-generate-preview'),
    key: { kind: 'video_generation', provider: 'google', model: 'veo-3.1-fast-generate-preview' },
    mediaCapabilities: { firstFrame: true, lastFrame: true, referenceImages: { max: 3 } },
    paramsSchema: GoogleVeoParamsSchema,
    supportsMedia: true,
    supportsText: true,
  },
  {
    AdvancedFields: ({ fields, form }) => (
      <SeedanceAdvancedFields
        fields={fields}
        form={form}
        supportsCameraFixed={false}
        supportsGenerateAudio
        supportsReturnLastFrame
        supportsServiceTier={false}
        supportsWebSearch
      />
    ),
    BasicFields: ({ fields, form }) => (
      <SeedanceBasicFields fields={fields} form={form} minDuration={4} maxDuration={15} supports1080p />
    ),
    defaults: {
      durationSeconds: 5,
      generateAudio: true,
      ratio: '16:9',
      resolution: '720p',
      returnLastFrame: false,
      webSearch: false,
    },
    displayName: mediaModelDisplayName('doubao-seedance-2-0-260128'),
    key: { kind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-2-0-260128' },
    mediaCapabilities: { firstFrame: true, lastFrame: true, referenceAudios: { max: 3 }, referenceImages: { max: 9 }, referenceVideos: { max: 3 } },
    paramKeysOverride: ['durationSeconds', 'generateAudio', 'ratio', 'resolution', 'returnLastFrame', 'webSearch'],
    normalizeParams: (params) => normalizeLegacySeedanceParams(params, 15),
    paramsSchema: VolcengineSeedanceParamsSchema,
    supportsMedia: true,
    supportsText: true,
  },
  {
    AdvancedFields: ({ fields, form }) => (
      <SeedanceAdvancedFields
        fields={fields}
        form={form}
        supportsCameraFixed={false}
        supportsGenerateAudio
        supportsReturnLastFrame
        supportsServiceTier={false}
        supportsWebSearch
      />
    ),
    BasicFields: ({ fields, form }) => (
      <SeedanceBasicFields fields={fields} form={form} minDuration={4} maxDuration={15} supports1080p={false} />
    ),
    defaults: {
      durationSeconds: 5,
      generateAudio: true,
      ratio: '16:9',
      resolution: '720p',
      returnLastFrame: false,
      webSearch: false,
    },
    displayName: mediaModelDisplayName('doubao-seedance-2-0-fast-260128'),
    key: { kind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-2-0-fast-260128' },
    mediaCapabilities: { firstFrame: true, lastFrame: true, referenceAudios: { max: 3 }, referenceImages: { max: 9 }, referenceVideos: { max: 3 } },
    paramKeysOverride: ['durationSeconds', 'generateAudio', 'ratio', 'resolution', 'returnLastFrame', 'webSearch'],
    normalizeParams: (params) => ({ ...normalizeLegacySeedanceParams(params, 15), resolution: params.resolution === '1080p' ? '720p' : params.resolution }),
    paramsSchema: VolcengineSeedanceParamsSchema,
    supportsMedia: true,
    supportsText: true,
  },
  {
    AdvancedFields: ({ fields, form }) => (
      <SeedanceAdvancedFields
        fields={fields}
        form={form}
        supportsCameraFixed
        supportsGenerateAudio
        supportsReturnLastFrame
        supportsServiceTier
        supportsWebSearch={false}
      />
    ),
    BasicFields: ({ fields, form }) => (
      <SeedanceBasicFields fields={fields} form={form} minDuration={4} maxDuration={12} supports1080p />
    ),
    defaults: {
      cameraFixed: false,
      durationSeconds: 5,
      generateAudio: true,
      ratio: '16:9',
      resolution: '720p',
      returnLastFrame: false,
    },
    displayName: mediaModelDisplayName('doubao-seedance-1-5-pro-251215'),
    key: { kind: 'video_generation', provider: 'volcengine', model: 'doubao-seedance-1-5-pro-251215' },
    mediaCapabilities: { firstFrame: true, lastFrame: true, referenceAudios: { max: 0 }, referenceImages: { max: 0 }, referenceVideos: { max: 0 } },
    paramKeysOverride: ['cameraFixed', 'durationSeconds', 'generateAudio', 'ratio', 'resolution', 'returnLastFrame', 'serviceTier'],
    normalizeParams: (params) => normalizeLegacySeedanceParams(params, 12),
    paramsSchema: VolcengineSeedanceParamsSchema,
    supportsMedia: true,
    supportsText: true,
  },
  {
    AdvancedFields: ({ fields, form }) => (
      <SeedanceAdvancedFields fields={fields} form={form} supportsCameraFixed={false} supportsGenerateAudio supportsReturnLastFrame supportsServiceTier={false} supportsWebSearch supportsWatermark />
    ),
    BasicFields: ({ fields, form }) => (
      <SeedanceBasicFields fields={fields} form={form} minDuration={4} maxDuration={15} supports1080p={false} supportsAutoDuration />
    ),
    defaults: {
      durationSeconds: 5,
      generateAudio: true,
      ratio: '16:9',
      resolution: '720p',
      returnLastFrame: false,
      watermark: false,
      webSearch: false,
    },
    displayName: mediaModelDisplayName(VOLCENGINE_SEEDANCE_2_0_MINI_MODEL),
    key: { kind: 'video_generation', provider: 'volcengine', model: VOLCENGINE_SEEDANCE_2_0_MINI_MODEL },
    mediaCapabilities: { firstFrame: true, lastFrame: true, referenceAudios: { max: 3 }, referenceImages: { max: 9 }, referenceVideos: { max: 3 } },
    paramKeysOverride: ['durationSeconds', 'generateAudio', 'ratio', 'resolution', 'returnLastFrame', 'watermark', 'webSearch'],
    normalizeParams: (params) => {
      const normalized = normalizeSeedance20MiniParams(params)
      const parsed = VolcengineSeedance20MiniParamsSchema.safeParse(normalized)
      return parsed.success ? parsed.data : VolcengineSeedance20MiniParamsSchema.parse({})
    },
    paramsSchema: VolcengineSeedance20MiniParamsSchema,
    supportsMedia: true,
    supportsText: true,
  },
  seedance25ClientModelSpec,
  seedance25FlashClientModelSpec,
]
