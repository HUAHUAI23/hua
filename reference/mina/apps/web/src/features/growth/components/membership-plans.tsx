import { useState } from 'react'
import { formatNumber } from '@mina/i18n'
import type { AccountMembershipCatalog, AccountMembershipPlan } from '@mina/contracts/modules/growth'
import { Link } from '@tanstack/react-router'
import { Check, HardDrive, Info } from 'lucide-react'

import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { formatMoney } from '../../payments/domain/money'
import { formatBytes } from '../../storage/domain/storage-domain'
import { useStorageUsage } from '../../storage/hooks/use-storage-queries'
import { formatOutcome, formatPerDay, formatPlanDuration, outcomeActionLabel } from '../domain/membership-format'
import { formatLimit, formatWindow, QUOTA_KINDS, quotaKindIcon, quotaKindLabel } from '../domain/quota-format'

type CatalogTier = AccountMembershipCatalog['tiers'][number]

/**
 * The tiers on sale. Each card leads with what the membership pays for — its benefits — then the
 * price for the chosen length, and only then the own-key allowance, so nobody reads the fee as
 * the price of model calls. A single tier on sale gets a wide card instead of a lonely column.
 */
export function MembershipPlans({ catalog, onBuy }: { catalog: AccountMembershipCatalog; onBuy(plan: AccountMembershipPlan, tier: CatalogTier): void }) {
  const { messages: m } = useI18n()
  if (!catalog.tiers.length) return null
  const wide = catalog.tiers.length === 1
  return <section id="membership-plans" aria-labelledby="membership-plans-title" className="grid scroll-mt-4 gap-4">
    <div className="grid gap-1">
      <h2 id="membership-plans-title" className="m-0 text-sm font-semibold text-foreground">{m.membership_plans_title()}</h2>
      <p className="m-0 text-xs leading-5 text-muted-foreground">{catalog.methods.length || catalog.credits?.enabled ? m.membership_plans_hint() : m.membership_plans_unavailable()}</p>
    </div>
    {/* Side by side, each card is two rows of one shared grid, so every card's benefits start on the same line. */}
    <div className={cn('grid gap-3', !wide && 'gap-y-0 sm:grid-cols-2 lg:grid-cols-3')}>
      {catalog.tiers.map(tier => <TierCard key={tier.id} tier={tier} wide={wide} purchasable={catalog.methods.length > 0} creditsEnabled={catalog.credits?.enabled === true} onBuy={plan => onBuy(plan, tier)} />)}
    </div>
    <p className="m-0 flex items-start gap-2 text-xs leading-5 text-muted-foreground">
      <Info aria-hidden="true" className="mt-0.5 size-3.5 shrink-0" />
      <span>{m.membership_fee_note()}{' '}
        <Link to="/account/ai-credentials" className="whitespace-nowrap text-foreground-secondary underline underline-offset-2 hover:text-foreground">{m.growth_membership_manage_keys()}</Link>
      </span>
    </p>
  </section>
}

