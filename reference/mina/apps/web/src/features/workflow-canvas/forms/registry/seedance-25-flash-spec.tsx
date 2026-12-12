import { SelectField } from '@mina/ui/components/select-field'
import { mediaModelDisplayName } from '@mina/contracts/modules/tasks/model-display-names'
import { filterFrameSelector } from '@mina/contracts/modules/tasks/frame-options'
import {
  VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL,
  VOLCENGINE_SEEDANCE_2_5_FLASH_DURATIONS,
  VOLCENGINE_SEEDANCE_2_5_OUTPUT_FORMATS,
  VOLCENGINE_SEEDANCE_2_5_TASK_TYPES,
  VOLCENGINE_VIDEO_FRAME,
  VOLCENGINE_VIDEO_RATIOS,
  VolcengineSeedance25FlashParamsSchema,
  type VolcengineSeedance25FlashParams,
} from '@mina/contracts/modules/tasks/video-model-params'
import { applyFramePatch, FramePicker } from '../../../../components/form/FramePicker'
import { useMessages } from '../../../../app/i18n-provider'
import { withNodeTaskFieldGroup } from '../form-context'
import type { ClientModelSpec } from './client-model-registry'

const defaults = VolcengineSeedance25FlashParamsSchema.parse({})
const adaptiveOnlyFrame = filterFrameSelector(VOLCENGINE_VIDEO_FRAME, { ratios: ['adaptive'], resolutions: ['480p', '720p'] })
const normalizeFlashParams = (params: Record<string, unknown>): VolcengineSeedance25FlashParams => {
  const taskType = (VOLCENGINE_SEEDANCE_2_5_TASK_TYPES as readonly string[]).includes(String(params.omniReferenceTaskType))
    ? params.omniReferenceTaskType as VolcengineSeedance25FlashParams['omniReferenceTaskType']
    : 'auto'
  const duration = params.durationSeconds
  const ratio = params.ratio
  return {
    durationSeconds: taskType === 'edit' ? -1 : duration === -1 || (typeof duration === 'number' && Number.isInteger(duration) && duration >= 4 && duration <= 30) ? duration : -1,
    generateAudio: typeof params.generateAudio === 'boolean' ? params.generateAudio : true,
    omniReferenceTaskType: taskType,
    outputFormat: (VOLCENGINE_SEEDANCE_2_5_OUTPUT_FORMATS as readonly string[]).includes(String(params.outputFormat))
      ? params.outputFormat as VolcengineSeedance25FlashParams['outputFormat']
      : 'mp4',
    ratio: taskType === 'edit' || taskType === 'extend' ? 'adaptive'
      : typeof ratio === 'string' && (VOLCENGINE_VIDEO_RATIOS as readonly string[]).includes(ratio) ? ratio as VolcengineSeedance25FlashParams['ratio'] : 'adaptive',
    resolution: params.resolution === '480p' || params.resolution === '720p' ? params.resolution : '720p',
    returnLastFrame: typeof params.returnLastFrame === 'boolean' ? params.returnLastFrame : false,
    watermark: typeof params.watermark === 'boolean' ? params.watermark : false,
    webSearch: typeof params.webSearch === 'boolean' ? params.webSearch : false,
  }
}

