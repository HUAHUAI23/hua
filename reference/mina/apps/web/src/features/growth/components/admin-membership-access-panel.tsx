import { useCallback, useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MEMBERSHIP_TRIAL_DAYS, type MembershipAccessConfig, type MembershipAccessView } from '@mina/contracts/modules/growth'
import { formatDateTime, formatNumber } from '@mina/i18n'
import { Check, Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { SelectField } from '@mina/ui/components/select-field'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Switch } from '@mina/ui/components/switch'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { NumberStepper } from '../../../components/form/NumberStepper'
import { ApiClientError, getErrorMessage } from '../../../lib/http'
import { useAuth } from '../../auth/components/auth-provider'
import { AdminPageShell } from '../../admin/components/AdminPageShell'
import { getMembershipAccess, listMembershipTiers, saveMembershipAccess } from '../api/growth.client'
import { growthKeys } from '../api/growth-keys'
import { GrowthOffNotice, useGrowthSwitch } from './admin-growth-switch-panel'
import { adminAccessOf } from '../../admin/domain/admin-access'

const TRIAL_PRESETS = [3, 7, 14, 30]
const DEFAULT_TIER = '__default__'

export function AdminMembershipAccessPanel() {
  const { messages: m } = useI18n()
  const { user } = useAuth()
  const query = useQuery({ queryKey: growthKeys.access(), queryFn: getMembershipAccess, enabled: adminAccessOf(user?.role).operate, refetchOnWindowFocus: false })
  return <AdminPageShell access="operate" title={m.membership_access_title()} description={m.membership_access_description()}>
    <GrowthOffNotice />
    {query.isPending ? <Skeleton className="h-80 max-w-3xl" /> : null}
    {query.isError ? <div role="alert" className="flex max-w-3xl flex-wrap items-center gap-3 rounded-md border border-destructive/20 px-4 py-3 text-sm text-destructive">
      {getErrorMessage(query.error)}<Button variant="outline" size="sm" onClick={() => void query.refetch()}>{m.settings_retry()}</Button>
    </div> : null}
    {query.data ? <AccessForm key={query.data.revision} view={query.data} /> : null}
  </AdminPageShell>
}

