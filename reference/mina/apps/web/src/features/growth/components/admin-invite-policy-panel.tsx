import { useCallback, useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  InvitePolicyConfigSchema,
  QUOTA_BOUNDS,
  type InvitePolicyConfig,
  type InvitePolicyView,
  type QuotaReward,
} from '@mina/contracts/modules/growth'
import { formatDateTime } from '@mina/i18n'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Switch } from '@mina/ui/components/switch'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { NumberStepper } from '../../../components/form/NumberStepper'
import { ApiClientError, getErrorMessage } from '../../../lib/http'
import { useAuth } from '../../auth/components/auth-provider'
import { AdminPageShell } from '../../admin/components/AdminPageShell'
import { UnsavedKnowledgeGuard } from '../../admin/knowledge/components/UnsavedKnowledgeGuard'
import { getInvitePolicy, saveInvitePolicy } from '../api/growth.client'
import { growthKeys } from '../api/growth-keys'
import { GrowthOffNotice } from './admin-growth-switch-panel'
import { InviteBannerPreview } from './invite-banner'
import { LimitField } from './quota-fields'
import { SettingsRow, SettingsSection } from '../../../components/settings/settings-rows'
import { adminAccessOf } from '../../admin/domain/admin-access'

export function AdminInvitePolicyPanel() {
  const { messages: m } = useI18n()
  const { user } = useAuth()
  const query = useQuery({ queryKey: growthKeys.invitePolicy(), queryFn: getInvitePolicy, enabled: adminAccessOf(user?.role).operate, refetchOnWindowFocus: false })
  return <AdminPageShell access="operate" title={m.growth_admin_policy_title()} description={m.growth_admin_policy_description()}>
    <GrowthOffNotice />
    {query.isPending ? <div className="grid max-w-5xl gap-4">{[0, 1, 2, 3].map(index => <Skeleton key={index} className="h-16" />)}</div> : null}
    {query.isError ? <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/20 px-4 py-3 text-sm text-destructive">
      {getErrorMessage(query.error)}<Button variant="outline" size="sm" onClick={() => void query.refetch()}>{m.settings_retry()}</Button>
    </div> : null}
    {query.data ? <PolicyForm key={query.data.revision} view={query.data} onReload={() => void query.refetch()} /> : null}
  </AdminPageShell>
}

