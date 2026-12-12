import { getDefaultGenerationProfile } from '@mina/contracts/modules/agent/generation-profile'
import type { ModelChoice } from '../../../components/settings/model-choice-picker'
import type { WebMessages } from '../../../lib/i18n-messages'
import { modelValue, type ModelDescriptor } from './generation-profile-defaults'

export function mediaModelPickerChoices(models: readonly ModelDescriptor[], m: WebMessages): ModelChoice[] {
  const defaults = getDefaultGenerationProfile()
  const choices = models.map(model => {
    const recommended = model.kind === 'image_generation' ? defaults.imageDefaults : defaults.videoDefaults
    const picked = model.provider === recommended.providerName && model.model === recommended.model
    return { label: model.displayName, value: modelValue(model),
      group: picked ? m.llm_group_recommended() : m.model_defaults_all_available(),
      ...(picked ? { tag: m.llm_pick_allround() } : {}),
    }
  })
  return choices.sort((a, b) => Number(Boolean(b.tag)) - Number(Boolean(a.tag)))
}