function AccessForm({ view }: { view: MembershipAccessView }) {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const tiers = useQuery({ queryKey: growthKeys.tiers(), queryFn: listMembershipTiers, refetchOnWindowFocus: false })
  const growthOff = useGrowthSwitch().data?.enabled === false
  const [draft, setDraft] = useState<MembershipAccessConfig>(view.config)
  const dirty = JSON.stringify(draft) !== JSON.stringify(view.config)
  const patchTrial = (next: Partial<MembershipAccessConfig['trial']>) => setDraft(current => ({ ...current, trial: { ...current.trial, ...next } }))
  const save = useMutation({
    mutationFn: () => saveMembershipAccess({ config: draft, expectedRevision: view.revision }),
    onSuccess: next => {
      queryClient.setQueryData(growthKeys.access(), next)
      toast.success(m.membership_access_saved())
    },
    onError: error => {
      if (error instanceof ApiClientError && error.code === 'SYSTEM_SETTINGS_CONFLICT') void queryClient.invalidateQueries({ queryKey: growthKeys.access() })
    },
  })
  const canSave = dirty && !save.isPending
  const submit = useCallback(() => { if (canSave) save.mutate() }, [canSave, save])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); submit() }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [submit])

  const defaultTier = tiers.data?.items.find(tier => tier.isDefault)
  const tierOptions = useMemo(() => [
    { value: DEFAULT_TIER, label: defaultTier ? m.membership_access_trial_tier_default({ name: defaultTier.name }) : m.growth_tier_default() },
    ...(tiers.data?.items ?? []).filter(tier => !tier.isDefault).map(tier => ({ value: tier.id, label: tier.name })),
  ], [defaultTier, m, tiers.data])
  const trialTierName = draft.trial.tierId ? tiers.data?.items.find(tier => tier.id === draft.trial.tierId)?.name : defaultTier?.name
  const preview = draft.trial.enabled
    ? m.membership_access_preview_trial({ tier: trialTierName ?? '…', days: draft.trial.days })
    : m.membership_access_preview_no_trial()
  const after = draft.requireMembership ? m.membership_access_preview_required() : m.membership_access_preview_default({ tier: defaultTier?.name ?? '…' })

  return <form className="grid max-w-3xl gap-6" onSubmit={event => { event.preventDefault(); submit() }}>
    {/* The rule as a new member would hear it, kept live while editing. */}
    <p aria-live="polite" className="m-0 rounded-md bg-muted px-4 py-3 text-sm leading-6 text-foreground">{preview} {after}</p>

    <section className="grid gap-4 rounded-md border border-border px-5 py-4">
      <div className="flex items-start justify-between gap-6">
        <div className="grid gap-1">
          <h2 className="m-0 text-sm font-semibold text-foreground">{m.membership_access_trial_title()}</h2>
          <p className="m-0 text-xs leading-5 text-muted-foreground">{m.membership_access_trial_hint()}</p>
        </div>
        <Switch checked={draft.trial.enabled} aria-label={m.membership_access_trial_title()} onCheckedChange={enabled => patchTrial({ enabled })} />
      </div>
      {draft.trial.enabled ? <div className="grid gap-4 border-t border-border pt-4 sm:grid-cols-2">
        <div className="grid content-start gap-1.5">
          <span className="text-xs text-foreground-secondary">{m.membership_access_trial_days()}</span>
          <NumberStepper ariaLabel={m.membership_access_trial_days()} className="w-36" min={MEMBERSHIP_TRIAL_DAYS.min} max={MEMBERSHIP_TRIAL_DAYS.max} largeStep={7}
            suffix={m.growth_unit_days()} value={draft.trial.days} onChange={value => patchTrial({ days: value ?? MEMBERSHIP_TRIAL_DAYS.min })} />
          <div className="flex flex-wrap gap-1">
            {TRIAL_PRESETS.map(days => <button key={days} type="button" aria-pressed={draft.trial.days === days} onClick={() => patchTrial({ days })}
              className={cn('h-6 rounded-sm px-2 text-xs tabular-nums transition-colors focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
                draft.trial.days === days ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}>
              {m.growth_days({ days })}
            </button>)}
          </div>
        </div>
        <label className="grid content-start gap-1.5">
          <span className="text-xs text-foreground-secondary">{m.membership_access_trial_tier()}</span>
          <SelectField options={tierOptions} value={draft.trial.tierId ?? DEFAULT_TIER} disabled={!tiers.data}
            onValueChange={value => patchTrial({ tierId: value === DEFAULT_TIER ? null : value })} />
          <span className="text-micro leading-4 text-muted-foreground">{m.membership_access_trial_tier_hint()}</span>
        </label>
      </div> : null}
    </section>

    <section className="grid gap-3">
      <div className="grid gap-1">
        <h2 className="m-0 text-sm font-semibold text-foreground">{m.membership_access_after_title()}</h2>
        <p className="m-0 text-xs leading-5 text-muted-foreground">{m.membership_access_after_hint()}</p>
      </div>
      <div role="radiogroup" aria-label={m.membership_access_after_title()} className="grid gap-2 sm:grid-cols-2">
        {([true, false] as const).map(required => {
          const checked = draft.requireMembership === required
          return <button key={String(required)} type="button" role="radio" aria-checked={checked} onClick={() => setDraft(current => ({ ...current, requireMembership: required }))}
            className={cn('flex items-start gap-3 rounded-md border px-4 py-3 text-left transition-colors focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
              checked ? 'border-input bg-accent' : 'border-border hover:bg-accent')}>
            <span aria-hidden="true" className={cn('mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border', checked ? 'border-primary bg-primary text-primary-foreground' : 'border-input')}>
              {checked ? <Check className="size-3" /> : null}
            </span>
            <span className="grid gap-0.5">
              <span className="text-sm font-medium text-foreground">{required ? m.membership_access_required() : m.membership_access_default_tier()}</span>
              <span className="text-xs leading-5 text-muted-foreground">{required ? m.membership_access_required_detail() : m.membership_access_default_tier_detail({ tier: defaultTier?.name ?? '…' })}</span>
            </span>
          </button>
        })}
      </div>
      <p className="m-0 text-xs leading-5 text-foreground-secondary tabular-nums">
        {m.membership_access_stats({ without: formatNumber(view.stats.withoutMembership, locale), trial: formatNumber(view.stats.onTrial, locale) })}
        {growthOff && draft.trial.enabled && view.stats.trialEligible > 0
          ? <span> {m.membership_access_stats_eligible({ count: formatNumber(view.stats.trialEligible, locale) })}</span> : null}
        {!growthOff && draft.requireMembership && !view.config.requireMembership && view.stats.withoutMembership > 0
          ? <span className="text-warning"> {m.membership_access_stats_warning({ count: formatNumber(view.stats.withoutMembership, locale) })}</span> : null}
      </p>
    </section>

    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
      <span aria-live="polite" className={cn('text-xs', save.isError ? 'text-destructive' : dirty ? 'text-foreground' : 'text-muted-foreground')}>
        {save.isError ? getErrorMessage(save.error) : dirty ? m.growth_admin_unsaved_short()
          : view.updatedAt ? m.growth_admin_policy_updated({ time: formatDateTime(view.updatedAt, locale) }) : m.membership_access_defaults_in_use()}
      </span>
      <div className="flex items-center gap-2">
        <Button type="button" variant="ghost" disabled={!dirty || save.isPending} onClick={() => { setDraft(view.config); save.reset() }}>{m.growth_discard()}</Button>
        <HoverTooltip label={m.growth_save_shortcut()} disabled={!canSave}>
          <Button type="submit" disabled={!canSave}>{save.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.growth_save()}</Button>
        </HoverTooltip>
      </div>
    </div>
  </form>
}
