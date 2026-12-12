/** Seedream 5.5 controls: ordinary generation/editing plus layer decomposition. */
import {
  VOLCENGINE_SEEDREAM_5_5_FRAME,
  VOLCENGINE_SEEDREAM_5_5_LAYER_FRAME,
  VOLCENGINE_SEEDREAM_5_5_MODEL,
  VolcengineSeedream55ParamsSchema,
  type VolcengineSeedream55Params,
} from '@mina/contracts/modules/tasks/image-model-params'
import { mediaModelDisplayName } from '@mina/contracts/modules/tasks/model-display-names'
import { SelectField } from '@mina/ui/components/select-field'
import { Switch } from '@mina/ui/components/switch'
import { applyFramePatch, FramePicker } from '../../../../components/form/FramePicker'
import { useMessages } from '../../../../app/i18n-provider'
import { withNodeTaskFieldGroup } from '../form-context'
import type { ClientModelSpec } from './client-model-registry'

const defaults = VolcengineSeedream55ParamsSchema.parse({})

const Seedream55BasicFields = withNodeTaskFieldGroup<Partial<VolcengineSeedream55Params>, unknown>({
  defaultValues: {},
  render: ({ group }) => {
    const m = useMessages()
    return (
      <>
        <group.AppField name="layerDecomposition">
          {(layerField) => (
            <label className="flex items-center gap-2 text-xs">
              <Switch
                checked={Boolean(layerField.state.value)}
                onCheckedChange={(checked) => {
                  if (checked) {
                    group.setFieldValue('size', 'auto')
                    group.setFieldValue('background', 'auto')
                  } else {
                    if (group.getFieldValue('size') === 'auto') group.setFieldValue('size', defaults.size)
                    group.setFieldValue('textRecognition', false)
                    group.setFieldValue('maxImages', defaults.maxImages)
                  }
                  layerField.handleChange(checked)
                }}
              />
              {m.workflow_canvas_layer_decomposition()}
            </label>
          )}
        </group.AppField>
        <group.Subscribe selector={(state) => state.values.layerDecomposition}>
          {(layers) => (
            <>
              <group.AppField name="size">
                {(sizeField) => (
                  <FramePicker
                    ariaLabel={m.workflow_canvas_image_size()}
                    onChange={(patch) => applyFramePatch(patch, { size: (value) => sizeField.handleChange(value) })}
                    params={{ size: sizeField.state.value }}
                    selector={layers ? VOLCENGINE_SEEDREAM_5_5_LAYER_FRAME : VOLCENGINE_SEEDREAM_5_5_FRAME}
                  />
                )}
              </group.AppField>
              {layers ? (
                <>
                  <span className="text-xs text-muted-foreground">{m.workflow_canvas_seedream55_layer_decomposition_hint()}</span>
                  <group.AppField name="maxImages">
                    {(field) => <field.NumberField label={m.workflow_canvas_max_images()} min={2} max={100} step={1} />}
                  </group.AppField>
                </>
              ) : null}
            </>
          )}
        </group.Subscribe>
      </>
    )
  },
})

const Seedream55AdvancedFields = withNodeTaskFieldGroup<Partial<VolcengineSeedream55Params>, unknown>({
  defaultValues: {},
  render: ({ group }) => {
    const m = useMessages()
    return (
      <>
        <group.Subscribe selector={(state) => state.values.layerDecomposition}>
          {(layers) => (
            <group.AppField name="background">
              {(backgroundField) => {
                const transparent = !layers && backgroundField.state.value === 'transparent'
                return (
                  <>
                    {!layers ? (
                      <label className="flex items-center justify-between gap-2 text-sm">
                        {m.workflow_canvas_background()}
                        <SelectField
                          aria-label={m.workflow_canvas_background()}
                          onBlur={backgroundField.handleBlur}
                          onValueChange={(value) => {
                            if (value === 'transparent') group.setFieldValue('outputFormat', 'png')
                            backgroundField.handleChange(value as VolcengineSeedream55Params['background'])
                          }}
                          value={backgroundField.state.value ?? defaults.background}
                          options={[
                            { label: m.workflow_canvas_option_auto(), value: 'auto' },
                            { label: m.workflow_canvas_transparent_background(), value: 'transparent' },
                            { label: m.workflow_canvas_opaque_background(), value: 'opaque' },
                          ]}
                        />
                      </label>
                    ) : null}
                    {transparent ? <p className="text-xs text-muted-foreground">{m.workflow_canvas_seedream55_transparent_background_hint()}</p> : null}
                    <group.AppField name="outputFormat">
                      {(field) => <field.SelectField label={layers ? m.workflow_canvas_seedream55_base_format() : m.workflow_canvas_output_format()} options={[
                        { label: 'PNG', value: 'png' },
                        ...(transparent ? [] : [{ label: 'JPEG', value: 'jpeg' }]),
                      ]} />}
                    </group.AppField>
                    {layers ? (
                      <group.AppField name="textRecognition">
                        {(field) => <field.SwitchField label={m.workflow_canvas_text_recognition()} />}
                      </group.AppField>
                    ) : null}
                  </>
                )
              }}
            </group.AppField>
          )}
        </group.Subscribe>
        <group.AppField name="watermark">
          {(field) => <field.SwitchField label={m.workflow_canvas_watermark()} />}
        </group.AppField>
      </>
    )
  },
})

export const seedream55ClientModelSpec: ClientModelSpec = {
  key: { kind: 'image_generation', provider: 'volcengine', model: VOLCENGINE_SEEDREAM_5_5_MODEL },
  displayName: mediaModelDisplayName(VOLCENGINE_SEEDREAM_5_5_MODEL),
  defaults,
  paramsSchema: VolcengineSeedream55ParamsSchema,
  mediaCapabilities: { inputImages: { max: 10 } },
  supportsMedia: true,
  supportsText: true,
  inputImageLimit: (params) => params.layerDecomposition === true ? { min: 1, max: 1 } : undefined,
  isPromptOptional: (params) => params.layerDecomposition === true,
  normalizeParams: (params) => {
    const layerDecomposition = params.layerDecomposition === true
    const next = {
      ...params,
      count: 1,
      optimizePromptMode: defaults.optimizePromptMode,
      ...(layerDecomposition
        ? { size: 'auto', background: 'auto' }
        : { maxImages: defaults.maxImages, textRecognition: false, ...(params.size === 'auto' ? { size: defaults.size } : {}) }),
      ...(params.background === 'opaque' ? { background: 'auto' } : {}),
      ...(!layerDecomposition && params.background === 'transparent' ? { outputFormat: 'png' } : {}),
    }
    const parsed = VolcengineSeedream55ParamsSchema.safeParse(next)
    return parsed.success ? parsed.data : { ...defaults }
  },
  BasicFields: Seedream55BasicFields,
  AdvancedFields: Seedream55AdvancedFields,
}
