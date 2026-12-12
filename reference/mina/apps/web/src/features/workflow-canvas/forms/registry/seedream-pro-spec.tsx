/** Pro 使用独立字段组，避免暴露 Lite 的组图、联网搜索与大尺寸选项。 */
import {
  VOLCENGINE_SEEDREAM_5_PRO_FRAME,
  VOLCENGINE_SEEDREAM_5_PRO_LAYER_FRAME,
  VOLCENGINE_SEEDREAM_5_PRO_MODEL,
  VolcengineSeedreamProParamsSchema,
  type VolcengineSeedreamProParams,
} from '@mina/contracts/modules/tasks/image-model-params'
import { mediaModelDisplayName } from '@mina/contracts/modules/tasks/model-display-names'
import { Switch } from '@mina/ui/components/switch'
import { applyFramePatch, FramePicker } from '../../../../components/form/FramePicker'
import { useMessages } from '../../../../app/i18n-provider'
import { withNodeTaskFieldGroup } from '../form-context'
import type { ClientModelSpec } from './client-model-registry'

const defaults = VolcengineSeedreamProParamsSchema.parse({})

const SeedreamProBasicFields = withNodeTaskFieldGroup<Partial<VolcengineSeedreamProParams>, unknown>({
  defaultValues: {},
  render: ({ group }) => {
    const m = useMessages()
    return (
      <group.AppField name="layerDecomposition">
        {(layerField) => (
          <group.AppField name="size">
            {(sizeField) => (
              <>
                <label className="flex items-center gap-2 text-xs">
                  <Switch
                    checked={Boolean(layerField.state.value)}
                    onCheckedChange={(checked) => {
                      layerField.handleChange(checked)
                      sizeField.handleChange(checked ? 'auto' : '2K')
                    }}
                  />
                  {m.workflow_canvas_layer_decomposition()}
                </label>
                <FramePicker
                  ariaLabel={m.workflow_canvas_image_size()}
                  onChange={(patch) => applyFramePatch(patch, {
                    size: (value) => sizeField.handleChange(value as never),
                  })}
                  params={{ size: sizeField.state.value }}
                  selector={layerField.state.value ? VOLCENGINE_SEEDREAM_5_PRO_LAYER_FRAME : VOLCENGINE_SEEDREAM_5_PRO_FRAME}
                />
                {layerField.state.value ? <span className="text-xs text-muted-foreground">{m.workflow_canvas_layer_decomposition_hint()}</span> : null}
              </>
            )}
          </group.AppField>
        )}
      </group.AppField>
    )
  },
})

const SeedreamProAdvancedFields = withNodeTaskFieldGroup<Partial<VolcengineSeedreamProParams>, unknown>({
  defaultValues: {},
  render: ({ group }) => {
    const m = useMessages()
    return (
      <>
        <group.AppField name="optimizePromptMode">
          {(field) => <field.SelectField label={m.workflow_canvas_optimize_prompt()} options={[
            { label: m.workflow_canvas_prompt_mode_standard(), value: 'standard' },
            { label: m.workflow_canvas_prompt_mode_fast(), value: 'fast' },
          ]} />}
        </group.AppField>
        <group.AppField name="background">
          {(backgroundField) => (
            <group.AppField name="outputFormat">
              {(formatField) => (
                <>
                  <label className="flex items-center justify-between gap-2 text-sm">
                    {m.workflow_canvas_transparent_background()}
                    <Switch checked={backgroundField.state.value === 'transparent'} onCheckedChange={(checked) => {
                      backgroundField.handleChange(checked ? 'transparent' : 'opaque')
                      if (checked) formatField.handleChange('png')
                    }} />
                  </label>
                  {backgroundField.state.value === 'transparent' ? <p className="text-xs text-muted-foreground">{m.workflow_canvas_transparent_background_hint()}</p> : null}
                  <formatField.SelectField label={m.workflow_canvas_output_format()} options={[
                    { label: m.workflow_canvas_option_default(), value: '' },
                    { label: 'PNG', value: 'png' },
                    ...(backgroundField.state.value === 'transparent' ? [] : [{ label: 'JPEG', value: 'jpeg' }]),
                  ]} />
                </>
              )}
            </group.AppField>
          )}
        </group.AppField>
        <group.AppField name="watermark">
          {(field) => <field.SwitchField label={m.workflow_canvas_watermark()} />}
        </group.AppField>
      </>
    )
  },
})

export const seedreamProClientModelSpec: ClientModelSpec = {
  key: { kind: 'image_generation', provider: 'volcengine', model: VOLCENGINE_SEEDREAM_5_PRO_MODEL },
  displayName: mediaModelDisplayName(VOLCENGINE_SEEDREAM_5_PRO_MODEL),
  defaults,
  paramsSchema: VolcengineSeedreamProParamsSchema,
  mediaCapabilities: { inputImages: { max: 10 } },
  supportsMedia: true,
  supportsText: true,
  isPromptOptional: (params) => params.layerDecomposition === true,
  normalizeParams: (params) => {
    const parsed = VolcengineSeedreamProParamsSchema.safeParse({
      ...params,
      count: 1,
      ...(params.background === 'auto' ? { background: 'opaque' } : {}),
    })
    return parsed.success ? parsed.data : { ...defaults }
  },
  BasicFields: SeedreamProBasicFields,
  AdvancedFields: SeedreamProAdvancedFields,
}
