import { useState } from 'react'
import { useQuery } from '@tanstack/react-query'
import type { AccountMembership } from '@mina/contracts/modules/growth'
import { formatDate } from '@mina/i18n'

import { Accordion, AccordionContent, AccordionItem, AccordionTrigger } from '@mina/ui/components/accordion'
import { Button } from '@mina/ui/components/button'
import { Skeleton } from '@mina/ui/components/skeleton'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { usePublicAiPlatformSettings } from '../../account/hooks/use-ai-credentials'
import { AccountPageShell } from '../../account/components/account-page-shell'
import { getAccountMembership, getInviteOverview, getMembershipCatalog } from '../api/growth.client'
import { growthKeys } from '../api/growth-keys'
import { formatWindow } from '../domain/quota-format'
import { formatBytes } from '../../storage/domain/storage-domain'
import { useStorageUsage } from '../../storage/hooks/use-storage-queries'
import { MembershipCheckoutDialog, type CheckoutTarget } from './membership-checkout-dialog'
import { MembershipInviteBanner } from './membership-invite-banner'
import { PendingOrderNotice } from './membership-orders'
import { MembershipPass } from './membership-pass'
import { MembershipPlans } from './membership-plans'

/**
 * The membership page reads top to bottom as a member thinks: where I stand (the pass, with this
 * period's allowance on it), what I can buy, who I can bring along, and — folded away — how it is
 * counted. Order history has its own page; only an order still waiting for payment shows here.
 */
export function MembershipPanel() {
  const { messages: m } = useI18n()
  const platform = usePublicAiPlatformSettings()
  const open = platform.data?.growthEnabled === true
  // While growth is off the page asks the server nothing and says so.
  const query = useQuery({ queryKey: growthKeys.membership(), queryFn: getAccountMembership, refetchOnWindowFocus: true, enabled: open })
  const catalog = useQuery({ queryKey: growthKeys.catalog(), queryFn: getMembershipCatalog, enabled: open })
  const invites = useQuery({ queryKey: growthKeys.inviteOverview(), queryFn: getInviteOverview, enabled: open, staleTime: 60_000 })
  const [checkout, setCheckout] = useState<CheckoutTarget | undefined>(undefined)
  const hasPlans = Boolean(catalog.data?.tiers.length)
  const choosePlan = () => document.getElementById('membership-plans')?.scrollIntoView({ behavior: 'smooth', block: 'start' })
  return <AccountPageShell title={m.growth_membership_title()} contentClassName="max-w-4xl gap-8">
    {/* The pass names the page; a visible title and blurb above it would only say the same twice. */}
    <h1 className="sr-only">{m.growth_membership_title()}</h1>
    {platform.data && !open ? <GrowthClosed /> : null}
    {query.isPending && (open || platform.isPending) ? <MembershipSkeleton /> : null}
    {query.isError ? <div role="alert" className="flex flex-wrap items-center gap-3 rounded-md border border-destructive/20 px-4 py-3 text-sm text-destructive">
      {getErrorMessage(query.error)}<Button variant="outline" size="sm" onClick={() => void query.refetch()}>{m.settings_retry()}</Button>
    </div> : null}
    {open ? <PendingOrderNotice onResume={order => setCheckout({ kind: 'order', order })} /> : null}
    {query.data ? <MembershipPass membership={query.data} hasPlans={hasPlans} onChoose={choosePlan} /> : null}
    {catalog.data ? <MembershipPlans catalog={catalog.data} onBuy={(plan, tier) => setCheckout({ kind: 'plan', plan, tierName: tier.name })} /> : null}
    {open && query.data ? <MembershipInviteBanner /> : null}
    {query.data ? <MembershipQuestions membership={query.data} platformAi={platform.data?.creditBillingEnabled === true}
      inviteRewards={invites.data?.policy.enabled === true} /> : null}
    <MembershipCheckoutDialog target={checkout} methods={catalog.data?.methods ?? []} credits={catalog.data?.credits} onClose={() => setCheckout(undefined)} />
  </AccountPageShell>
}

/** How it is counted, as questions a member actually asks, folded until asked. */
function MembershipQuestions({ membership, platformAi, inviteRewards }: { membership: AccountMembership; platformAi: boolean; inviteRewards: boolean }) {
  const { messages: m, locale } = useI18n()
  const storage = useStorageUsage().data
  // Extra usage is worth explaining only while invitations earn it, or while some is left to spend.
  const bonus = Boolean(membership.tier) && (inviteRewards || membership.meters.some(meter => meter.bonusRemaining > 0))
  const items = [
    { id: 'includes', question: m.membership_faq_includes_q(), answer: m.membership_faq_includes_a() },
    ...(membership.tier ? [{ id: 'window', question: m.membership_faq_window_q(),
      answer: `${m.growth_rule_window({ window: formatWindow(membership.tier.windowHours, m) })}${m.growth_rule_refund()}` }] : []),
    { id: 'change', question: m.membership_faq_change_q(), answer: m.membership_rule_purchase() },
    ...(storage ? [{ id: 'storage', question: m.membership_faq_storage_q(), answer: storage.overageGraceDays
      ? m.membership_faq_storage_a({ size: formatBytes(storage.baseQuotaBytes, locale), days: storage.overageGraceDays, trashDays: storage.overageRestoreDays ?? storage.graceDays })
      : m.membership_faq_storage_a_no_cleanup({ size: formatBytes(storage.baseQuotaBytes, locale) }) }] : []),
    ...(bonus ? [{ id: 'bonus', question: m.membership_faq_bonus_q(), answer: membership.bonusExpiresAt
      ? m.growth_rule_bonus_expiring({ date: formatDate(membership.bonusExpiresAt, locale) }) : m.growth_rule_bonus() }] : []),
    ...(platformAi ? [{ id: 'platform', question: m.membership_faq_platform_q(), answer: m.growth_rule_byok_only() }] : []),
  ]
  return <section aria-labelledby="membership-faq-title" className="grid gap-2">
    <h2 id="membership-faq-title" className="m-0 text-sm font-semibold text-foreground">{m.membership_faq_title()}</h2>
    <Accordion type="multiple" className="border-y border-border">
      {items.map(item => <AccordionItem key={item.id} value={item.id} className="border-border">
        <AccordionTrigger className="py-3 text-sm font-normal text-foreground hover:no-underline">{item.question}</AccordionTrigger>
        <AccordionContent className="pb-3.5 text-xs leading-5 text-muted-foreground">{item.answer}</AccordionContent>
      </AccordionItem>)}
    </Accordion>
  </section>
}

function MembershipSkeleton() {
  return <div role="status" aria-busy="true" className="grid rounded-md border border-border md:grid-cols-[minmax(0,1fr)_13.5rem]">
    <div className="grid gap-3 px-6 py-5"><Skeleton className="h-3 w-28" /><Skeleton className="h-6 w-36" /><Skeleton className="h-16 w-full" /></div>
    <div className="grid content-between gap-4 border-border px-6 py-5 md:border-l md:border-dashed"><Skeleton className="h-10 w-24" /><Skeleton className="h-8 w-full" /></div>
  </div>
}

/** What a member sees when growth is switched off and they reach this page by link. */
export function GrowthClosed() {
  const { messages: m } = useI18n()
  return <div role="status" className="grid justify-items-start gap-1 rounded-md border border-border px-5 py-6">
    <p className="m-0 text-sm font-medium text-foreground">{m.growth_closed_title()}</p>
    <p className="m-0 text-xs leading-5 text-muted-foreground">{m.growth_closed_description()}</p>
  </div>
}
