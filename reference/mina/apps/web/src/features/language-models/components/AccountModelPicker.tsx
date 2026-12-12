import type { AccountLanguageModelsResponse, LanguageModelRole } from '@mina/contracts/modules/language-models'
import { useMessages } from '../../../app/i18n-provider'
import { ModelChoicePicker, type ModelChoice } from '../../../components/settings/model-choice-picker'
import { formatPlatformPrice } from '../domain/language-model-choices'

/** Settings, workspace creation and conversation switching share the same canonical choices. */
export function AccountModelPicker({ data, role = 'assistant', label, value, onChange, emptyLabel, disabled, inline = false, allowCustom = false }: {
  data: AccountLanguageModelsResponse
  role?: LanguageModelRole
  label: string
  value: string | null | undefined
  onChange(value: string | null): void
  emptyLabel: string
  disabled?: boolean
  inline?: boolean
  allowCustom?: boolean
}) {
  const m = useMessages()
  const eligible = data.items.filter(item => (data.source === 'user' || item.price) && !(role === 'assistant' && item.vision === false)
    && !(role === 'video' && (item.video === false || item.vision === false)) && !(role === 'audio' && item.audio === false))
  const options: ModelChoice[] = eligible.map(item => ({
    label: item.displayName ?? item.id, value: item.id,
    group: item.pick ? m.llm_group_recommended() : m.model_defaults_all_available(),
    ...(item.pick ? { tag: item.pick === 'value' ? m.llm_pick_value() : item.pick === 'strongest' ? m.llm_pick_strongest() : m.llm_pick_allround() } : {}),
    ...(item.note ? { note: item.note } : {}),
    ...(item.vision !== undefined ? { vision: item.vision } : {}),
    ...(role === 'video' && item.video ? { tag: m.llm_video() } : {}),
    ...(role === 'audio' && item.audio ? { tag: m.llm_audio() } : {}),
    ...(item.price ? { meta: formatPlatformPrice(item.price, m) } : item.connections.length ? { meta: item.connections.map(connection => connection.label).join(' · ') } : {}),
  }))
  options.sort((a, b) => Number(Boolean(b.tag)) - Number(Boolean(a.tag)))
  if (value && !eligible.some(item => item.id === value)) options.push({
    value, label: value, disabled: true, group: m.model_defaults_all_available(),
    note: m.model_defaults_media_unavailable({ model: value }),
  })
  return <ModelChoicePicker allowCustom={allowCustom && data.source === 'user'}
    {...(allowCustom && data.source === 'user' ? { footer: m.model_defaults_custom_hint() } : {})}
    label={label} options={options} value={value ? [value] : []} onChange={next => onChange(next[0] ?? null)}
    emptyLabel={emptyLabel} disabled={disabled ?? false} variant={inline ? 'inline' : 'field'} />
}
