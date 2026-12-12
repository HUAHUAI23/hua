import { useCallback, useEffect, useMemo, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import {
  MEMBERSHIP_TIER_DESCRIPTION_MAX_LENGTH,
  MEMBERSHIP_TIER_NAME_MAX_LENGTH,
  QUOTA_BOUNDS,
  SaveMembershipTierSchema,
  type MembershipTier,
  type MembershipTierListResponse,
  type SaveMembershipTier,
} from '@mina/contracts/modules/growth'
import { formatNumber } from '@mina/i18n'
import { ArrowDown, ArrowUp, Loader2, MoreHorizontal, Plus, Star, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@mina/ui/components/alert-dialog'
import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Input } from '@mina/ui/components/input'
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
import {
  createMembershipTier,
  deleteMembershipTier,
  listMembershipTiers,
  makeDefaultMembershipTier,
  reorderMembershipTiers,
  saveQuotaEnforcement,
  updateMembershipTier,
} from '../api/growth.client'
import { growthKeys } from '../api/growth-keys'
import { GrowthOffNotice } from './admin-growth-switch-panel'
import { formatWindow, tierSentence } from '../domain/quota-format'
import { LimitField } from './quota-fields'
import { TierPlansEditor } from './tier-plans-editor'
import { TierHighlightsEditor } from './tier-highlights-editor'
import { TierStorageField } from './tier-storage-field'
import { formatBytes } from '../../storage/domain/storage-domain'
import { SettingsRow } from '../../../components/settings/settings-rows'
import { adminAccessOf } from '../../admin/domain/admin-access'

const WINDOW_PRESETS = [1, 5, 24, 168]
/** Rows run edge to edge inside the editor card, their words lined up with its 20px padding. */
const rowClassName = 'px-5 max-md:px-4'
const NEW = '__new__'
const blankTier = (): SaveMembershipTier => ({ name: '', highlights: [], windowHours: 5, imageLimit: 100, videoLimit: 50, tokenLimit: 500_000_000, storageQuotaBytes: null, plans: [] })
const draftOf = (tier: MembershipTier): SaveMembershipTier => ({
  name: tier.name,
  ...(tier.description ? { description: tier.description } : {}),
  highlights: tier.highlights,
  windowHours: tier.windowHours,
  imageLimit: tier.imageLimit,
  videoLimit: tier.videoLimit,
  tokenLimit: tier.tokenLimit,
  storageQuotaBytes: tier.storageQuotaBytes,
  plans: tier.plans.map(plan => ({ id: plan.id, durationDays: plan.durationDays, priceMinor: plan.priceMinor, listPriceMinor: plan.listPriceMinor, creditPrice: plan.creditPrice, enabled: plan.enabled })),
})
const plansKey = (plans: SaveMembershipTier['plans']) =>
  JSON.stringify((plans ?? []).map(plan => [plan.id ?? '', plan.durationDays, plan.priceMinor, plan.listPriceMinor ?? null, plan.enabled]))
const sameDraft = (a: SaveMembershipTier, b: SaveMembershipTier) =>
  a.name === b.name && (a.description ?? '') === (b.description ?? '') && a.windowHours === b.windowHours
  && JSON.stringify(a.highlights ?? []) === JSON.stringify(b.highlights ?? [])
  && a.imageLimit === b.imageLimit && a.videoLimit === b.videoLimit && a.tokenLimit === b.tokenLimit
  && (a.storageQuotaBytes ?? null) === (b.storageQuotaBytes ?? null) && plansKey(a.plans) === plansKey(b.plans)

export function AdminMembershipPanel() {
  const { messages: m } = useI18n()
  const { user } = useAuth()
  const query = useQuery({ queryKey: growthKeys.tiers(), queryFn: listMembershipTiers, enabled: adminAccessOf(user?.role).operate, refetchOnWindowFocus: false })
  return <AdminPageShell access="operate" title={m.growth_admin_tiers_title()} description={m.growth_admin_tiers_description()}
>
    <GrowthOffNotice />
    {query.isPending ? <div className="grid gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]"><Skeleton className="h-64" /><Skeleton className="h-96" /></div> : null}
    {query.isError ? <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/20 px-4 py-3 text-sm text-destructive">
      {getErrorMessage(query.error)}<Button variant="outline" size="sm" onClick={() => void query.refetch()}>{m.settings_retry()}</Button>
    </div> : null}
    {query.data ? <TierWorkspace data={query.data} /> : null}
  </AdminPageShell>
}

function EnforcementSwitch({ data }: { data: MembershipTierListResponse }) {
  const { messages: m } = useI18n()
  const queryClient = useQueryClient()
  const [confirmOff, setConfirmOff] = useState(false)
  const save = useMutation({
    mutationFn: (enabled: boolean) => saveQuotaEnforcement({ enabled, expectedRevision: data.enforcement.revision }),
    onSuccess: enforcement => {
      queryClient.setQueryData<MembershipTierListResponse>(growthKeys.tiers(), current => current ? { ...current, enforcement } : current)
      setConfirmOff(false)
      toast.success(enforcement.enabled ? m.growth_enforcement_enabled() : m.growth_enforcement_disabled())
    },
    onError: error => {
      if (error instanceof ApiClientError && error.code === 'SYSTEM_SETTINGS_CONFLICT') void queryClient.invalidateQueries({ queryKey: growthKeys.tiers() })
      toast.error(getErrorMessage(error))
    },
  })
  return <>
    <label className="flex min-h-10 items-center gap-2.5 rounded-md bg-muted px-3 text-sm text-foreground">
      <span className={cn('size-1.5 rounded-full', data.enforcement.enabled ? 'bg-success' : 'bg-foreground-quaternary')} aria-hidden="true" />
      <span className="flex-1">{m.growth_enforcement_label()}</span>
      <Switch checked={data.enforcement.enabled} disabled={save.isPending}
        onCheckedChange={checked => { if (checked) save.mutate(true); else setConfirmOff(true) }} />
    </label>
    <AlertDialog open={confirmOff} onOpenChange={open => { if (!save.isPending) setConfirmOff(open) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.growth_enforcement_off_title()}</AlertDialogTitle>
          <AlertDialogDescription>{m.growth_enforcement_off_description()}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={save.isPending}>{m.growth_cancel()}</AlertDialogCancel>
          <AlertDialogAction disabled={save.isPending} onClick={event => { event.preventDefault(); save.mutate(false) }}>
            {save.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.growth_enforcement_off_confirm()}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </>
}

function TierWorkspace({ data }: { data: MembershipTierListResponse }) {
  const { messages: m, locale } = useI18n()
  const [selected, setSelected] = useState<string>(() => data.items[0]?.id ?? NEW)
  const [pending, setPending] = useState<string | undefined>(undefined)
  const [dirty, setDirty] = useState(false)
  const tier = data.items.find(item => item.id === selected)
  // A deleted tier disappears from the list; fall back to the first.
  useEffect(() => { if (selected !== NEW && !tier) setSelected(data.items[0]?.id ?? NEW) }, [data.items, selected, tier])
  const choose = (id: string) => { if (id === selected) return; if (dirty) setPending(id); else setSelected(id) }

  return <div className="grid items-start gap-6 lg:grid-cols-[18rem_minmax(0,1fr)]">
    <nav aria-label={m.growth_admin_tiers_list()} className="grid gap-3 lg:sticky lg:top-0">
      <EnforcementSwitch data={data} />
      <div className="flex items-center justify-between">
        <span className="text-xs font-medium text-muted-foreground">{m.growth_admin_tiers_count({ count: data.items.length })}</span>
        <Button size="sm" variant="ghost" onClick={() => choose(NEW)}><Plus aria-hidden="true" />{m.growth_admin_tier_new()}</Button>
      </div>
      <ul className="m-0 grid list-none gap-0.5 p-0">
        {data.items.map(item => <li key={item.id}>
          <button type="button" onClick={() => choose(item.id)} aria-current={item.id === selected ? 'true' : undefined}
            className={cn('grid w-full gap-1 rounded-md px-3 py-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
              item.id === selected ? 'bg-accent' : 'hover:bg-accent')}>
            <span className="flex items-center gap-2">
              <span className="truncate text-sm font-medium text-foreground">{item.name}</span>
              {item.isDefault ? <Star aria-label={m.growth_tier_default()} className="size-3.5 fill-current text-muted-foreground" /> : null}
              <span className="ml-auto text-xs tabular-nums text-muted-foreground">
                {m.growth_admin_tier_members({ count: formatNumber(item.accountCount + (item.isDefault ? data.defaultAccountCount : 0), locale) })}
              </span>
            </span>
            <span className="truncate text-xs text-muted-foreground">{tierSentence(item, locale, m)}</span>
            <span className="truncate text-micro text-muted-foreground tabular-nums">{[
              item.plans.some(plan => plan.enabled)
                ? m.membership_admin_tier_on_sale({ count: item.plans.filter(plan => plan.enabled).length })
                : m.membership_admin_tier_not_for_sale(),
              m.growth_admin_tier_storage({ size: formatBytes(item.storageQuotaBytes ?? data.platformStorageQuotaBytes, locale) }),
            ].join(' · ')}</span>
          </button>
        </li>)}
        {selected === NEW ? <li><div className="rounded-md bg-accent px-3 py-2.5 text-sm font-medium text-foreground">{m.growth_admin_tier_untitled()}</div></li> : null}
      </ul>
      <p className="m-0 px-1 text-xs leading-5 text-muted-foreground">{m.growth_admin_default_note({ count: formatNumber(data.defaultAccountCount, locale) })}</p>
    </nav>

    <TierEditor key={selected} tier={tier} data={data} onDirtyChange={setDirty}
      onCreated={id => setSelected(id)} />

    <UnsavedKnowledgeGuard dirty={dirty} closing={pending !== undefined} description={m.growth_admin_unsaved()}
      discard={() => { if (pending) setSelected(pending); setPending(undefined); setDirty(false) }} stay={() => setPending(undefined)} />
  </div>
}

function TierEditor({ tier, data, onDirtyChange, onCreated }: {
  tier: MembershipTier | undefined; data: MembershipTierListResponse; onDirtyChange(dirty: boolean): void; onCreated(id: string): void
}) {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const saved = useMemo(() => tier ? draftOf(tier) : blankTier(), [tier])
  const [draft, setDraft] = useState<SaveMembershipTier>(saved)
  const [confirmDelete, setConfirmDelete] = useState(false)
  const parsed = SaveMembershipTierSchema.safeParse(draft)
  const dirty = !tier || !sameDraft(draft, saved)
  useEffect(() => { onDirtyChange(Boolean(tier) && dirty) }, [dirty, onDirtyChange, tier])
  const refresh = () => queryClient.invalidateQueries({ queryKey: growthKeys.tiers() })
  const patch = (next: Partial<SaveMembershipTier>) => setDraft(current => ({ ...current, ...next }))

  const save = useMutation({
    mutationFn: () => {
      if (!parsed.success) throw new Error(m.growth_admin_tier_invalid())
      return tier ? updateMembershipTier(tier.id, parsed.data) : createMembershipTier(parsed.data)
    },
    onSuccess: async result => {
      setDraft(draftOf(result))
      await refresh()
      toast.success(tier ? m.growth_admin_tier_saved() : m.growth_admin_tier_created())
      if (!tier) onCreated(result.id)
    },
  })
  const action = useMutation({
    mutationFn: async (kind: 'default' | 'delete' | 'up' | 'down') => {
      if (!tier) return
      if (kind === 'default') return makeDefaultMembershipTier(tier.id)
      if (kind === 'delete') return deleteMembershipTier(tier.id)
      const ids = data.items.map(item => item.id)
      const from = ids.indexOf(tier.id), to = kind === 'up' ? from - 1 : from + 1
      if (to < 0 || to >= ids.length) return
      ;[ids[from], ids[to]] = [ids[to]!, ids[from]!]
      return reorderMembershipTiers(ids)
    },
    onSuccess: async (_, kind) => {
      setConfirmDelete(false)
      await refresh()
      if (kind === 'default') toast.success(m.growth_admin_tier_now_default())
      if (kind === 'delete') toast.success(m.growth_admin_tier_deleted())
    },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const canSave = dirty && parsed.success && !save.isPending
  const submit = useCallback(() => { if (canSave) save.mutate() }, [canSave, save])
  useEffect(() => {
    const onKeyDown = (event: KeyboardEvent) => {
      if ((event.metaKey || event.ctrlKey) && event.key.toLowerCase() === 's') { event.preventDefault(); submit() }
    }
    window.addEventListener('keydown', onKeyDown)
    return () => window.removeEventListener('keydown', onKeyDown)
  }, [submit])

  const index = tier ? data.items.findIndex(item => item.id === tier.id) : -1
  const members = tier ? tier.accountCount + (tier.isDefault ? data.defaultAccountCount : 0) : 0
  // Lowering the space of a tier people are on may leave some of them over it.
  const shrinks = Boolean(tier) && members > 0
    && (draft.storageQuotaBytes ?? data.platformStorageQuotaBytes) < (saved.storageQuotaBytes ?? data.platformStorageQuotaBytes)
  return <form className="grid min-w-0 gap-5 rounded-md border border-border p-5 max-md:p-4" onSubmit={event => { event.preventDefault(); submit() }}>
    <div className="flex items-start justify-between gap-4">
      <div className="grid min-w-0 gap-1">
        <div className="flex items-center gap-2">
          <h2 className="m-0 truncate text-sm font-semibold text-foreground">{tier ? tier.name : m.growth_admin_tier_new()}</h2>
          {tier?.isDefault ? <Badge variant="outline" className="text-micro font-normal text-muted-foreground">{m.growth_tier_default()}</Badge> : null}
        </div>
        <p className="m-0 text-xs text-muted-foreground tabular-nums">
          {tier ? m.growth_admin_tier_members_long({ count: formatNumber(members, locale) }) : m.growth_admin_tier_new_hint()}
        </p>
      </div>
      {tier ? <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button type="button" variant="ghost" size="icon-sm" aria-label={m.growth_admin_tier_more()} disabled={action.isPending}><MoreHorizontal aria-hidden="true" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48 p-1">
          <DropdownMenuItem className="h-8 gap-2 rounded-sm px-2 text-sm" disabled={tier.isDefault} onSelect={() => action.mutate('default')}>
            <Star aria-hidden="true" />{m.growth_admin_tier_make_default()}
          </DropdownMenuItem>
          <DropdownMenuItem className="h-8 gap-2 rounded-sm px-2 text-sm" disabled={index <= 0} onSelect={() => action.mutate('up')}>
            <ArrowUp aria-hidden="true" />{m.growth_admin_tier_move_up()}
          </DropdownMenuItem>
          <DropdownMenuItem className="h-8 gap-2 rounded-sm px-2 text-sm" disabled={index >= data.items.length - 1} onSelect={() => action.mutate('down')}>
            <ArrowDown aria-hidden="true" />{m.growth_admin_tier_move_down()}
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          <DropdownMenuItem className="h-8 gap-2 rounded-sm px-2 text-sm text-destructive focus:text-destructive" disabled={tier.isDefault} onSelect={() => setConfirmDelete(true)}>
            <Trash2 aria-hidden="true" />{m.growth_admin_tier_delete()}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu> : null}
    </div>

    {/* The sentence a member would read, kept live while editing. */}
    <p aria-live="polite" className="m-0 rounded-md bg-muted px-3 py-2.5 text-sm text-foreground tabular-nums">{tierSentence(draft, locale, m)}</p>

    <fieldset disabled={save.isPending} className="@container -mx-5 grid min-w-0 divide-y divide-border border-y border-border max-md:-mx-4">
      <SettingsRow className={rowClassName} label={m.growth_admin_tier_name()}>
        <Input value={draft.name} maxLength={MEMBERSHIP_TIER_NAME_MAX_LENGTH} placeholder={m.growth_admin_tier_name_placeholder()} autoFocus={!tier}
          aria-label={m.growth_admin_tier_name()} onChange={event => patch({ name: event.target.value })} />
      </SettingsRow>
      <SettingsRow className={rowClassName} label={m.growth_admin_tier_description()}>
        <Input value={draft.description ?? ''} maxLength={MEMBERSHIP_TIER_DESCRIPTION_MAX_LENGTH} placeholder={m.growth_admin_tier_description_placeholder()}
          aria-label={m.growth_admin_tier_description()} onChange={event => patch({ description: event.target.value })} />
      </SettingsRow>
      <SettingsRow className={rowClassName} stacked label={m.growth_admin_highlights_title()} description={m.growth_admin_highlights_hint()}>
        <TierHighlightsEditor value={draft.highlights ?? []} onChange={highlights => patch({ highlights })} />
      </SettingsRow>
      <SettingsRow className={rowClassName} label={m.growth_admin_window_title()} description={m.growth_admin_window_hint()}>
        <div className="flex flex-wrap items-center gap-2 @2xl:justify-end">
          <NumberStepper id="tier-window" ariaLabel={m.growth_admin_window_title()} className="w-32" min={QUOTA_BOUNDS.windowHours.min} max={QUOTA_BOUNDS.windowHours.max}
            largeStep={24} suffix={m.growth_unit_hours()} value={draft.windowHours} onChange={value => patch({ windowHours: value ?? 1 })} />
          <ToggleGroup type="single" size="sm" aria-label={m.growth_admin_window_presets()} className="gap-0.5 rounded-md bg-muted p-0.5"
            value={WINDOW_PRESETS.includes(draft.windowHours) ? String(draft.windowHours) : ''}
            onValueChange={value => { if (value) patch({ windowHours: Number(value) }) }}>
            {WINDOW_PRESETS.map(hours => <ToggleGroupItem key={hours} value={String(hours)}
              className="h-7 px-2.5 text-xs font-normal text-muted-foreground tabular-nums data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">
              {formatWindow(hours, m)}
            </ToggleGroupItem>)}
          </ToggleGroup>
        </div>
      </SettingsRow>
      <SettingsRow className={rowClassName} label={m.growth_admin_storage_title()}
        description={<>
          {data.storageOverageGraceDays ? m.growth_admin_storage_hint({ days: data.storageOverageGraceDays }) : m.growth_admin_storage_hint_no_cleanup()}
          {shrinks ? <span className="mt-1 block text-warning">{m.growth_admin_storage_shrink_warning({
            count: formatNumber(members, locale), size: formatBytes(draft.storageQuotaBytes ?? data.platformStorageQuotaBytes, locale) })}</span> : null}
        </>}>
        <TierStorageField value={draft.storageQuotaBytes ?? null} platformBytes={data.platformStorageQuotaBytes}
          onChange={storageQuotaBytes => patch({ storageQuotaBytes })} />
      </SettingsRow>
      <SettingsRow className={rowClassName} stacked label={m.growth_admin_limits_title()} description={m.growth_admin_limits_hint({ window: formatWindow(draft.windowHours, m) })}>
        <div className="grid items-start gap-4 sm:grid-cols-3">
          <LimitField id="tier-image" kind="image" label={m.growth_kind_image()} value={draft.imageLimit} max={QUOTA_BOUNDS.image.max} onChange={value => patch({ imageLimit: value })} />
          <LimitField id="tier-video" kind="video" label={m.growth_kind_video()} value={draft.videoLimit} max={QUOTA_BOUNDS.video.max} onChange={value => patch({ videoLimit: value })} />
          <LimitField id="tier-token" kind="token" label={m.growth_kind_token()} value={draft.tokenLimit} max={QUOTA_BOUNDS.token.max} onChange={value => patch({ tokenLimit: value })} />
        </div>
      </SettingsRow>
      <SettingsRow className={rowClassName} stacked label={m.membership_admin_plans_title()} description={m.membership_admin_plans_hint()}>
        <TierPlansEditor plans={draft.plans ?? []} onChange={plans => patch({ plans })} />
      </SettingsRow>
    </fieldset>

    <div className="flex flex-wrap items-center justify-between gap-3">
      <span aria-live="polite" className={cn('text-xs', save.isError ? 'text-destructive' : dirty ? 'text-foreground' : 'text-muted-foreground')}>
        {save.isError ? getErrorMessage(save.error) : tier ? dirty ? m.growth_admin_unsaved_short() : m.growth_admin_saved_live() : m.growth_admin_tier_new_hint()}
      </span>
      <div className="flex items-center gap-2">
        {tier ? <Button type="button" variant="ghost" disabled={!dirty || save.isPending} onClick={() => { setDraft(saved); save.reset() }}>{m.growth_discard()}</Button> : null}
        <HoverTooltip label={m.growth_save_shortcut()} disabled={!canSave}>
          <Button type="submit" disabled={!canSave}>
            {save.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{tier ? m.growth_save() : m.growth_admin_tier_create()}
          </Button>
        </HoverTooltip>
      </div>
    </div>

    <AlertDialog open={confirmDelete} onOpenChange={open => { if (!action.isPending) setConfirmDelete(open) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.growth_admin_tier_delete_title({ name: tier?.name ?? '' })}</AlertDialogTitle>
          <AlertDialogDescription>{m.growth_admin_tier_delete_description({ count: formatNumber(tier?.accountCount ?? 0, locale) })}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={action.isPending}>{m.growth_cancel()}</AlertDialogCancel>
          <AlertDialogAction disabled={action.isPending} onClick={event => { event.preventDefault(); action.mutate('delete') }}>
            {action.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.growth_admin_tier_delete_confirm()}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </form>
}
