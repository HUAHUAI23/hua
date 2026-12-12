import { Link } from '@tanstack/react-router'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { LANGUAGE_MODEL_ROLES, type LanguageModelRole, type LanguageModelPreferences } from '@mina/contracts/modules/language-models'
import { Button } from '@mina/ui/components/button'
import { useMessages } from '../../../app/i18n-provider'
import { SettingsRow, SettingsSection } from '../../../components/settings/settings-rows'
import { getErrorMessage } from '../../../lib/http'
import { AccountModelPicker } from '../../language-models/components/AccountModelPicker'
import { MediaProbeButton } from '../../language-models/components/MediaProbeButton'
import { useModelPreferences, useSaveModelPreferences } from '../../language-models/hooks/use-language-models'

export function LanguageModelDefaultsSection() {
  const m = useMessages()
  const query = useModelPreferences()
  const save = useSaveModelPreferences()
  const data = query.data
  const labels: Record<LanguageModelRole, string> = { assistant: m.model_defaults_assistant(), script: m.model_defaults_script(), fast: m.model_defaults_fast(), review: m.model_defaults_review(), video: m.model_defaults_video(), audio: m.model_defaults_audio() }
  const hints: Record<LanguageModelRole, string> = { assistant: m.model_defaults_assistant_hint(), script: m.model_defaults_script_hint(), fast: m.model_defaults_fast_hint(), review: m.model_defaults_review_hint(), video: m.model_defaults_video_hint(), audio: m.model_defaults_audio_hint() }
  const persist = (values: Partial<LanguageModelPreferences>) => save.mutate({ values }, { onError: error => toast.error(getErrorMessage(error)) })
  const recommend = () => {
    if (!data) return
    const values: Partial<LanguageModelPreferences> = {}
    for (const role of LANGUAGE_MODEL_ROLES) {
      // The video role is recommended only where a model is known to watch video; otherwise it follows the conversation.
      if (role === 'video') { const watcher = data.items.find(item => item.video === true); if (watcher) values[role] = watcher.id; continue }
      // Likewise the speech role: only a model known to transcribe; otherwise subtitles are read.
      if (role === 'audio') { const listener = data.items.find(item => item.audio === true); if (listener) values[role] = listener.id; continue }
      const candidates = data.items.filter(item => !(role === 'assistant' && item.vision === false))
      const pick = role === 'fast' ? 'value' : role === 'assistant' ? 'allround' : 'strongest'
      const model = candidates.find(item => item.pick === pick) ?? candidates.find(item => item.pick) ?? candidates[0]
      if (model) values[role] = model.id
    }
    persist(values)
  }
  return <div id="language-model-defaults" className="scroll-mt-6">
    <SettingsSection title={m.model_defaults_title()} description={m.model_defaults_hint()}
      action={<Button variant="ghost" size="sm" disabled={!data?.items.length || save.isPending} onClick={recommend}>{save.isPending ? <Loader2 aria-hidden className="animate-spin" /> : null}{m.model_defaults_recommended()}</Button>}>
      {query.isError ? <div className="flex items-center justify-between gap-3 px-4 py-3 text-sm" role="alert"><span>{getErrorMessage(query.error, m.model_defaults_loading_failed())}</span><Button size="sm" variant="ghost" onClick={() => void query.refetch()}>{m.model_defaults_retry()}</Button></div>
        : !data ? <p className="flex items-center gap-2 px-4 text-sm text-muted-foreground" role="status"><Loader2 className="size-4 animate-spin" aria-hidden />{m.agent_settings_loading()}</p>
          : LANGUAGE_MODEL_ROLES.map(role => {
            const effective = data.effective[role]
            const name = data.items.find(item => item.id === effective.model)?.displayName ?? effective.model ?? m.model_defaults_unset()
            return <SettingsRow key={role} label={labels[role]} description={hints[role]}>
              <div className="grid w-full gap-1.5">
                <AccountModelPicker allowCustom data={data} role={role} label={labels[role]} value={data.item[role]} onChange={model => persist({ [role]: model })}
                  emptyLabel={role === 'video' && !data.inherited[role].model ? m.model_defaults_video_follow() : role === 'audio' && !data.inherited[role].model ? m.model_defaults_audio_follow() : m.model_defaults_system({ model: data.items.find(item => item.id === data.inherited[role].model)?.displayName ?? data.inherited[role].model ?? m.model_defaults_unset() })} disabled={save.isPending} />
                {!effective.available && ((role !== 'video' && role !== 'audio') || effective.model) ? <p className="m-0 text-xs leading-5 text-warning">{m.model_defaults_unavailable({ model: name })}</p> : null}
                {(role === 'video' || role === 'audio') && effective.model && effective.available ? <MediaProbeButton model={effective.model} kind={role} /> : null}
              </div>
            </SettingsRow>
          })}
    </SettingsSection>
    {data && !data.items.length ? <p className="mt-2 mb-0 text-xs leading-5 text-muted-foreground">{m.model_defaults_no_models()} <Link className="text-primary hover:underline" to="/account/ai-credentials">{m.model_defaults_connections()}</Link></p> : null}
  </div>
}
