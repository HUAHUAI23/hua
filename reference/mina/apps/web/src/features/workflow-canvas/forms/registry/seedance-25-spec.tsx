import { SelectField } from '@mina/ui/components/select-field'
import { mediaModelDisplayName } from '@mina/contracts/modules/tasks/model-display-names'
import { filterFrameSelector } from '@mina/contracts/modules/tasks/frame-options'
import {
  VOLCENGINE_SEEDANCE_2_5_MODEL,
  VOLCENGINE_SEEDANCE_2_5_DURATIONS,
  VOLCENGINE_VIDEO_FRAME,
  VolcengineSeedance25ParamsSchema,
  type VolcengineSeedance25Params,
} from '@mina/contracts/modules/tasks/video-model-params'
import { applyFramePatch, FramePicker } from '../../../../components/form/FramePicker'
import { useMessages } from '../../../../app/i18n-provider'
import { withNodeTaskFieldGroup } from '../form-context'
import type { ClientModelSpec } from './client-model-registry'

const defaults = VolcengineSeedance25ParamsSchema.parse({})
const adaptiveOnlyFrame = filterFrameSelector(VOLCENGINE_VIDEO_FRAME, { ratios: ['adaptive'] })

const Seedance25BasicFields = withNodeTaskFieldGroup<Partial<VolcengineSeedance25Params>, unknown>({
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
                              const mode = nextValue as VolcengineSeedance25Params['omniReferenceTaskType']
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
                              ratio: (value) => ratioField.handleChange(value as VolcengineSeedance25Params['ratio']),
                              resolution: (value) => resolutionField.handleChange(value as VolcengineSeedance25Params['resolution']),
                            })}
                            params={{ ratio: ratioField.state.value, resolution: resolutionField.state.value }}
                            selector={fixedRatio ? adaptiveOnlyFrame : VOLCENGINE_VIDEO_FRAME}
                          />
                          <durationField.SelectField ariaLabel={m.workflow_canvas_duration()} valueKind="number" options={(fixedDuration ? [-1] : VOLCENGINE_SEEDANCE_2_5_DURATIONS).map((value) => ({ label: value === -1 ? m.workflow_canvas_option_auto() : `${value}s`, value: String(value) }))} />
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

const Seedance25AdvancedFields = withNodeTaskFieldGroup<Partial<VolcengineSeedance25Params>, unknown>({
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

export const seedance25ClientModelSpec: ClientModelSpec = {
  key: { kind: 'video_generation', provider: 'volcengine', model: VOLCENGINE_SEEDANCE_2_5_MODEL },
  displayName: mediaModelDisplayName(VOLCENGINE_SEEDANCE_2_5_MODEL),
  defaults,
  paramsSchema: VolcengineSeedance25ParamsSchema,
  mediaCapabilities: { firstFrame: true, lastFrame: true, referenceImages: { max: 30 }, referenceVideos: { max: 10 }, referenceAudios: { max: 10 } },
  supportsMedia: true,
  supportsText: true,
  normalizeParams: (params) => {
    const parsed = VolcengineSeedance25ParamsSchema.safeParse(params)
    return parsed.success ? parsed.data : { ...defaults }
  },
  BasicFields: Seedance25BasicFields,
  AdvancedFields: Seedance25AdvancedFields,
}