function TierCard({ tier, wide, purchasable: payable, creditsEnabled, onBuy }: { tier: CatalogTier; wide: boolean; purchasable: boolean; creditsEnabled: boolean; onBuy(plan: AccountMembershipPlan): void }) {
  const { messages: m, locale } = useI18n()
  const [planId, setPlanId] = useState(() => tier.plans[0]?.id)
  const usage = useStorageUsage().data
  const plan = tier.plans.find(item => item.id === planId) ?? tier.plans[0]
  // A plan priced in credits can be bought with credits even when no payment method is set up.
  const purchasable = payable || Boolean(creditsEnabled && plan?.creditPrice)

  const header = <header className="grid gap-1">
      <div className="flex items-center gap-2">
        <h3 className="m-0 truncate text-base font-semibold tracking-tight text-foreground">{tier.name}</h3>
        {tier.current ? <Badge variant="outline" className="text-micro font-normal text-muted-foreground">{m.membership_plan_current()}</Badge> : null}
      </div>
      {tier.description ? <p className="m-0 text-xs leading-5 text-muted-foreground">{tier.description}</p> : null}
    </header>
  const details = <div className="grid content-start gap-5">
    <div className="grid gap-2">
      <span className="text-micro font-medium uppercase tracking-[0.14em] text-muted-foreground">{m.membership_plan_benefits()}</span>
      <ul className="m-0 grid list-none gap-1.5 p-0">
        {/* Space comes first: it is the one benefit every tier has, and the one people compare. */}
        <li className="flex items-start gap-2 text-caption leading-5 text-foreground">
          <HardDrive aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-foreground-secondary" />
          <span className="tabular-nums">{m.membership_plan_storage({ size: formatBytes(tier.storageQuotaBytes, locale) })}</span>
        </li>
        {tier.highlights.map(text => <li key={text} className="flex items-start gap-2 text-caption leading-5 text-foreground">
          <Check aria-hidden="true" className="mt-0.5 size-3.5 shrink-0 text-foreground-secondary" />{text}
        </li>)}
      </ul>
    </div>
    <div className="grid gap-2">
      <span className="text-micro font-medium uppercase tracking-[0.14em] text-muted-foreground">{m.membership_plan_allowance({ window: formatWindow(tier.limits.windowHours, m) })}</span>
      <ul className="m-0 flex list-none flex-wrap gap-x-4 gap-y-1.5 p-0 text-xs text-foreground-secondary">
        {QUOTA_KINDS.map(kind => {
          const Icon = quotaKindIcon[kind]
          const limit = kind === 'image' ? tier.limits.imageLimit : kind === 'video' ? tier.limits.videoLimit : tier.limits.tokenLimit
          return <li key={kind} className="flex items-center gap-1.5" title={quotaKindLabel(kind, m)}>
            <Icon aria-hidden="true" className="size-3.5 text-muted-foreground" />
            <span className="sr-only">{quotaKindLabel(kind, m)}</span>
            <span className="tabular-nums text-foreground">{formatLimit(kind, limit, locale, m)}</span>
          </li>
        })}
      </ul>
    </div>
  </div>

  const checkout = <div className="grid content-start gap-4">
    {plan ? <div className="grid gap-1">
      <div className="flex flex-wrap items-baseline gap-x-2 gap-y-1 tabular-nums">
        <span className="text-2xl font-semibold tracking-tight text-foreground">{formatMoney(plan.priceMinor, plan.currency, locale)}</span>
        <span className="text-xs text-muted-foreground">{m.membership_plan_per({ duration: formatPlanDuration(plan.durationDays, m) })}</span>
        {plan.listPriceMinor ? <span className="text-xs text-muted-foreground line-through">{formatMoney(plan.listPriceMinor, plan.currency, locale)}</span> : null}
      </div>
      <span className="text-xs text-muted-foreground tabular-nums">{formatPerDay(plan.priceMinor, plan.durationDays, plan.currency, locale, m)}</span>
      {creditsEnabled && plan.creditPrice ? <span className="text-xs text-foreground-secondary tabular-nums">{m.membership_plan_credit_price({ credits: formatNumber(plan.creditPrice, locale) })}</span> : null}
    </div> : null}
    {tier.plans.length > 1 ? <ToggleGroup type="single" size="sm" aria-label={m.membership_plan_duration()} value={plan?.id ?? ''}
      onValueChange={value => { if (value) setPlanId(value) }} className="w-full gap-0.5 rounded-md bg-muted p-0.5">
      {tier.plans.map(item => <ToggleGroupItem key={item.id} value={item.id}
        className="h-7 flex-1 px-2 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">
        {formatPlanDuration(item.durationDays, m)}
      </ToggleGroupItem>)}
    </ToggleGroup> : null}
    <div className="grid gap-2">
      <Button className="w-full" variant={tier.current ? 'outline' : 'default'} disabled={!purchasable || !plan?.outcome} onClick={() => plan && onBuy(plan)}>
        {outcomeActionLabel(plan?.outcome, m)}
      </Button>
      <p aria-live="polite" className="m-0 text-xs leading-5 text-muted-foreground">{plan?.outcome ? formatOutcome(plan.outcome, locale, m) : m.membership_plan_permanent_hint()}</p>
      {usage && !tier.current && usage.usedBytes > tier.storageQuotaBytes
        ? <p className="m-0 text-xs leading-5 text-warning">{m.membership_plan_storage_short({
          size: formatBytes(tier.storageQuotaBytes, locale), used: formatBytes(usage.usedBytes, locale) })}</p>
        : null}
    </div>
  </div>

  return <article className={cn('rounded-md border', tier.current ? 'border-input' : 'border-border',
    wide ? 'grid md:grid-cols-[minmax(0,1fr)_17rem]' : 'row-span-2 mb-3 grid grid-rows-subgrid gap-0')}>
    {wide ? <>
      <div className="grid content-start gap-5 p-6 max-md:p-5">{header}{details}</div>
      <div className="border-border p-6 max-md:border-t max-md:p-5 md:border-l">{checkout}</div>
    </> : <>
      <div className="grid content-start gap-5 p-5">{header}{checkout}</div>
      <div className="border-t border-border p-5">{details}</div>
    </>}
  </article>
}
