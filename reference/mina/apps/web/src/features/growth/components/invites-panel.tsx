import { useState } from 'react'
import { useInfiniteQuery, useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AccountInvitation, AccountInviteOverview, QuotaKind, QuotaReward } from '@mina/contracts/modules/growth'
import { formatDate, formatNumber } from '@mina/i18n'
import { Check, Copy, Loader2, MoreHorizontal, RefreshCw } from 'lucide-react'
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
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Skeleton } from '@mina/ui/components/skeleton'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { usePublicAiPlatformSettings } from '../../account/hooks/use-ai-credentials'
import { presenceColorForKey } from '../../../lib/presence-colors'
import { AccountPageShell } from '../../account/components/account-page-shell'
import { GrowthClosed } from './membership-panel'
import { getInviteOverview, listInvitations, rotateInviteCode } from '../api/growth.client'
import { growthKeys } from '../api/growth-keys'
import { QUOTA_KINDS, formatQuotaAmount, formatReward, meterToneClassName, quotaKindIcon, quotaKindLabel } from '../domain/quota-format'

export const inviteUrl = (code: string): string => `${window.location.origin}/i/${code}`

export function InvitesPanel() {
  const { messages: m } = useI18n()
  const platform = usePublicAiPlatformSettings()
  const open = platform.data?.growthEnabled === true
  const overview = useQuery({ queryKey: growthKeys.inviteOverview(), queryFn: getInviteOverview, enabled: open })
  return <AccountPageShell title={m.growth_invites_title()} contentClassName="max-w-4xl gap-7">
    <header className="grid gap-1">
      <h1 className="m-0 text-base font-semibold text-foreground">{m.growth_invites_title()}</h1>
      <p className="m-0 text-sm leading-6 text-muted-foreground">{m.growth_invites_description()}</p>
    </header>
    {platform.data && !open ? <GrowthClosed /> : null}
    {overview.isPending && (open || platform.isPending) ? <OverviewSkeleton /> : null}
    {overview.isError ? <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/20 px-4 py-3 text-sm text-destructive">
      {getErrorMessage(overview.error)}<Button variant="outline" size="sm" onClick={() => void overview.refetch()}>{m.settings_retry()}</Button>
    </div> : null}
    {overview.data ? <>
      <InviteLink overview={overview.data} />
      <Stats overview={overview.data} />
      {/* With rewards off and nothing ever earned there is no extra usage to show. */}
      {overview.data.policy.enabled || hasRewards(overview.data) ? <RewardUsage overview={overview.data} /> : null}
      <InvitationList />
    </> : null}
  </AccountPageShell>
}

const hasRewards = (overview: AccountInviteOverview) => QUOTA_KINDS.some(kind => overview.rewards.granted[kind] > 0)

/** "K7M2Q9XD" as "K7M2 Q9XD": two groups of four are easy to read aloud and copy by eye. */
const groupCode = (code: string): string => `${code.slice(0, 4)} ${code.slice(4)}`

/** Copies one value and says so on the button that did it, for a moment. */
function useCopy() {
  const { messages: m } = useI18n()
  const [copied, setCopied] = useState<string | undefined>()
  const copy = async (key: string, value: string) => {
    try {
      await navigator.clipboard.writeText(value)
      setCopied(key)
      setTimeout(() => setCopied(current => current === key ? undefined : current), 1600)
    } catch {
      toast.error(m.growth_invite_copy_failed())
    }
  }
  return { copied, copy }
}

