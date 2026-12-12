import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AdminUserSummary } from '@mina/contracts/modules/admin'
import { formatDate } from '@mina/i18n'
import { Check, Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Skeleton } from '@mina/ui/components/skeleton'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { NumberStepper } from '../../../components/form/NumberStepper'
import { getErrorMessage } from '../../../lib/http'
import { adminKeys } from '../../admin/api/admin-keys'
import { listMembershipTiers, updateAdminUserMembership } from '../api/growth.client'
import { growthKeys } from '../api/growth-keys'
import { tierSentence } from '../domain/quota-format'

const DAY_PRESETS = [30, 90, 365]
const DAY_MS = 86_400_000

/**
 * Puts one account on a tier. "Follow the default" is its own choice rather than picking the
 * default tier by name, so an account left on it moves when the default moves.
 */
export function AdminUserMembershipDialog({ user, onClose }: { user: AdminUserSummary | undefined; onClose(): void }) {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const tiers = useQuery({ queryKey: growthKeys.tiers(), queryFn: listMembershipTiers, enabled: Boolean(user) })
  const [tierId, setTierId] = useState<string | null>(null)
  const [mode, setMode] = useState<'permanent' | 'days'>('permanent')
  const [days, setDays] = useState(30)

  useEffect(() => {
    if (!user) return
    setTierId(user.membershipTierId ?? null)
    if (user.membershipExpiresAt) {
      setMode('days')
      setDays(Math.max(Math.ceil((Date.parse(user.membershipExpiresAt) - Date.now()) / DAY_MS), 1))
    } else {
      setMode('permanent')
      setDays(30)
    }
  }, [user])

  const expiresAt = tierId && mode === 'days' ? new Date(Date.now() + days * DAY_MS).toISOString() : null
  const save = useMutation({
    mutationFn: () => updateAdminUserMembership(user!.id, { tierId, expiresAt }),
    onSuccess: async () => {
      await Promise.all([
        queryClient.invalidateQueries({ queryKey: adminKeys.users() }),
        queryClient.invalidateQueries({ queryKey: growthKeys.tiers() }),
        queryClient.invalidateQueries({ queryKey: growthKeys.members() }),
        queryClient.invalidateQueries({ queryKey: growthKeys.analytics() }),
      ])
      toast.success(m.growth_member_saved())
      onClose()
    },
  })
  const defaultTier = tiers.data?.items.find(item => item.isDefault)
  const options = [
    { id: null, name: m.growth_member_follow_default(), detail: defaultTier ? m.growth_member_follow_default_detail({ name: defaultTier.name }) : '' },
    ...(tiers.data?.items ?? []).map(item => ({ id: item.id, name: item.name, detail: tierSentence(item, locale, m) })),
  ]

  return <Dialog open={Boolean(user)} onOpenChange={open => { if (!open && !save.isPending) { save.reset(); onClose() } }}>
    <DialogContent className="max-w-lg">
      <form className="grid gap-5" onSubmit={event => { event.preventDefault(); save.mutate() }}>
        <DialogHeader>
          <DialogTitle>{m.growth_member_title()}</DialogTitle>
          <DialogDescription>{m.growth_member_description({ name: user?.displayName ?? user?.username ?? user?.email ?? '' })}</DialogDescription>
        </DialogHeader>

        <div role="radiogroup" aria-label={m.growth_member_tier()} className="grid max-h-72 gap-0.5 overflow-y-auto">
          {tiers.isPending ? [0, 1, 2].map(index => <Skeleton key={index} className="h-12" />) : null}
          {tiers.isError ? <p className="m-0 text-sm text-destructive">{getErrorMessage(tiers.error)}</p> : null}
          {tiers.data ? options.map(option => {
            const checked = option.id === tierId
            return <button key={option.id ?? 'default'} type="button" role="radio" aria-checked={checked} onClick={() => setTierId(option.id)}
              className={cn('flex items-start gap-3 rounded-md px-3 py-2.5 text-left transition-colors focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
                checked ? 'bg-accent' : 'hover:bg-accent')}>
              <span aria-hidden="true" className={cn('mt-0.5 flex size-4 shrink-0 items-center justify-center rounded-full border',
                checked ? 'border-primary bg-primary text-primary-foreground' : 'border-input')}>
                {checked ? <Check className="size-3" /> : null}
              </span>
              <span className="grid min-w-0 gap-0.5">
                <span className="text-sm font-medium text-foreground">{option.name}</span>
                {option.detail ? <span className="truncate text-xs text-muted-foreground">{option.detail}</span> : null}
              </span>
            </button>
          }) : null}
        </div>

        {tierId ? <div className="grid gap-2.5 border-t border-border pt-4">
          <span className="text-xs text-foreground-secondary">{m.growth_member_duration()}</span>
          <div className="flex flex-wrap items-center gap-3">
            <ToggleGroup type="single" size="sm" className="gap-0.5 rounded-md bg-muted p-0.5" value={mode} aria-label={m.growth_member_duration()}
              onValueChange={value => { if (value) setMode(value as 'permanent' | 'days') }}>
              {(['permanent', 'days'] as const).map(option => <ToggleGroupItem key={option} value={option}
                className="h-7 px-3 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">
                {option === 'permanent' ? m.growth_member_permanent() : m.growth_member_for_days()}
              </ToggleGroupItem>)}
            </ToggleGroup>
            {mode === 'days' ? <NumberStepper ariaLabel={m.growth_member_for_days()} className="w-32" min={1} max={3650} largeStep={30} suffix={m.growth_unit_days()}
              value={days} onChange={value => setDays(value ?? 1)} /> : null}
          </div>
          {mode === 'days' ? <div className="flex flex-wrap items-center gap-2">
            {DAY_PRESETS.map(preset => <button key={preset} type="button" aria-pressed={days === preset} onClick={() => setDays(preset)}
              className={cn('h-6 rounded-sm px-2 text-xs tabular-nums transition-colors focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
                days === preset ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}>
              {m.growth_days({ days: preset })}
            </button>)}
            <span className="ml-auto text-xs text-muted-foreground tabular-nums">{m.growth_member_until({ date: formatDate(expiresAt!, locale) })}</span>
          </div> : <p className="m-0 text-xs text-muted-foreground">{m.growth_member_permanent_hint()}</p>}
        </div> : null}

        {save.isError ? <p className="m-0 text-sm text-destructive">{getErrorMessage(save.error)}</p> : null}
        <DialogFooter className="gap-2">
          <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>{m.growth_cancel()}</Button>
          <Button type="submit" disabled={save.isPending || !tiers.data}>
            {save.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.growth_save()}
          </Button>
        </DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}
