import type { SystemProviderConfig } from '@mina/contracts/modules/admin'
import { LANGUAGE_MODEL_ROLES, type LanguageModelEntry, type LanguageModelPreferences, type LanguageModelRole } from '@mina/contracts/modules/language-models'
import { useMessages } from '../../../../app/i18n-provider'
import { ModelChoicePicker } from '../../../../components/settings/model-choice-picker'
import { SettingsRow, SettingsSection } from '../../../../components/settings/settings-rows'
import { languageModelChoices, languageModelLabel } from '../../../language-models/domain/language-model-choices'

/** Account inheritance stays visible beside the platform's own model settings. */
export function AccountModelDefaults({ config, catalogue, onChange }: {
  config: SystemProviderConfig
  catalogue: readonly LanguageModelEntry[] | undefined
  onChange(values: LanguageModelPreferences): void
}) {
  const m = useMessages()
  const values = config.accountModelDefaults ?? { assistant: null, script: null, fast: null, review: null, video: null, audio: null }
  const labels: Record<LanguageModelRole, string> = { assistant: m.model_defaults_assistant(), script: m.model_defaults_script(), fast: m.model_defaults_fast(), review: m.model_defaults_review(), video: m.model_defaults_video(), audio: m.model_defaults_audio() }
  const hints: Record<LanguageModelRole, string> = { assistant: m.model_defaults_assistant_hint(), script: m.model_defaults_script_hint(), fast: m.model_defaults_fast_hint(), review: m.model_defaults_review_hint(), video: m.model_defaults_video_hint(), audio: m.model_defaults_audio_hint() }
  const inherited: Record<LanguageModelRole, string> = {
    assistant: config.chatModel || config.mainModel, script: config.mainModel,
    fast: config.fastModel || config.mainModel, review: config.judgeModel || config.mainModel, video: '', audio: '',
  }
  return <SettingsSection title={m.admin_account_models_title()} description={m.admin_account_models_hint()}>
    {LANGUAGE_MODEL_ROLES.map(role => <SettingsRow key={role} label={labels[role]} description={hints[role]}>
      <ModelChoicePicker allowCustom label={labels[role]}
        emptyLabel={role === 'video' ? m.model_defaults_video_follow() : role === 'audio' ? m.model_defaults_audio_follow() : m.admin_account_models_follow({ model: inherited[role] ? languageModelLabel(catalogue, inherited[role]) : m.model_defaults_unset() })}
        options={languageModelChoices({ models: catalogue, listed: values[role] ? [values[role]] : [], use: role === 'assistant' ? 'canvas' : 'script', m })}
        value={values[role] ? [values[role]] : []} onChange={next => onChange({ ...values, [role]: next[0] ?? null })} />
    </SettingsRow>)}
  </SettingsSection>
}
