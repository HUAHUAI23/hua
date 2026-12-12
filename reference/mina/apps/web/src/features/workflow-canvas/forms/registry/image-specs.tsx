import type { FrameSelector } from '@mina/contracts/modules/tasks/frame-options'
import { mediaModelDisplayName } from '@mina/contracts/modules/tasks/model-display-names'
import {
  GOOGLE_IMAGE_FRAME,
  GOOGLE_IMAGE_PRO_FRAME,
  GoogleGeminiImageParamsSchema,
  type GoogleGeminiImageParams,
} from '@mina/contracts/modules/tasks/image-model-params'

import { applyFramePatch, FramePicker } from '../../../../components/form/FramePicker'
import { useMessages } from '../../../../app/i18n-provider'
import type { ClientModelSpec } from './client-model-registry'
import { CountDropdownField } from '../field-groups/CountDropdownField'
import { openAiImageClientModelSpecs } from './openai-image-spec'
import { openAiGptImage26ClientModelSpecs } from './gpt-image-26-spec'
import { seedreamProClientModelSpec } from './seedream-pro-spec'
import { seedream55ClientModelSpec } from './seedream-55-spec'
import { withNodeTaskFieldGroup } from '../form-context'

const GeminiBasicFields = withNodeTaskFieldGroup<Partial<GoogleGeminiImageParams>, unknown, {
  frame?: FrameSelector
}>({
  defaultValues: {},
  render: ({ group, frame = GOOGLE_IMAGE_FRAME }) => {
    const m = useMessages()
    return (
      <>
        <group.AppField name="aspectRatio">
          {(ratioField) => (
            <group.AppField name="imageSize">
              {(sizeField) => (
                <FramePicker
                  ariaLabel={m.workflow_canvas_image_size()}
                  onChange={(patch) => applyFramePatch(patch, {
                    aspectRatio: (value) => ratioField.handleChange(value as never),
                    imageSize: (value) => sizeField.handleChange(value as never),
                  })}
                  params={{ aspectRatio: ratioField.state.value, imageSize: sizeField.state.value }}
                  selector={frame}
                />
              )}
            </group.AppField>
          )}
        </group.AppField>
        <group.AppField name="count">
          {(field) => (
            <CountDropdownField
              ariaLabel={m.workflow_canvas_count()}
              onChange={(nextValue) => field.handleChange(nextValue as never)}
              value={field.state.value}
            />
          )}
        </group.AppField>
      </>
    )
  },
})

const GeminiAdvancedFields = withNodeTaskFieldGroup<Partial<GoogleGeminiImageParams>, unknown>({
  defaultValues: {},
  render: ({ group }) => {
    const m = useMessages()
    return (
      <>
        <group.AppField name="imageSearch">
          {(field) => <field.SwitchField label={m.workflow_canvas_image_search_grounding()} />}
        </group.AppField>
        <group.AppField name="webSearch">
          {(field) => <field.SwitchField label={m.workflow_canvas_web_search_grounding()} />}
        </group.AppField>
        <group.AppField name="includeThoughts">
          {(field) => <field.SwitchField label={m.workflow_canvas_include_thoughts()} />}
        </group.AppField>
        <group.AppField name="thinkingLevel">
          {(field) => (
            <field.SelectField
              label={m.workflow_canvas_thinking_level()}
              options={[
                { label: m.workflow_canvas_option_default(), value: '' },
                { label: m.workflow_canvas_option_minimal(), value: 'minimal' },
                { label: m.workflow_canvas_option_high(), value: 'high' },
              ]}
            />
          )}
        </group.AppField>
      </>
    )
  },
})

const GeminiProAdvancedFields = withNodeTaskFieldGroup<Partial<GoogleGeminiImageParams>, unknown>({
  defaultValues: {},
  render: ({ group }) => {
    const m = useMessages()
    return (
      <>
        <group.AppField name="webSearch">
          {(field) => <field.SwitchField label={m.workflow_canvas_web_search_grounding()} />}
        </group.AppField>
      </>
    )
  },
})

export const imageClientModelSpecs: ClientModelSpec[] = [
  {
    AdvancedFields: GeminiAdvancedFields,
    BasicFields: GeminiBasicFields,
    defaults: {
      aspectRatio: '1:1',
      count: 1,
      imageSearch: false,
      imageSize: '1K',
      includeThoughts: false,
      webSearch: false,
    },
    displayName: mediaModelDisplayName('gemini-3.1-flash-image-preview'),
    key: { kind: 'image_generation', provider: 'google', model: 'gemini-3.1-flash-image-preview' },
    mediaCapabilities: { inputImages: { max: 14 } },
    paramsSchema: GoogleGeminiImageParamsSchema,
    supportsMedia: true,
    supportsText: true,
  },
  {
    AdvancedFields: GeminiProAdvancedFields,
    BasicFields: ({ fields, form }) => (
      <GeminiBasicFields fields={fields} form={form} frame={GOOGLE_IMAGE_PRO_FRAME} />
    ),
    defaults: {
      aspectRatio: '1:1',
      count: 1,
      imageSearch: false,
      imageSize: '1K',
      includeThoughts: false,
      webSearch: false,
    },
    displayName: mediaModelDisplayName('gemini-3-pro-image-preview'),
    key: { kind: 'image_generation', provider: 'google', model: 'gemini-3-pro-image-preview' },
    mediaCapabilities: { inputImages: { max: 14 } },
    paramKeysOverride: ['aspectRatio', 'count', 'imageSize', 'webSearch'],
    paramsSchema: GoogleGeminiImageParamsSchema,
    supportsMedia: true,
    supportsText: true,
  },
  seedreamProClientModelSpec,
  seedream55ClientModelSpec,
  ...openAiImageClientModelSpecs,
  ...openAiGptImage26ClientModelSpecs,
]