const Seedance25FlashBasicFields = withNodeTaskFieldGroup<Partial<VolcengineSeedance25FlashParams>, unknown>({
  defaultValues: {},
  render: ({ group }) => {
    const m = useMessages()
    return (
      <group.AppField name="omniReferenceTaskType">
        {(modeField) => (
          <group.AppField name="ratio">
            {(ratioField) => (
              <group.AppField name="resolution">
                {(resolutionField) => (
                  <group.AppField name="durationSeconds">
                    {(durationField) => {
                      const fixedRatio = modeField.state.value === 'edit' || modeField.state.value === 'extend'
                      const fixedDuration = modeField.state.value === 'edit'
                      return (
                        <>
                          <SelectField
                            aria-label={m.workflow_canvas_video_task_type()}
                            className="rounded-md border border-input bg-transparent px-2 py-1.5 text-sm"
                            value={String(modeField.state.value ?? 'auto')}
                            onBlur={modeField.handleBlur}
                            onValueChange={(nextValue) => {
                              const mode = nextValue as VolcengineSeedance25FlashParams['omniReferenceTaskType']
                              modeField.handleChange(mode)
                              if (mode === 'edit' || mode === 'extend')
                                ratioField.handleChange('adaptive')
                              if (mode === 'edit')
                                durationField.handleChange(-1)
                            }}
                            options={[{ value: "auto", label: m.workflow_canvas_option_auto() }, { value: "reference", label: m.workflow_canvas_video_reference() }, { value: "edit", label: m.workflow_canvas_video_edit() }, { value: "extend", label: m.workflow_canvas_video_extend() }]}
                          />
                          <FramePicker
                            ariaLabel={m.workflow_canvas_resolution()}
                            onChange={(patch) => applyFramePatch(patch, {
                              ratio: (value) => ratioField.handleChange(value as VolcengineSeedance25FlashParams['ratio']),
                              resolution: (value) => resolutionField.handleChange(value as VolcengineSeedance25FlashParams['resolution']),
                            })}
                            params={{ ratio: ratioField.state.value, resolution: resolutionField.state.value }}
                            selector={fixedRatio ? adaptiveOnlyFrame : filterFrameSelector(VOLCENGINE_VIDEO_FRAME, { resolutions: ['480p', '720p'] })}
                          />
                          <durationField.SelectField ariaLabel={m.workflow_canvas_duration()} valueKind="number" options={(fixedDuration ? [-1] : VOLCENGINE_SEEDANCE_2_5_FLASH_DURATIONS).map((value) => ({ label: value === -1 ? m.workflow_canvas_option_auto() : `${value}s`, value: String(value) }))} />
                        </>
                      )
                    }}
                  </group.AppField>
                )}
              </group.AppField>
            )}
          </group.AppField>
        )}
      </group.AppField>
    )
  },
})

const Seedance25FlashAdvancedFields = withNodeTaskFieldGroup<Partial<VolcengineSeedance25FlashParams>, unknown>({
  defaultValues: {},
  render: ({ group }) => {
    const m = useMessages()
    return (
      <>
        <p className="text-xs text-muted-foreground">{m.workflow_canvas_seedance25_constraints()}</p>
        <group.AppField name="outputFormat">
          {(field) => <>
            <field.SelectField label={m.workflow_canvas_output_format()} options={[{ label: 'MP4', value: 'mp4' }, { label: 'MOV', value: 'mov' }]} />
            {field.state.value === 'mov' ? <p className="text-xs text-muted-foreground">{m.workflow_canvas_video_mov_hint()}</p> : null}
          </>}
        </group.AppField>
        <group.AppField name="generateAudio">{(field) => <field.SwitchField label={m.workflow_canvas_generate_audio()} />}</group.AppField>
        <group.AppField name="returnLastFrame">{(field) => <field.SwitchField label={m.workflow_canvas_return_last_frame()} />}</group.AppField>
        <group.AppField name="watermark">{(field) => <field.SwitchField label={m.workflow_canvas_watermark()} />}</group.AppField>
        <group.AppField name="webSearch">{(field) => <field.SwitchField label={m.workflow_canvas_web_search()} />}</group.AppField>
      </>
    )
  },
})

export const seedance25FlashClientModelSpec: ClientModelSpec = {
  key: { kind: 'video_generation', provider: 'volcengine', model: VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL },
  displayName: mediaModelDisplayName(VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL),
  defaults,
  paramsSchema: VolcengineSeedance25FlashParamsSchema,
  mediaCapabilities: { firstFrame: true, lastFrame: true, referenceImages: { max: 10 }, referenceVideos: { max: 5 }, referenceAudios: { max: 5 } },
  supportsMedia: true,
  supportsText: true,
  normalizeParams: (params) => {
    const parsed = VolcengineSeedance25FlashParamsSchema.safeParse(normalizeFlashParams(params))
    return parsed.success ? parsed.data : { ...defaults }
  },
  BasicFields: Seedance25FlashBasicFields,
  AdvancedFields: Seedance25FlashAdvancedFields,
}
