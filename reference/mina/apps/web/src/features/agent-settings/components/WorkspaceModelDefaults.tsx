import type { LanguageModelPreferenceScope } from '@mina/contracts/modules/language-models'
import { Link } from '@tanstack/react-router'
import { toast } from 'sonner'
import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../app/i18n-provider'
import { SettingsRow, SettingsSection } from '../../../components/settings/settings-rows'
import { getErrorMessage } from '../../../lib/http'
import { AccountModelPicker } from '../../language-models/components/AccountModelPicker'
import { useModelPreferences, useSaveModelPreferences } from '../../language-models/hooks/use-language-models'

export function WorkspaceModelDefaults({ scope }: { scope: LanguageModelPreferenceScope }) {
  const m = useMessages()
  const query = useModelPreferences(scope.type === 'workflow' ? { workflowId: scope.id } : { projectId: scope.id })
  const save = useSaveModelPreferences()
  const data = query.data
  if (query.isError) return <div className="flex items-center justify-between gap-2 text-xs" role="alert"><span>{getErrorMessage(query.error)}</span><Button size="sm" variant="ghost" onClick={() => void query.refetch()}>{m.model_defaults_retry()}</Button></div>
  if (!data) return <p className="text-xs text-muted-foreground" role="status">{m.agent_settings_loading()}</p>
  const inherited = data.inherited.assistant
  const inheritedName = data.items.find(item => item.id === inherited.model)?.displayName ?? inherited.model ?? m.model_defaults_unset()
  const effective = data.effective.assistant
  return <SettingsSection title={m.model_defaults_assistant()} description={m.model_defaults_workspace_hint()}>
    <SettingsRow label={m.model_defaults_assistant()} description={m.model_defaults_assistant_hint()}>
      <div className="grid w-full gap-2">
        <AccountModelPicker data={data} label={m.model_defaults_assistant()} value={data.item.assistant} disabled={save.isPending}
          emptyLabel={inherited.source === 'project' ? m.model_defaults_follow_workspace({ model: inheritedName }) : m.model_defaults_follow_account({ model: inheritedName })}
          onChange={assistant => save.mutate({ scope, values: { assistant } }, { onError: error => toast.error(getErrorMessage(error)) })} />
        {!effective.available ? <p className="m-0 text-xs leading-5 text-warning">{m.model_defaults_unavailable({ model: effective.model ?? m.model_defaults_unset() })}</p> : null}
        <Link className="text-xs text-muted-foreground hover:text-foreground" to="/account/agent">{m.model_defaults_configure()}</Link>
      </div>
    </SettingsRow>
  </SettingsSection>
}
