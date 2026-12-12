/** GPT Image 共用一套字段组；质量档位与透明背景按型号能力开关，参考图存在时由服务端改走编辑接口。 */
import {
  OPENAI_GPT_IMAGE_2_5_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL,
  OPENAI_IMAGE_FRAME,
  OPENAI_IMAGE_MAX_COUNT,
  OPENAI_IMAGE_MAX_INPUT_IMAGES,
  OPENAI_IMAGE_QUALITIES,
  OpenAiImageParamsSchema,
  type OpenAiImageParams,
} from '@mina/contracts/modules/tasks/image-model-params'
import { mediaModelDisplayName } from '@mina/contracts/modules/tasks/model-display-names'
import { Switch } from '@mina/ui/components/switch'
import { Sparkles } from 'lucide-react'

import { applyFramePatch, FramePicker } from '../../../../components/form/FramePicker'
import { useMessages } from '../../../../app/i18n-provider'
import type { WebMessages } from '../../../../lib/i18n-messages'
import { CountDropdownField } from '../field-groups/CountDropdownField'
import { ToolbarChoiceField } from '../field-groups/ToolbarChoiceField'
import { withNodeTaskFieldGroup } from '../form-context'
import type { TaskParams } from '../model-form-utils'
import type { ClientModelSpec } from './client-model-registry'

type Quality = OpenAiImageParams['quality']

interface GptImageFieldOptions {
  qualities: readonly Quality[]
  transparentBackground: boolean
}

const defaults = OpenAiImageParamsSchema.parse({})

const qualityLabel = (quality: Quality, m: WebMessages): string => ({
  auto: m.workflow_canvas_option_auto(),
  low: m.workflow_canvas_quality_low(),
  medium: m.workflow_canvas_quality_medium(),
  high: m.workflow_canvas_quality_high(),
  xhigh: m.workflow_canvas_quality_xhigh(),
  max: m.workflow_canvas_quality_max(),
})[quality]

const GptImageBasicFields = withNodeTaskFieldGroup<Partial<OpenAiImageParams>, unknown, GptImageFieldOptions>({
  defaultValues: {},
  render: ({ group, qualities }) => {
    const m = useMessages()
    return (
      <>
        <group.AppField name="size">
          {(sizeField) => (
            <FramePicker
              ariaLabel={m.workflow_canvas_image_size()}
              onChange={(patch) => applyFramePatch(patch, {
                size: (value) => sizeField.handleChange(value),
              })}
              params={{ size: sizeField.state.value }}
              selector={OPENAI_IMAGE_FRAME}
            />
          )}
        </group.AppField>
        <group.AppField name="quality">
          {(field) => (
            <ToolbarChoiceField
              ariaLabel={m.workflow_canvas_quality()}
              icon={Sparkles}
              onChange={(value) => field.handleChange(value as Quality)}
              options={qualities.map((quality) => ({ label: qualityLabel(quality, m), value: quality }))}
              value={field.state.value}
            />
          )}
        </group.AppField>
        <group.AppField name="count">
          {(field) => (
            <CountDropdownField
              ariaLabel={m.workflow_canvas_count()}
              max={OPENAI_IMAGE_MAX_COUNT}
              onChange={(nextValue) => field.handleChange(nextValue)}
              value={field.state.value}
            />
          )}
        </group.AppField>
      </>
    )
  },
})