function PolicyForm({ view, onReload }: { view: InvitePolicyView; onReload(): void }) {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const [draft, setDraft] = useState<InvitePolicyConfig>(() => structuredClone(view.config))
  const parsed = InvitePolicyConfigSchema.safeParse(draft)
  const dirty = JSON.stringify(draft) !== JSON.stringify(view.config)
  const patch = (next: Partial<InvitePolicyConfig>) => setDraft(current => ({ ...current, ...next }))
  const save = useMutation({
    mutationFn: () => {
      if (!parsed.success) throw new Error(m.growth_admin_policy_invalid())
      return saveInvitePolicy({ config: parsed.data, expectedRevision: view.revision })
    },
    onSuccess: response => { queryClient.setQueryData(growthKeys.invitePolicy(), response); toast.success(m.growth_admin_policy_saved()) },
  })
  const conflict = save.error instanceof ApiClientError && save.error.code === 'SYSTEM_SETTINGS_CONFLICT'
  const canSave = dirty && parsed.success && !save.isPending
  const submit = useCallback(() => { if (canSave) save.mutate() }, [canSave, save])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); submit() }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [submit])

  return <form className="grid max-w-5xl gap-8" onSubmit={event => { event.preventDefault(); submit() }}>
    <div className="grid items-start gap-6 xl:grid-cols-[minmax(0,1fr)_20rem]">
      <fieldset disabled={save.isPending} className="grid min-w-0 gap-6">
        <SettingsSection title={m.growth_admin_policy_enabled()}>
          <SettingsRow label={m.growth_admin_policy_enabled()} description={draft.enabled ? m.growth_admin_policy_enabled_hint() : m.growth_admin_policy_off_note()}>
            <Switch checked={draft.enabled} onCheckedChange={enabled => patch({ enabled })} aria-label={m.growth_admin_policy_enabled()} />
          </SettingsRow>
        </SettingsSection>

        {/* Off, the amounts and rules decide nothing: keep them out of the way, unchanged in the draft. */}
        {draft.enabled ? <>
          <SettingsSection title={m.growth_admin_policy_rewards()}>
            <RewardRow title={m.growth_admin_policy_inviter()} hint={m.growth_admin_policy_inviter_hint()} idPrefix="inviter"
              value={draft.inviterReward} onChange={inviterReward => patch({ inviterReward })} />
            <RewardRow title={m.growth_admin_policy_invitee()} hint={m.growth_admin_policy_invitee_hint()} idPrefix="invitee"
              value={draft.inviteeReward} onChange={inviteeReward => patch({ inviteeReward })} />
          </SettingsSection>

          <SettingsSection title={m.growth_admin_policy_rules()}>
            <SettingsRow label={m.growth_admin_policy_trigger()} description={draft.rewardTrigger === 'phone_verified' ? m.growth_admin_policy_trigger_phone_hint() : m.growth_admin_policy_trigger_registration_hint()}>
              <ToggleGroup type="single" size="sm" aria-label={m.growth_admin_policy_trigger()} className="gap-0.5 rounded-md bg-muted p-0.5" value={draft.rewardTrigger}
                onValueChange={value => { if (value) patch({ rewardTrigger: value as InvitePolicyConfig['rewardTrigger'] }) }}>
                {(['phone_verified', 'registration'] as const).map(trigger => <ToggleGroupItem key={trigger} value={trigger}
                  className="h-7 px-3 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">
                  {trigger === 'phone_verified' ? m.growth_trigger_phone_verified_short() : m.growth_trigger_registration_short()}
                </ToggleGroupItem>)}
              </ToggleGroup>
            </SettingsRow>
            <SettingsRow label={m.growth_admin_policy_validity()} description={m.growth_admin_policy_validity_hint()}>
              <OptionalNumber id="validity" value={draft.rewardValidDays} fallback={90} bounds={QUOTA_BOUNDS.rewardValidDays} suffix={m.growth_unit_days()}
                noneLabel={m.growth_validity_forever()} ariaLabel={m.growth_admin_policy_validity()} onChange={rewardValidDays => patch({ rewardValidDays })} />
            </SettingsRow>
            <SettingsRow label={m.growth_admin_policy_cap()} description={m.growth_admin_policy_cap_hint()}>
              <OptionalNumber id="cap" value={draft.maxRewardedInvites} fallback={50} bounds={QUOTA_BOUNDS.maxRewardedInvites} suffix={m.growth_unit_people()}
                noneLabel={m.growth_unlimited()} ariaLabel={m.growth_admin_policy_cap()} onChange={maxRewardedInvites => patch({ maxRewardedInvites })} />
            </SettingsRow>
            <SettingsRow label={m.growth_admin_policy_same_ip()} description={m.growth_admin_policy_same_ip_hint()}>
              <Switch checked={draft.rejectSameIp} onCheckedChange={rejectSameIp => patch({ rejectSameIp })} aria-label={m.growth_admin_policy_same_ip()} />
            </SettingsRow>
          </SettingsSection>
        </> : null}
      </fieldset>

      <aside className="grid gap-3 xl:sticky xl:top-0 xl:pt-7">
        <span className="text-xs font-medium text-muted-foreground">{m.growth_admin_policy_preview()}</span>
        <InviteBannerPreview policy={draft} />
        <p className="m-0 text-xs leading-5 text-muted-foreground">{m.growth_admin_policy_preview_hint()}</p>
      </aside>
    </div>

    <div className="sticky bottom-0 z-10 -mx-6 grid gap-2 border-t border-border bg-surface-container-lowest px-6 py-3 max-md:-mx-4 max-md:px-4">
      {save.error ? <div role="alert" className="flex flex-wrap items-center gap-2 text-sm text-destructive">
        {conflict ? m.admin_runtime_conflict() : getErrorMessage(save.error)}
        {conflict ? <Button type="button" size="sm" variant="outline" onClick={onReload}>{m.admin_runtime_reload()}</Button> : null}
      </div> : null}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="grid gap-0.5">
          <span aria-live="polite" className={cn('text-sm', dirty ? 'font-medium text-foreground' : 'text-muted-foreground')}>
            {dirty ? m.growth_admin_unsaved_short() : m.admin_runtime_all_saved()}
          </span>
          <span className="text-xs text-muted-foreground">
            {[m.growth_admin_policy_applies(), view.source === 'database' && view.updatedAt
              ? m.growth_admin_policy_updated({ time: formatDateTime(view.updatedAt, locale) })
              : m.growth_admin_policy_source_default()].join(' · ')}
          </span>
        </div>
        <div className="flex items-center gap-2">
          <Button type="button" variant="ghost" disabled={!dirty || save.isPending} onClick={() => { setDraft(structuredClone(view.config)); save.reset() }}>{m.growth_discard()}</Button>
          <Button type="button" variant="ghost" disabled={save.isPending || JSON.stringify(draft) === JSON.stringify(view.defaults)} onClick={() => setDraft(structuredClone(view.defaults))}>
            {m.growth_admin_policy_use_defaults()}
          </Button>
          <HoverTooltip label={m.growth_save_shortcut()} disabled={!canSave}>
            <Button type="submit" disabled={!canSave}>{save.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.growth_save()}</Button>
          </HoverTooltip>
        </div>
      </div>
    </div>

    <UnsavedKnowledgeGuard dirty={dirty && !save.isPending} closing={false} description={m.growth_admin_unsaved()}
      {...(canSave ? { save: () => save.mutateAsync().then(() => true, () => false) } : {})}
      discard={() => setDraft(structuredClone(view.config))} stay={() => undefined} />
  </form>
}

