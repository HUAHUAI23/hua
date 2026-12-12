import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ExternalLink, Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { MoguReferralConfigSchema, moguPortalUrl, type MoguReferralSettings as SettingsView } from '@mina/contracts/schemas/mogu-referral'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { useMessages } from '../../../../app/i18n-provider'
import { SettingsRow, SettingsSection } from '../../../../components/settings/settings-rows'
import { ApiClientError, getErrorMessage } from '../../../../lib/http'
import { getMoguReferralSettings, moguPortalQueryKey, moguSettingsQueryKey, saveMoguReferralSettings } from '../../../../lib/mogu-referral.client'

export function MoguReferralSettings() {
  const m = useMessages()
  const query = useQuery({ queryKey: moguSettingsQueryKey, queryFn: getMoguReferralSettings })
  if (query.isError) return <div role="alert" className="grid justify-items-start gap-2"><p className="m-0 text-sm text-destructive">{getErrorMessage(query.error)}</p><Button variant="outline" onClick={() => void query.refetch()}>{m.settings_retry()}</Button></div>
  if (!query.data) return <p role="status" className="m-0 flex items-center gap-2 text-sm text-muted-foreground"><Loader2 aria-hidden className="size-4 animate-spin" />{m.ai_credentials_loading()}</p>
  return <ReferralForm key={query.data.revision} view={query.data} onReload={() => void query.refetch()} />
}

function ReferralForm({ view, onReload }: { view: SettingsView; onReload(): void }) {
  const m = useMessages()
  const client = useQueryClient()
  const [config, setConfig] = useState(view.config)
  const parsed = MoguReferralConfigSchema.safeParse(config)
  const preview = parsed.success ? moguPortalUrl(parsed.data.portalUrl, parsed.data.defaultInviteCode) : undefined
  const mutation = useMutation({
    mutationFn: () => saveMoguReferralSettings({ expectedRevision: view.revision, config }),
    onSuccess: async result => {
      client.setQueryData(moguSettingsQueryKey, result)
      await client.invalidateQueries({ queryKey: moguPortalQueryKey })
      toast.success(m.settings_saved())
    },
  })
  const conflict = mutation.error instanceof ApiClientError && mutation.error.code === 'SYSTEM_SETTINGS_CONFLICT'
  return <form className="grid gap-4" onSubmit={event => { event.preventDefault(); if (parsed.success) mutation.mutate() }}>
    <fieldset className="min-w-0" disabled={mutation.isPending}>
      <SettingsSection title={m.mogu_referral_title()} description={m.mogu_referral_hint()}>
        <SettingsRow label={m.mogu_portal_url()} description={m.mogu_portal_url_hint()}>
          <Input aria-label={m.mogu_portal_url()} type="url" required maxLength={2000} className="h-8 w-full" autoCapitalize="none" spellCheck={false}
            value={config.portalUrl} onChange={event => setConfig({ ...config, portalUrl: event.target.value })} />
        </SettingsRow>
        <SettingsRow label={m.mogu_default_invite_code()} description={m.mogu_default_invite_hint()}>
          <Input aria-label={m.mogu_default_invite_code()} maxLength={128} className="h-8 w-full font-mono" autoCapitalize="none" spellCheck={false}
            placeholder={m.mogu_invite_optional()} value={config.defaultInviteCode} onChange={event => setConfig({ ...config, defaultInviteCode: event.target.value })} />
        </SettingsRow>
        {preview ? <SettingsRow label={m.mogu_portal_preview()} description={m.mogu_portal_preview_hint()}>
          <a href={preview} target="_blank" rel="noopener noreferrer" className="inline-flex min-w-0 items-center gap-2 rounded-sm text-sm text-primary hover:underline focus-visible:ring-2 focus-visible:ring-(--ring-soft)">
            <span className="break-all">{preview}</span><ExternalLink aria-hidden className="size-4 shrink-0" />
          </a>
        </SettingsRow> : null}
      </SettingsSection>
    </fieldset>
    {!parsed.success ? <p role="alert" className="m-0 text-xs text-destructive">{m.mogu_referral_invalid()}</p> : null}
    {mutation.isError ? <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive"><span>{conflict ? m.system_revision_conflict() : getErrorMessage(mutation.error)}</span>{conflict ? <Button variant="outline" onClick={onReload}>{m.settings_retry()}</Button> : null}</div> : null}
    <div className="flex justify-end border-t border-border pt-4"><Button type="submit" disabled={mutation.isPending || !parsed.success || JSON.stringify(config) === JSON.stringify(view.config)}>
      {mutation.isPending ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}{m.settings_save()}
    </Button></div>
  </form>
}
