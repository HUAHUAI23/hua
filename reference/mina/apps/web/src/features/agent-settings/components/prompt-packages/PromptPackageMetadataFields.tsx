import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'

import { useI18n } from '../../../../app/i18n-provider'

export interface PromptPackageMetadataValue {
  description: string
  name: string
}

export function PromptPackageMetadataFields({
  value,
  onChange,
}: {
  value: PromptPackageMetadataValue
  onChange(value: PromptPackageMetadataValue): void
}) {
  const { messages: m } = useI18n()
  return (
    <>
      <label className="grid gap-1.5 text-xs font-medium text-foreground-secondary">
        {m.agent_settings_prompt_package_name()}
        <Input
          autoFocus
          className="h-9 text-sm"
          onChange={(event) => onChange({ ...value, name: event.target.value })}
          placeholder={m.agent_settings_prompt_package_name()}
          value={value.name}
        />
      </label>
      <label className="grid gap-1.5 text-xs font-medium text-foreground-secondary">
        {m.agent_settings_prompt_package_description()}
        <Textarea
          className="h-20 resize-none text-sm leading-5 field-sizing-fixed"
          onChange={(event) => onChange({ ...value, description: event.target.value })}
          placeholder={m.agent_settings_prompt_package_no_description()}
          value={value.description}
        />
      </label>
    </>
  )
}
