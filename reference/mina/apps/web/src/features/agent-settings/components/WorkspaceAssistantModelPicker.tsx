import { Link } from '@tanstack/react-router'
import { useMessages } from '../../../app/i18n-provider'
import { AccountModelPicker } from '../../language-models/components/AccountModelPicker'
import { useModelPreferences } from '../../language-models/hooks/use-language-models'
import { getErrorMessage } from '../../../lib/http'
import { Button } from '@mina/ui/components/button'

export function WorkspaceAssistantModelPicker({ value, onChange, disabled, projectId }: {
  value?: string | null | undefined
  onChange(model: string | null): void
  disabled?: boolean
  projectId?: string | undefined
}) {
  const m = useMessages()
  const query = useModelPreferences(projectId ? { projectId } : {})
  const data = query.data
  const model = data?.effective.assistant.model
  const name = data?.items.find(item => item.id === model)?.displayName ?? model ?? m.model_defaults_unset()
  return <div className="grid gap-2">
    <span className="text-xs font-medium text-foreground-secondary">{m.model_defaults_assistant()}</span>
    {data ? <AccountModelPicker data={data} label={m.model_defaults_assistant()} value={value} onChange={onChange} disabled={disabled ?? false}
      emptyLabel={projectId ? m.model_defaults_follow_workspace({ model: name }) : m.model_defaults_follow_account({ model: name })} />
      : query.isError ? <div className="flex items-center justify-between gap-2 text-xs" role="alert"><span>{getErrorMessage(query.error)}</span><Button size="sm" variant="ghost" onClick={() => void query.refetch()}>{m.model_defaults_retry()}</Button></div>
        : <span className="text-xs text-muted-foreground" role="status">{m.agent_settings_loading()}</span>}
    <p className="m-0 text-xs leading-5 text-muted-foreground">{m.model_defaults_workspace_hint()}</p>
    {data && !value && !data.effective.assistant.available ? <p className="m-0 text-xs leading-5 text-warning">{m.model_defaults_unavailable({ model: name })} <Link className="text-primary hover:underline" to="/account/agent">{m.model_defaults_configure()}</Link></p> : null}
  </div>
}
