import { MEMBERSHIP_PLAN_BOUNDS, type MembershipPlanInput } from '@mina/contracts/modules/growth'
import { Plus, Trash2 } from 'lucide-react'

import { Button } from '@mina/ui/components/button'
import { Switch } from '@mina/ui/components/switch'

import { useI18n } from '../../../app/i18n-provider'
import { NumberStepper } from '../../../components/form/NumberStepper'
import { toMajor, toMinor } from '../../payments/domain/money'
import { formatPlanDuration } from '../domain/membership-format'

/** A month, a quarter, a year: what a new plan starts as, in that order. */
const DURATION_PRESETS = [30, 90, 365, 7, 180]
const DEFAULT_PRICE_PER_DAY_MINOR = 100

const nextDuration = (plans: readonly MembershipPlanInput[]) =>
  DURATION_PRESETS.find(days => !plans.some(plan => plan.durationDays === days))
  ?? Math.max(0, ...plans.map(plan => plan.durationDays)) + 1

/**
 * What a tier sells for. Durations and prices are typed directly; a new plan starts as the next
 * of month / quarter / year, priced from the plans already there, so most edits are one number.
 */
export function TierPlansEditor({ plans, onChange }: { plans: MembershipPlanInput[]; onChange(plans: MembershipPlanInput[]): void }) {
  const { messages: m } = useI18n()
  const patch = (index: number, next: Partial<MembershipPlanInput>) => onChange(plans.map((plan, at) => at === index ? { ...plan, ...next } : plan))
  const add = () => {
    const durationDays = nextDuration(plans)
    const reference = plans.find(plan => plan.enabled) ?? plans[0]
    const perDay = reference ? reference.priceMinor / reference.durationDays : DEFAULT_PRICE_PER_DAY_MINOR
    onChange([...plans, { durationDays, priceMinor: Math.max(100, Math.round(perDay * durationDays / 100) * 100), listPriceMinor: null, creditPrice: null, enabled: true }])
  }
  const duplicated = new Set(plans.map(plan => plan.durationDays).filter((days, index, all) => all.indexOf(days) !== index))

  return <div className="grid gap-2">
    {plans.length ? <div className="grid gap-1.5" role="list" aria-label={m.membership_admin_plans_title()}>
      <div aria-hidden="true" className="grid grid-cols-[8rem_9rem_9rem_9rem_3rem_2rem] items-center gap-3 px-1 text-micro text-muted-foreground max-md:hidden">
        <span>{m.membership_admin_plan_duration()}</span><span>{m.membership_admin_plan_price()}</span><span>{m.membership_admin_plan_list_price()}</span><span>{m.membership_admin_plan_credit_price()}</span><span>{m.membership_admin_plan_on_sale()}</span><span className="w-7" />
      </div>
      {plans.map((plan, index) => <div role="listitem" key={plan.id ?? `new-${index}`}
        className="grid grid-cols-[8rem_9rem_9rem_9rem_3rem_2rem] items-center gap-3 rounded-md px-1 max-md:grid-cols-2 max-md:border max-md:border-border max-md:p-2">
        <div className="grid gap-0.5">
          <NumberStepper ariaLabel={m.membership_admin_plan_duration()} min={MEMBERSHIP_PLAN_BOUNDS.days.min} max={MEMBERSHIP_PLAN_BOUNDS.days.max} largeStep={30}
            suffix={m.growth_unit_days()} value={plan.durationDays} onChange={value => patch(index, { durationDays: value ?? 1 })} />
          <span className={duplicated.has(plan.durationDays) ? 'px-1 text-micro text-destructive' : 'px-1 text-micro text-muted-foreground'}>
            {duplicated.has(plan.durationDays) ? m.membership_admin_plan_duplicate() : formatPlanDuration(plan.durationDays, m)}
          </span>
        </div>
        <NumberStepper ariaLabel={m.membership_admin_plan_price()} min={MEMBERSHIP_PLAN_BOUNDS.price.min / 100} max={MEMBERSHIP_PLAN_BOUNDS.price.max / 100} precision={2} step={1} largeStep={10}
          suffix={m.membership_admin_currency_unit()} value={toMajor(plan.priceMinor)} onChange={value => patch(index, { priceMinor: toMinor(value) ?? MEMBERSHIP_PLAN_BOUNDS.price.min })}
          className="self-start" />
        <NumberStepper ariaLabel={m.membership_admin_plan_list_price()} allowEmpty placeholder={m.membership_admin_plan_list_price_none()} min={MEMBERSHIP_PLAN_BOUNDS.price.min / 100}
          max={MEMBERSHIP_PLAN_BOUNDS.price.max / 100} precision={2} step={1} largeStep={10} suffix={m.membership_admin_currency_unit()}
          value={toMajor(plan.listPriceMinor)} onChange={value => patch(index, { listPriceMinor: toMinor(value) ?? null })} className="self-start" />
        <NumberStepper ariaLabel={m.membership_admin_plan_credit_price()} allowEmpty placeholder={m.membership_admin_plan_credit_price_none()} min={1} max={10_000_000}
          step={10} largeStep={100} suffix={m.market_credits_unit()} value={plan.creditPrice ?? undefined} onChange={value => patch(index, { creditPrice: value ?? null })} className="self-start" />
        <span className="flex h-8 items-center self-start">
          <Switch checked={plan.enabled} aria-label={m.membership_admin_plan_on_sale()} onCheckedChange={enabled => patch(index, { enabled })} />
        </span>
        <Button type="button" variant="ghost" size="icon-sm" className="self-start" aria-label={m.membership_admin_plan_remove()}
          onClick={() => onChange(plans.filter((_, at) => at !== index))}><Trash2 aria-hidden="true" /></Button>
      </div>)}
    </div> : <p className="m-0 rounded-md bg-muted px-3 py-2.5 text-xs leading-5 text-foreground-secondary">{m.membership_admin_plans_empty()}</p>}
    {plans.length < MEMBERSHIP_PLAN_BOUNDS.perTier ? <Button type="button" variant="ghost" size="sm" className="justify-self-start" onClick={add}>
      <Plus aria-hidden="true" />{m.membership_admin_plan_add({ duration: formatPlanDuration(nextDuration(plans), m) })}
    </Button> : null}
  </div>
}
