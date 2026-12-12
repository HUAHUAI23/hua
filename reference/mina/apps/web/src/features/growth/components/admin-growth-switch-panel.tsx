import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import type { GrowthSwitchView, MembershipAccessView } from '@mina/contracts/modules/growth'
import { formatDateTime, formatNumber } from '@mina/i18n'
import { ArrowRight, BadgeCheck, Gift, Hourglass, LayoutDashboard, Loader2, type LucideIcon } from 'lucide-react'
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
import { Button } from '@mina/ui/components/button'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Switch } from '@mina/ui/components/switch'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { ApiClientError, getErrorMessage } from '../../../lib/http'
import { accountKeys } from '../../account/api/account-keys'
import { useAuth } from '../../auth/components/auth-provider'
import { AdminPageShell } from '../../admin/components/AdminPageShell'
import { getGrowthSwitch, getMembershipAccess, saveGrowthSwitch } from '../api/growth.client'
import { growthKeys } from '../api/growth-keys'
import { adminAccessOf } from '../../admin/domain/admin-access'

export const useGrowthSwitch = () => {
  const { user } = useAuth()
  return useQuery({ queryKey: growthKeys.growthSwitch(), queryFn: getGrowthSwitch, enabled: adminAccessOf(user?.role).operate, refetchOnWindowFocus: false })
}

export function AdminGrowthSwitchPanel() {
  const { messages: m } = useI18n()
  const query = useGrowthSwitch()
  return <AdminPageShell access="operate" title={m.growth_admin_switch_title()} description={m.growth_admin_switch_description()}>
    {query.isPending ? <Skeleton className="h-28 max-w-3xl" /> : null}
    {query.isError ? <div role="alert" className="flex max-w-3xl flex-wrap items-center gap-3 rounded-md border border-destructive/20 px-4 py-3 text-sm text-destructive">
      {getErrorMessage(query.error)}<Button variant="outline" size="sm" onClick={() => void query.refetch()}>{m.settings_retry()}</Button>
    </div> : null}
    {query.data ? <SwitchView view={query.data} /> : null}
  </AdminPageShell>
}