/** What one side of an invitation receives, the three amounts side by side under their words. */
function RewardRow({ title, hint, idPrefix, value, onChange }: { title: string; hint: string; idPrefix: string; value: QuotaReward; onChange(value: QuotaReward): void }) {
  const { messages: m } = useI18n()
  return <SettingsRow stacked label={title} description={hint}>
    <div className="grid items-start gap-4 sm:grid-cols-3">
      <LimitField id={`${idPrefix}-image`} kind="image" label={m.growth_kind_image()} nullable={false} value={value.image} max={QUOTA_BOUNDS.image.max}
        onChange={image => onChange({ ...value, image: image ?? 0 })} />
      <LimitField id={`${idPrefix}-video`} kind="video" label={m.growth_kind_video()} nullable={false} value={value.video} max={QUOTA_BOUNDS.video.max}
        onChange={video => onChange({ ...value, video: video ?? 0 })} />
      <LimitField id={`${idPrefix}-token`} kind="token" label={m.growth_kind_token()} nullable={false} value={value.token} max={QUOTA_BOUNDS.token.max}
        onChange={token => onChange({ ...value, token: token ?? 0 })} />
    </div>
  </SettingsRow>
}

/** A number with "none" as an explicit switch: forever valid, or no cap. */
function OptionalNumber({ id, value, fallback, bounds, suffix, noneLabel, ariaLabel, onChange }: {
  id: string; value: number | null; fallback: number; bounds: { min: number; max: number }; suffix: string; noneLabel: string; ariaLabel: string
  onChange(value: number | null): void
}) {
  const [last, setLast] = useState(value ?? fallback)
  return <div className="flex items-center gap-3">
    {value === null
      ? <div className="flex h-8 w-36 items-center justify-center rounded-md bg-muted text-sm text-muted-foreground">{noneLabel}</div>
      : <NumberStepper id={id} ariaLabel={ariaLabel} className="w-36" min={bounds.min} max={bounds.max} largeStep={10} suffix={suffix} value={value}
          onChange={next => { const settled = next ?? bounds.min; setLast(settled); onChange(settled) }} />}
    <label className="flex items-center gap-1.5 text-xs text-muted-foreground">
      <Switch size="sm" checked={value === null} onCheckedChange={checked => onChange(checked ? null : last)} />{noneLabel}
    </label>
  </div>
}