const GptImageAdvancedFields = withNodeTaskFieldGroup<Partial<OpenAiImageParams>, unknown, GptImageFieldOptions>({
  defaultValues: {},
  render: ({ group, transparentBackground }) => {
    const m = useMessages()
    return (
      <>
        <p className="col-span-full m-0 text-xs leading-5 text-muted-foreground">
          {m.workflow_canvas_openai_edit_hint({ count: OPENAI_IMAGE_MAX_INPUT_IMAGES })}
        </p>
        {/*
          Every field-bound control is the innermost AppField of its own field: a field component
          reads the nearest field context, so nesting the format select inside the compression field
          would bind it to compression instead.
        */}
        <group.AppField name="background">
          {(backgroundField) => (
            <group.AppField name="outputFormat">
              {(formatField) => {
                const transparent = backgroundField.state.value === 'transparent'
                const compressible = formatField.state.value === 'jpeg' || formatField.state.value === 'webp'
                return (
                  <>
                    {transparentBackground ? (
                      <div className="grid content-start gap-1">
                        <label className="flex h-10 items-center justify-between gap-2 text-sm">
                          {m.workflow_canvas_transparent_background()}
                          <Switch
                            checked={transparent}
                            className="data-checked:bg-foreground-secondary data-unchecked:bg-surface-container-high"
                            onCheckedChange={(checked) => {
                              backgroundField.handleChange(checked ? 'transparent' : 'auto')
                              // JPEG has no alpha channel, so a transparent request moves to PNG.
                              if (checked && formatField.state.value === 'jpeg') formatField.handleChange('png')
                            }}
                            size="sm"
                          />
                        </label>
                        {transparent ? <p className="m-0 text-xs text-muted-foreground">{m.workflow_canvas_openai_transparent_hint()}</p> : null}
                      </div>
                    ) : null}
                    <formatField.SelectField
                      label={m.workflow_canvas_output_format()}
                      options={[
                        { label: 'PNG', value: 'png' },
                        ...(transparent ? [] : [{ label: 'JPEG', value: 'jpeg' }]),
                        { label: 'WebP', value: 'webp' },
                      ]}
                    />
                    {compressible ? (
                      <group.AppField name="outputCompression">
                        {(compressionField) => (
                          <compressionField.NumberField label={m.workflow_canvas_output_compression()} max={100} min={0} step={5} />
                        )}
                      </group.AppField>
                    ) : null}
                  </>
                )
              }}
            </group.AppField>
          )}
        </group.AppField>
        <group.AppField name="moderation">
          {(field) => (
            <field.SelectField
              label={m.workflow_canvas_moderation()}
              options={[
                { label: m.workflow_canvas_moderation_auto(), value: 'auto' },
                { label: m.workflow_canvas_moderation_low(), value: 'low' },
              ]}
            />
          )}
        </group.AppField>
      </>
    )
  },
})

/**
 * Values carried over from another model are kept only where they still mean something here: a
 * Seedream size label or a 15-image count would otherwise fail validation on the first run.
 */
const normalizeGptImageParams = (params: TaskParams, options: GptImageFieldOptions): TaskParams => {
  const next: TaskParams = { ...params }
  const count = typeof next.count === 'number' && Number.isFinite(next.count) ? next.count : defaults.count
  next.count = Math.min(Math.max(Math.round(count), 1), OPENAI_IMAGE_MAX_COUNT)
  if (!options.qualities.includes(next.quality as Quality)) next.quality = defaults.quality
  if (next.background === 'transparent' && !options.transparentBackground) next.background = defaults.background
  if (next.background === 'transparent' && next.outputFormat === 'jpeg') next.outputFormat = 'png'
  if (next.outputFormat === 'png' || next.outputFormat === undefined) delete next.outputCompression
  const parsed = OpenAiImageParamsSchema.safeParse(next)
  if (parsed.success) return parsed.data
  // Fall back field by field so one stale value does not discard the user's other choices.
  const fallback = OpenAiImageParamsSchema.safeParse({ ...next, size: defaults.size, outputCompression: undefined })
  return fallback.success ? fallback.data : { ...defaults }
}

const gptImageClientModelSpec = (model: string, options: GptImageFieldOptions): ClientModelSpec => ({
  key: { kind: 'image_generation', provider: 'openai', model },
  displayName: mediaModelDisplayName(model),
  defaults,
  paramsSchema: OpenAiImageParamsSchema,
  mediaCapabilities: { inputImages: { max: OPENAI_IMAGE_MAX_INPUT_IMAGES } },
  supportsMedia: true,
  supportsText: true,
  normalizeParams: (params) => normalizeGptImageParams(params, options),
  BasicFields: ({ fields, form }) => <GptImageBasicFields fields={fields} form={form} {...options} />,
  AdvancedFields: ({ fields, form }) => <GptImageAdvancedFields fields={fields} form={form} {...options} />,
})

const gpt25Options: GptImageFieldOptions = { qualities: OPENAI_IMAGE_QUALITIES, transparentBackground: true }

export const openAiImageClientModelSpecs: ClientModelSpec[] = [
  gptImageClientModelSpec(OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL, gpt25Options),
  gptImageClientModelSpec(OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, gpt25Options),
]
