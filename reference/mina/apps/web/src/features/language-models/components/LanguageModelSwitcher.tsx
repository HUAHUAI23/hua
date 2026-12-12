/** Canonical choices shared with account settings; switching affects only this conversation/script. */
import { Link } from '@tanstack/react-router'
import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../app/i18n-provider'
import { AccountModelPicker } from './AccountModelPicker'
import { useModelPreferences } from '../hooks/use-language-models'
import type { LanguageModelUse } from '../domain/language-model-choices'

export function LanguageModelSwitcher({ use, value, onChange, disabled = false, workflowId, projectId }: {
  use: LanguageModelUse
  value: string | undefined
  onChange(model: string | null, name: string | undefined): void
  disabled?: boolean
  workflowId?: string | undefined
  projectId?: string | undefined
}) {
  const m = useMessages()
  const query = useModelPreferences(workflowId ? { workflowId } : projectId ? { projectId } : {})
  const data = query.data
  if (!data) return query.isError ? <Button asChild variant="ghost" size="sm"><Link to="/account/agent">{m.model_defaults_configure()}</Link></Button> : null
  const role = use === 'script' ? 'script' : 'assistant'
  const effective = data.effective[role]
  const name = (id: string | undefined) => data.items.find(item => item.id === id)?.displayName ?? id ?? m.model_defaults_unset()
  const current = value ?? effective.model
  const available = data.items.some(item => item.id === current && !(role === 'assistant' && item.vision === false))
  const follow = effective.source === 'workflow' || effective.source === 'project'
    ? m.model_defaults_follow_workspace({ model: name(effective.model) })
    : m.model_defaults_follow_account({ model: name(effective.model) })
  if (!value && available && data.items.filter(item => (data.source === 'user' || item.price) && !(role === 'assistant' && item.vision === false)).length <= 1) return null
  return <div className="flex min-w-0 items-center gap-1">
    <AccountModelPicker data={data} role={role} label={m.llm_switcher_label()} value={value} disabled={disabled} inline emptyLabel={follow}
      onChange={model => onChange(model, model ? name(model) : undefined)} />
    {!available && !value ? <Button asChild variant="link" size="xs" className="shrink-0 px-1 text-xs"><Link to="/account/agent">{m.model_defaults_configure()}</Link></Button> : null}
  </div>
}
