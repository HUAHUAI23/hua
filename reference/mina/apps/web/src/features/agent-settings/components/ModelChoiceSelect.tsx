import { useMemo } from 'react'
import type { ImageGenerationDefaults } from '@mina/contracts/modules/agent/generation-profile'
import { ModelChoicePicker, type ModelChoice } from '../../../components/settings/model-choice-picker'
import { mediaModelPickerChoices } from '../domain/media-model-choices'

import { useMessages } from '../../../app/i18n-provider'
import { filterAvailableModelDescriptors } from '../../workflow-canvas/forms/model-availability'
import { useTaskModelCatalog } from '../../workflow-canvas/forms/api/use-available-model-keys'
import {
  defaultsModelName,
  defaultsModelValue,
  INHERIT_MODEL_VALUE,
  type InheritSource,
} from '../domain/generation-layer'
import { descriptorByValue, type ModelDescriptor } from '../domain/generation-profile-defaults'

type DefaultsIdentity = Pick<ImageGenerationDefaults, 'model' | 'providerName'>

/** The image and video models this account can run, from the shared catalog query. */
export const useMediaModels = () => {
  const catalog = useTaskModelCatalog()
  return useMemo(() => {
    const all = catalog.data?.items ?? []
    return {
      all,
      image: filterAvailableModelDescriptors(all.filter((model) => model.kind === 'image_generation')),
      loading: catalog.isPending,
      video: filterAvailableModelDescriptors(all.filter((model) => model.kind === 'video_generation')),
    }
  }, [catalog.data, catalog.isPending])
}

export type MediaModels = ReturnType<typeof useMediaModels>

/** Whether a stored choice still names a model the account can run. */
export const isChoiceAvailable = (models: readonly ModelDescriptor[], defaults: DefaultsIdentity | null): boolean =>
  !defaults || Boolean(descriptorByValue([...models], defaultsModelValue(defaults)))

/**
 * A model select whose first choice is "follow the level above", labelled
 * with the model that choice resolves to — the user sees what they would
 * get without opening anything. A stored model the account can no longer
 * run stays visible as a disabled row, so the select never goes blank.
 */
export function ModelChoiceSelect({
  allModels,
  className,
  disabled = false,
  inherited,
  inheritSource,
  label,
  models,
  onChange,
  value,
}: {
  allModels: readonly ModelDescriptor[]
  className?: string
  disabled?: boolean
  inherited: DefaultsIdentity | undefined
  inheritSource: InheritSource | undefined
  label: string
  models: readonly ModelDescriptor[]
  onChange(next: ModelDescriptor | null): void
  value: DefaultsIdentity | null
}) {
  const m = useMessages()
  const followLabel = inheritSource === 'project' || inheritSource === 'workflow'
    ? m.generation_layer_follow_project()
    : inheritSource === 'platform'
      ? m.generation_layer_follow_platform()
      : m.generation_layer_follow_account()
  const options: ModelChoice[] = [
    ...(value && !isChoiceAvailable(models, value)
      ? [{ disabled: true, label: m.generation_layer_model_unavailable({ name: defaultsModelName(allModels, value) }), value: defaultsModelValue(value) }]
      : []),
    ...mediaModelPickerChoices(models, m),
  ]
  return (
    <ModelChoicePicker
      label={label}
      emptyLabel={`${followLabel}${inherited ? ` · ${defaultsModelName(allModels, inherited)}` : ''}`}
      {...(className ? { triggerClassName: className } : {})}
      disabled={disabled}
      onChange={(values) => {
        const next = values[0] ?? INHERIT_MODEL_VALUE
        if (next === INHERIT_MODEL_VALUE) {
          onChange(null)
          return
        }
        const model = descriptorByValue([...models], next)
        if (model) onChange(model)
      }}
      options={options}
      value={value ? [defaultsModelValue(value)] : []}
    />
  )
}