function SwitchView({ view }: { view: GrowthSwitchView }) {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const [confirm, setConfirm] = useState<boolean | undefined>(undefined)
  // What switching on does to existing accounts, read when the administrator is about to do it.
  const access = useQuery({ queryKey: growthKeys.access(), queryFn: getMembershipAccess, enabled: confirm === true, refetchOnWindowFocus: false })
  const save = useMutation({
    mutationFn: (enabled: boolean) => saveGrowthSwitch({ enabled, expectedRevision: view.revision }),
    onSuccess: async next => {
      queryClient.setQueryData(growthKeys.growthSwitch(), next)
      // The workspace reads the switch from the platform settings it already loads.
      await queryClient.invalidateQueries({ queryKey: accountKeys.aiPlatform() })
      void queryClient.invalidateQueries({ queryKey: growthKeys.access() })
      setConfirm(undefined)
      toast.success(next.enabled ? m.growth_admin_switch_on_done() : m.growth_admin_switch_off_done())
    },
    onError: error => {
      if (error instanceof ApiClientError && error.code === 'SYSTEM_SETTINGS_CONFLICT') void queryClient.invalidateQueries({ queryKey: growthKeys.growthSwitch() })
    },
  })
  const on = view.enabled
  const scopes: Array<{ icon: LucideIcon; title: string; detail: string; to?: '/admin/membership' | '/admin/membership-access' | '/admin/invite-policy' }> = [
    { icon: Hourglass, title: m.growth_admin_switch_scope_access(), detail: m.growth_admin_switch_scope_access_detail(), to: '/admin/membership-access' },
    { icon: BadgeCheck, title: m.growth_admin_switch_scope_quota(), detail: m.growth_admin_switch_scope_quota_detail(), to: '/admin/membership' },
    { icon: Gift, title: m.growth_admin_switch_scope_invites(), detail: m.growth_admin_switch_scope_invites_detail(), to: '/admin/invite-policy' },
    { icon: LayoutDashboard, title: m.growth_admin_switch_scope_pages(), detail: m.growth_admin_switch_scope_pages_detail() },
  ]

  return <div className="grid max-w-3xl gap-6">
    <section className="flex items-start justify-between gap-6 rounded-md border border-border px-5 py-4">
      <div className="grid gap-1.5">
        <div className="flex items-center gap-2">
          <span aria-hidden="true" className={cn('size-2 rounded-full', on ? 'bg-success' : 'bg-foreground-quaternary')} />
          <h2 className="m-0 text-sm font-semibold text-foreground">{on ? m.growth_admin_switch_state_on() : m.growth_admin_switch_state_off()}</h2>
        </div>
        <p className="m-0 max-w-xl text-xs leading-5 text-muted-foreground">{on ? m.growth_admin_switch_on_hint() : m.growth_admin_switch_off_hint()}</p>
        {view.updatedAt ? <p className="m-0 text-micro text-muted-foreground tabular-nums">{m.growth_admin_policy_updated({ time: formatDateTime(view.updatedAt, locale) })}</p> : null}
      </div>
      <Switch checked={on} disabled={save.isPending} aria-label={m.growth_admin_switch_title()} onCheckedChange={setConfirm} />
    </section>

    <section className="grid gap-2">
      <h3 className="m-0 text-xs font-medium text-muted-foreground">{m.growth_admin_switch_scope_title()}</h3>
      <ul className="m-0 list-none rounded-md border border-border p-0">
        {scopes.map(({ icon: Icon, title, detail, to }, index) => {
          const body = <>
            <Icon aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" />
            <span className="grid flex-1 gap-0.5">
              <span className="flex items-center gap-2 text-sm text-foreground">{title}
                <span className={cn('rounded-sm px-1.5 py-0.5 text-micro', on ? 'bg-accent text-foreground-secondary' : 'bg-muted text-muted-foreground')}>
                  {on ? m.growth_admin_switch_active() : m.growth_admin_switch_dormant()}
                </span>
              </span>
              <span className="text-xs leading-5 text-muted-foreground">{detail}</span>
            </span>
            {to ? <ArrowRight aria-hidden="true" className="mt-0.5 size-4 shrink-0 text-muted-foreground" /> : null}
          </>
          const className = cn('flex items-start gap-3 px-4 py-3', index > 0 && 'border-t border-border')
          return <li key={title}>{to
            ? <Link to={to} className={cn(className, 'transition-colors hover:bg-accent focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none')}>{body}</Link>
            : <div className={className}>{body}</div>}</li>
        })}
      </ul>
      <p className="m-0 text-xs leading-5 text-muted-foreground">{m.growth_admin_switch_kept()}</p>
    </section>

    <AlertDialog open={confirm !== undefined} onOpenChange={open => { if (!open && !save.isPending) { setConfirm(undefined); save.reset() } }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{confirm ? m.growth_admin_switch_on_title() : m.growth_admin_switch_off_title()}</AlertDialogTitle>
          <AlertDialogDescription>{confirm ? m.growth_admin_switch_on_description() : m.growth_admin_switch_off_description()}</AlertDialogDescription>
        </AlertDialogHeader>
        {confirm && access.data ? <ActivationEffect view={access.data} /> : null}
        {save.isError ? <p className="m-0 text-sm text-destructive">{getErrorMessage(save.error)}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={save.isPending}>{m.growth_cancel()}</AlertDialogCancel>
          <AlertDialogAction disabled={save.isPending} onClick={event => { event.preventDefault(); if (confirm !== undefined) save.mutate(confirm) }}>
            {save.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}
            {confirm ? m.growth_admin_switch_on_confirm() : m.growth_admin_switch_off_confirm()}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </div>
}

/** Who switching growth on affects: trials starting now, or accounts losing their own keys at once. */
function ActivationEffect({ view }: { view: MembershipAccessView }) {
  const { messages: m, locale } = useI18n()
  const { trial, requireMembership } = view.config
  const lines = trial.enabled
    ? [view.stats.trialEligible > 0 ? m.growth_admin_switch_on_trials({ count: formatNumber(view.stats.trialEligible, locale), days: trial.days }) : null,
        requireMembership ? m.growth_admin_switch_on_required() : null]
    : [requireMembership && view.stats.withoutMembership > 0 ? m.growth_admin_switch_on_required_now({ count: formatNumber(view.stats.withoutMembership, locale) }) : null]
  const shown = lines.filter(line => line !== null)
  if (!shown.length) return null
  return <div className={cn('grid gap-1 rounded-md bg-muted px-3 py-2.5 text-xs leading-5 tabular-nums', trial.enabled ? 'text-foreground-secondary' : 'text-warning')}>
    {shown.map(line => <p key={line} className="m-0">{line}</p>)}
  </div>
}

/** Above every growth setting while the master switch is off: the settings are kept, not applied. */
export function GrowthOffNotice() {
  const { messages: m } = useI18n()
  const query = useGrowthSwitch()
  if (!query.data || query.data.enabled) return null
  return <div role="status" className="flex flex-wrap items-center justify-between gap-3 rounded-md bg-muted px-4 py-2.5 text-xs text-foreground-secondary">
    <span className="flex items-center gap-2"><span aria-hidden="true" className="size-1.5 rounded-full bg-foreground-quaternary" />{m.growth_admin_off_notice()}</span>
    <Link to="/admin/growth" className="font-medium text-foreground underline-offset-2 hover:underline">{m.growth_admin_off_notice_link()}</Link>
  </div>
}