function InviteLink({ overview }: { overview: AccountInviteOverview }) {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const { copied, copy } = useCopy()
  const [confirmRotate, setConfirmRotate] = useState(false)
  const url = inviteUrl(overview.code)
  const rotate = useMutation({
    mutationFn: rotateInviteCode,
    onSuccess: next => {
      queryClient.setQueryData(growthKeys.inviteOverview(), next)
      setConfirmRotate(false)
      toast.success(m.growth_invite_rotated())
    },
  })
  const { policy } = overview
  // Sharing never depends on the reward policy: with rewards off a link or code still records who invited whom.
  return <section aria-label={m.growth_invite_link_label()} className="grid gap-3">
    <div className="flex flex-wrap items-center gap-2">
      <div className="flex h-9 min-w-0 flex-1 basis-64 items-center rounded-md bg-muted px-3">
        {/* Only the address truncates: the code is the part someone has to be able to read. */}
        <span className="flex min-w-0 font-mono text-sm" title={url}>
          <span className="truncate text-muted-foreground">{url.slice(0, url.length - overview.code.length)}</span>
          <span className="shrink-0 text-foreground">{overview.code}</span>
        </span>
      </div>
      <Button className="h-9" onClick={() => void copy('link', url)}>
        {copied === 'link' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {copied === 'link' ? m.growth_invite_copied() : m.growth_invite_copy()}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-9" aria-label={m.growth_invite_more()}><MoreHorizontal aria-hidden="true" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-48 p-1">
          <DropdownMenuItem className="h-8 gap-2 rounded-sm px-2 text-sm" onSelect={() => setConfirmRotate(true)}>
            <RefreshCw aria-hidden="true" />{m.growth_invite_rotate()}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </div>
    <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
      <span className="text-xs text-muted-foreground">{m.growth_invite_code_label()}</span>
      <span className="font-mono text-sm font-medium tracking-[0.18em] text-foreground tabular-nums">{groupCode(overview.code)}</span>
      <Button variant="outline" size="sm" onClick={() => void copy('code', overview.code)}>
        {copied === 'code' ? <Check aria-hidden="true" /> : <Copy aria-hidden="true" />}
        {copied === 'code' ? m.growth_invite_copied() : m.growth_invite_copy_code()}
      </Button>
    </div>
    {policy.enabled
      ? <dl className="m-0 grid gap-x-6 gap-y-1.5 text-xs leading-5 sm:grid-cols-[auto_minmax(0,1fr)]">
        <dt className="text-muted-foreground">{m.growth_invite_you_get()}</dt>
        <dd className="m-0 text-foreground-secondary">{formatReward(policy.inviterReward, locale, m)}</dd>
        <dt className="text-muted-foreground">{m.growth_invite_friend_gets()}</dt>
        <dd className="m-0 text-foreground-secondary">{formatReward(policy.inviteeReward, locale, m)}</dd>
        <dt className="text-muted-foreground">{m.growth_invite_when()}</dt>
        <dd className="m-0 text-foreground-secondary">
          {policy.rewardTrigger === 'phone_verified' ? m.growth_trigger_phone_verified() : m.growth_trigger_registration()}
          {' · '}
          {policy.rewardValidDays === null ? m.growth_validity_forever() : m.growth_validity_days({ days: policy.rewardValidDays })}
        </dd>
      </dl>
      : <p role="status" className="m-0 rounded-md bg-muted px-3 py-2 text-xs text-foreground-secondary">{m.growth_invite_paused()}</p>}
    {/* Said where the numbers are, so "you get 10 image generations" is never read as a gift. */}
    {policy.enabled ? <p className="m-0 rounded-md bg-muted px-3 py-2 text-xs leading-5 text-foreground-secondary">{m.growth_invite_disclaimer()}</p> : null}

    <AlertDialog open={confirmRotate} onOpenChange={open => { if (!rotate.isPending) setConfirmRotate(open) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.growth_invite_rotate_title()}</AlertDialogTitle>
          <AlertDialogDescription>{m.growth_invite_rotate_description()}</AlertDialogDescription>
        </AlertDialogHeader>
        {rotate.isError ? <p className="m-0 text-sm text-destructive">{getErrorMessage(rotate.error)}</p> : null}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={rotate.isPending}>{m.growth_cancel()}</AlertDialogCancel>
          <AlertDialogAction disabled={rotate.isPending} onClick={event => { event.preventDefault(); rotate.mutate() }}>
            {rotate.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.growth_invite_rotate_confirm()}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
}

function Stats({ overview }: { overview: AccountInviteOverview }) {
  const { messages: m, locale } = useI18n()
  const items = [
    { label: m.growth_stat_invited(), value: overview.stats.invited },
    { label: m.growth_stat_rewarded(), value: overview.stats.rewarded },
    { label: m.growth_stat_pending(), value: overview.stats.pending },
    { label: m.growth_stat_unrewarded(), value: overview.stats.unrewarded },
  ]
  // One row of numbers divided by hairlines: read across, never a grid of cards.
  return <dl className="m-0 grid grid-cols-4 border-y border-border max-sm:grid-cols-2">
    {items.map((item, index) => <div key={item.label} className={cn('grid gap-1 px-4 py-3 first:pl-0', index > 0 && 'border-l border-border max-sm:[&:nth-child(3)]:border-l-0 max-sm:[&:nth-child(3)]:pl-0', index > 1 && 'max-sm:border-t')}>
      <dt className="text-xs text-muted-foreground">{item.label}</dt>
      <dd className="m-0 text-base font-semibold tabular-nums text-foreground">{formatNumber(item.value, locale)}</dd>
    </div>)}
  </dl>
}

function RewardUsage({ overview }: { overview: AccountInviteOverview }) {
  const { messages: m, locale } = useI18n()
  const { granted, used, remaining } = overview.rewards
  return <section className="grid gap-3">
    <div className="flex items-baseline justify-between gap-3">
      <h2 className="m-0 text-sm font-semibold text-foreground">{m.growth_rewards_title()}</h2>
      <span className="text-xs text-muted-foreground">{m.growth_rewards_hint()}</span>
    </div>
    <div className="grid gap-x-8 gap-y-4 sm:grid-cols-3">
      {QUOTA_KINDS.map(kind => {
        const Icon = quotaKindIcon[kind]
        const percent = granted[kind] ? Math.min((used[kind] / granted[kind]) * 100, 100) : 0
        return <div key={kind} className="grid gap-2">
          <div className="flex items-center gap-2 text-xs text-foreground-secondary">
            <Icon aria-hidden="true" className="size-3.5 text-muted-foreground" />{quotaKindLabel(kind, m)}
          </div>
          <div className="flex items-baseline gap-1.5 tabular-nums">
            <span className="text-sm font-medium text-foreground">{formatQuotaAmount(kind, used[kind], locale)}</span>
            <span className="text-xs text-muted-foreground">{m.growth_rewards_of({ granted: formatQuotaAmount(kind, granted[kind], locale) })}</span>
          </div>
          <div className="h-1 overflow-hidden rounded-full bg-surface-container-highest">
            <div className={cn('h-full rounded-full', meterToneClassName(percent))} style={{ width: `${percent}%` }} />
          </div>
          <span className="text-micro text-muted-foreground tabular-nums">{m.growth_rewards_left({ amount: formatQuotaAmount(kind, remaining[kind], locale) })}</span>
        </div>
      })}
    </div>
  </section>
}

function InvitationList() {
  const { messages: m } = useI18n()
  const query = useInfiniteQuery({
    queryKey: growthKeys.invitations(),
    queryFn: ({ pageParam }) => listInvitations(pageParam),
    initialPageParam: undefined as string | undefined,
    getNextPageParam: page => page.nextCursor,
  })
  const items = query.data?.pages.flatMap(page => page.items) ?? []
  return <section className="grid gap-3">
    <h2 className="m-0 text-sm font-semibold text-foreground">{m.growth_invitations_title()}</h2>
    <div className="rounded-md border border-border">
      <div className="hidden grid-cols-[minmax(0,1.3fr)_7.5rem_minmax(0,1.6fr)_6rem] gap-4 border-b border-border px-4 py-2 text-xs text-muted-foreground md:grid">
        <span>{m.growth_invitations_user()}</span>
        <span>{m.growth_invitations_status()}</span>
        <span>{m.growth_invitations_reward()}</span>
        <span className="text-right">{m.growth_invitations_expiry()}</span>
      </div>
      {query.isPending ? <div className="grid gap-3 p-4">{[0, 1, 2].map(index => <Skeleton key={index} className="h-8 w-full" />)}</div> : null}
      {query.isError ? <p role="alert" className="m-0 p-4 text-sm text-destructive">{getErrorMessage(query.error)}</p> : null}
      {query.isSuccess && !items.length ? <div className="grid justify-items-center gap-1 px-4 py-10 text-center">
        <p className="m-0 text-sm text-foreground">{m.growth_invitations_empty()}</p>
        <p className="m-0 text-xs text-muted-foreground">{m.growth_invitations_empty_hint()}</p>
      </div> : null}
      <ul className="m-0 list-none p-0">
        {items.map(item => <InvitationRow key={item.id} item={item} />)}
      </ul>
    </div>
    {query.hasNextPage ? <Button variant="ghost" className="justify-self-center" disabled={query.isFetchingNextPage} onClick={() => void query.fetchNextPage()}>
      {query.isFetchingNextPage ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.growth_invitations_more()}
    </Button> : null}
  </section>
}

function InvitationRow({ item }: { item: AccountInvitation }) {
  const { messages: m, locale } = useI18n()
  const expired = item.reward?.expiresAt ? Date.parse(item.reward.expiresAt) <= Date.now() : false
  return <li className="grid gap-x-4 gap-y-2 border-b border-border px-4 py-3 last:border-b-0 md:grid-cols-[minmax(0,1.3fr)_7.5rem_minmax(0,1.6fr)_8.5rem] md:items-center">
    <div className="flex min-w-0 items-center gap-2.5">
      <span aria-hidden="true" className="size-6 shrink-0 rounded-full border border-border" style={{ backgroundColor: presenceColorForKey(item.invitee.userId) }} />
      <div className="grid min-w-0">
        <span className="truncate text-sm text-foreground">{item.invitee.name}</span>
        <span className="text-micro text-muted-foreground tabular-nums">
          {m.growth_invitations_joined({ date: formatDate(item.createdAt, locale) })}
          {item.channel === 'code' ? <> · {m.growth_invitations_via_code()}</> : null}
        </span>
      </div>
    </div>
    <StatusCell item={item} />
    <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
      {item.reward ? QUOTA_KINDS.filter(kind => item.reward!.granted[kind] > 0).map(kind => <RewardChip key={kind} kind={kind}
        granted={item.reward!.granted} remaining={item.reward!.remaining} />)
        : <span className="text-xs text-muted-foreground">—</span>}
    </div>
    <span className={cn('whitespace-nowrap text-xs tabular-nums md:text-right', expired ? 'text-muted-foreground line-through' : 'text-foreground-secondary')}>
      {item.reward ? item.reward.expiresAt ? formatDate(item.reward.expiresAt, locale) : m.growth_validity_forever() : '—'}
    </span>
  </li>
}

type InvitationTone = 'earned' | 'waiting' | 'neutral' | 'denied'

/** The invitation as this inviter experiences it: did it earn them anything, and if not, why. */
const describeInvitation = (item: AccountInvitation, m: ReturnType<typeof useI18n>['messages']): { label: string; reason?: string; tone: InvitationTone } => {
  switch (item.rewardStatus) {
    case 'pending': return { label: m.growth_status_pending(), tone: 'waiting' }
    case 'none': return { label: m.growth_status_recorded(), reason: m.growth_status_recorded_hint(), tone: 'neutral' }
    case 'rejected': return { label: m.growth_status_rejected(), ...(item.rejectReason === 'same_ip' ? { reason: m.growth_reject_same_ip() } : {}), tone: 'denied' }
    case 'rewarded':
      if (item.inviterSkipReason === 'limit_reached') return { label: m.growth_status_capped(), reason: m.growth_reject_limit(), tone: 'neutral' }
      if (item.inviterSkipReason === 'inviter_blocked') return { label: m.growth_status_rejected(), reason: m.growth_skip_blocked(), tone: 'denied' }
      return { label: m.growth_status_rewarded(), tone: 'earned' }
  }
}

const toneDotClassName: Record<InvitationTone, string> = {
  earned: 'bg-success',
  waiting: 'border border-foreground-quaternary',
  neutral: 'bg-foreground-quaternary',
  denied: 'bg-destructive',
}

function StatusCell({ item }: { item: AccountInvitation }) {
  const { messages: m } = useI18n()
  const { label, reason, tone } = describeInvitation(item, m)
  const content = <span className="flex items-center gap-2 text-xs text-foreground-secondary">
    <span aria-hidden="true" className={cn('size-1.5 rounded-full', toneDotClassName[tone])} />
    {label}
  </span>
  return reason ? <HoverTooltip label={reason}><span tabIndex={0} className="w-fit rounded-sm outline-none focus-visible:ring-2 focus-visible:ring-(--ring-soft)">{content}</span></HoverTooltip> : content
}

/** "图 3/10": how much of one kind of an invitation's reward has been spent. */
function RewardChip({ kind, granted, remaining }: { kind: QuotaKind; granted: QuotaReward; remaining: QuotaReward }) {
  const { messages: m, locale } = useI18n()
  const Icon = quotaKindIcon[kind]
  const used = granted[kind] - remaining[kind]
  return <span className="flex items-center gap-1 text-xs tabular-nums text-foreground-secondary" title={m.growth_reward_chip_title({ kind: quotaKindLabel(kind, m) })}>
    <Icon aria-hidden="true" className="size-3.5 text-muted-foreground" />
    <span><span className="text-foreground">{formatQuotaAmount(kind, used, locale)}</span><span className="text-muted-foreground">/{formatQuotaAmount(kind, granted[kind], locale)}</span></span>
  </span>
}

function OverviewSkeleton() {
  return <div role="status" aria-busy="true" className="grid gap-6">
    <div className="flex gap-2"><Skeleton className="h-9 flex-1" /><Skeleton className="h-9 w-28" /></div>
    <Skeleton className="h-16 w-full" />
    <div className="grid grid-cols-3 gap-8">{[0, 1, 2].map(index => <Skeleton key={index} className="h-14" />)}</div>
  </div>
}
