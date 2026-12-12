/** Web form for the official GPT Image 2.6 models. */
import {
  GptImage26ParamsSchema,
  OPENAI_GPT_IMAGE_2_6_COMPLEXITIES,
  OPENAI_GPT_IMAGE_2_6_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_6_MAX_COUNT,
  OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL,
  OPENAI_IMAGE_OUTPUT_FORMATS,
  OPENAI_IMAGE_QUALITIES,
  OPENAI_IMAGE_FRAME,
  type GptImage26Params,
} from '@mina/contracts/modules/tasks/image-model-params'
import { mediaModelDisplayName } from '@mina/contracts/modules/tasks/model-display-names'
import { Sparkles } from 'lucide-react'

import { applyFramePatch, FramePicker } from '../../../../components/form/FramePicker'
import { useMessages } from '../../../../app/i18n-provider'
import { CountDropdownField } from '../field-groups/CountDropdownField'
import { ToolbarChoiceField } from '../field-groups/ToolbarChoiceField'
import { withNodeTaskFieldGroup } from '../form-context'
import type { TaskParams } from '../model-form-utils'
import type { ClientModelSpec } from './client-model-registry'

type Quality = GptImage26Params['quality']
const defaults = GptImage26ParamsSchema.parse({})
const qualityLabel = (quality: Quality, m: ReturnType<typeof useMessages>): string => quality === 'auto' ? m.workflow_canvas_option_auto() : quality

const BasicFields = withNodeTaskFieldGroup<Partial<GptImage26Params>, unknown>({
  defaultValues: {},
  render: ({ group }) => {
    const m = useMessages()
    return (
      <>
        <group.AppField name="size">
          {(field) => <FramePicker ariaLabel={m.workflow_canvas_image_size()} onChange={(patch) => applyFramePatch(patch, { size: (value) => field.handleChange(value) })} params={{ size: field.state.value }} selector={OPENAI_IMAGE_FRAME} />}
        </group.AppField>
        <group.AppField name="quality">
          {(field) => <ToolbarChoiceField ariaLabel={m.workflow_canvas_quality()} icon={Sparkles} onChange={(value) => field.handleChange(value as Quality)} options={OPENAI_IMAGE_QUALITIES.map((quality) => ({ label: qualityLabel(quality, m), value: quality }))} value={field.state.value} />}
        </group.AppField>
        <group.AppField name="complexity">
          {(field) => <field.SelectField label="Complexity" options={OPENAI_GPT_IMAGE_2_6_COMPLEXITIES.map((value) => ({ label: value, value }))} />}
        </group.AppField>
        <group.AppField name="count">
          {(field) => <CountDropdownField ariaLabel={m.workflow_canvas_count()} max={OPENAI_GPT_IMAGE_2_6_MAX_COUNT} onChange={(value) => field.handleChange(value)} value={field.state.value} />}
        </group.AppField>
      </>
    )
  },
})

const AdvancedFields = withNodeTaskFieldGroup<Partial<GptImage26Params>, unknown>({
  defaultValues: {},
  render: ({ group }) => {
    const m = useMessages()
    return (
      <>
        <group.AppField name="background">
          {(field) => <field.SelectField label="Background" options={[{ label: 'auto', value: 'auto' }, { label: 'opaque', value: 'opaque' }, { label: 'transparent', value: 'transparent' }]} />}
        </group.AppField>
        <group.AppField name="outputFormat">
          {(field) => <field.SelectField label={m.workflow_canvas_output_format()} options={OPENAI_IMAGE_OUTPUT_FORMATS.map((value) => ({ label: value.toUpperCase(), value }))} />}
        </group.AppField>
        <group.AppField name="moderation">
          {(field) => <field.SelectField label={m.workflow_canvas_moderation()} options={[{ label: 'auto', value: 'auto' }, { label: 'low', value: 'low' }]} />}
        </group.AppField>
      </>
    )
  },
})

const normalize = (params: TaskParams): TaskParams => {
  const next: TaskParams = { ...params }
  const count = typeof next.count === 'number' && Number.isFinite(next.count) ? next.count : defaults.count
  next.count = Math.min(Math.max(Math.round(count), 1), OPENAI_GPT_IMAGE_2_6_MAX_COUNT)
  if (!OPENAI_IMAGE_QUALITIES.includes(next.quality as Quality)) next.quality = defaults.quality
  if (!OPENAI_GPT_IMAGE_2_6_COMPLEXITIES.includes(next.complexity as GptImage26Params['complexity'])) next.complexity = defaults.complexity
  if (next.background === 'transparent' && !['png', 'webp'].includes(String(next.outputFormat))) next.outputFormat = 'png'
  if (next.outputFormat === 'png') delete next.outputCompression
  const parsed = GptImage26ParamsSchema.safeParse(next)
  if (parsed.success) return parsed.data
  const fallback = GptImage26ParamsSchema.safeParse({ ...next, size: defaults.size, outputFormat: defaults.outputFormat, outputCompression: undefined })
  return fallback.success ? fallback.data : { ...defaults }
}

const spec = (model: string): ClientModelSpec => ({
  key: { kind: 'image_generation', provider: 'openai', model },
  displayName: mediaModelDisplayName(model),
  defaults,
  paramsSchema: GptImage26ParamsSchema,
  mediaCapabilities: { inputImages: { max: 16 } },
  supportsMedia: true,
  supportsText: true,
  normalizeParams: normalize,
  BasicFields: ({ fields, form }) => <BasicFields fields={fields} form={form} />,
  AdvancedFields: ({ fields, form }) => <AdvancedFields fields={fields} form={form} />,
})

export const openAiGptImage26ClientModelSpecs: ClientModelSpec[] = [
  spec(OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL),
  spec(OPENAI_GPT_IMAGE_2_6_FLARE_MODEL),
]
