import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { MarketPolicySchema, type MarketPolicy } from '@mina/contracts/modules/market'
import { Loader2, Plus, RotateCcw, X } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Switch } from '@mina/ui/components/switch'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'

import { useI18n } from '../../../../app/i18n-provider'
import { NumberStepper } from '../../../../components/form/NumberStepper'
import { PresetNumberField } from '../../../../components/form/PresetNumberField'
import { SettingsRow, SettingsSection } from '../../../../components/settings/settings-rows'
import { getErrorMessage } from '../../../../lib/http'
import type { WebMessages } from '../../../../lib/i18n-messages'
import { accountKeys } from '../../../account/api/account-keys'
import { AdminPageShell } from '../../../admin/components/AdminPageShell'
import { getMarketPolicy, saveMarketPolicy } from '../../api/market.client'
import { marketKeys } from '../../api/market-keys'
import { useIsAdmin } from '../../hooks/use-market'

const RECOMMENDED_STEPS = [0, 10, 30, 50, 100, 200, 500]
const segment = 'h-7 flex-1 px-3 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground'

/** The market's rules, grouped as the seller meets them; every number offers common choices first. */
export function AdminMarketSettingsPage() {
  const { messages: m } = useI18n()
  const admin = useIsAdmin()
  const queryClient = useQueryClient()
  const view = useQuery({ queryKey: marketKeys.policy(), queryFn: getMarketPolicy, enabled: admin })
  const [config, setConfig] = useState<MarketPolicy>()
  useEffect(() => { if (view.data) setConfig(view.data.config) }, [view.data])
  const save = useMutation({
    mutationFn: () => saveMarketPolicy(config!, view.data!.revision),
    onSuccess: async next => {
      queryClient.setQueryData(marketKeys.policy(), next)
      await Promise.all([queryClient.invalidateQueries({ queryKey: accountKeys.aiPlatform() }), queryClient.invalidateQueries({ queryKey: marketKeys.access() })])
      toast.success(m.admin_market_settings_saved())
    },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const set = (patch: Partial<MarketPolicy>) => setConfig(current => current ? { ...current, ...patch } : current)
  const valid = config ? MarketPolicySchema.safeParse(config).success : false
  const dirty = Boolean(config && view.data && JSON.stringify(config) !== JSON.stringify(view.data.config))
  return <AdminPageShell access="operate" title={m.admin_market_settings_title()} description={m.admin_market_settings_description()}>
    {view.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(view.error)}</p> : null}
    {config ? <div className="grid max-w-3xl gap-6 pb-16">
      <SettingsSection title={m.admin_market_section_market()} description={m.admin_market_section_market_hint()}>
        <SettingsRow label={m.admin_market_enabled()} description={m.admin_market_enabled_hint()} inlineControl>
          <Switch aria-label={m.admin_market_enabled()} checked={config.enabled} onCheckedChange={enabled => set({ enabled })} />
        </SettingsRow>
        <SettingsRow label={m.admin_market_eligibility()} description={m.admin_market_eligibility_hint()}>
          <ToggleGroup type="single" size="sm" value={config.listingEligibility} onValueChange={value => { if (value) set({ listingEligibility: value as MarketPolicy['listingEligibility'] }) }} className="w-full gap-0.5 rounded-md bg-muted p-0.5">
            <ToggleGroupItem value="members" className={segment}>{m.admin_market_eligibility_members()}</ToggleGroupItem>
            <ToggleGroupItem value="all" className={segment}>{m.admin_market_eligibility_all()}</ToggleGroupItem>
          </ToggleGroup>
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={m.admin_market_section_price()} description={m.admin_market_section_price_hint()}>
        <SettingsRow label={m.admin_market_price_min()}><NumberStepper ariaLabel={m.admin_market_price_min()} min={0} max={config.priceMax} value={config.priceMin} suffix={m.market_credits_unit()} onChange={value => set({ priceMin: value ?? 0 })} /></SettingsRow>
        <SettingsRow label={m.admin_market_price_max()}><NumberStepper ariaLabel={m.admin_market_price_max()} min={config.priceMin} max={1_000_000} value={config.priceMax} suffix={m.market_credits_unit()} onChange={value => set({ priceMax: value ?? config.priceMin })} /></SettingsRow>
        <SettingsRow label={m.admin_market_price_steps()} description={m.admin_market_price_steps_hint()} stacked>
          <PriceSteps steps={config.priceSteps} min={config.priceMin} max={config.priceMax} onChange={priceSteps => set({ priceSteps })} />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={m.admin_market_section_commission()} description={m.admin_market_section_commission_hint()}>
        <SettingsRow label={m.admin_market_commission()} description={m.admin_market_commission_hint()}>
          <div className="grid justify-items-end gap-1.5">
            <PresetNumberField ariaLabel={m.admin_market_commission()} value={config.commissionBps / 100} min={0} max={90} suffix="%"
              presets={[10, 15, 20, 30].map(value => ({ value, label: `${value}%` }))} onChange={value => set({ commissionBps: Math.round((value ?? 0) * 100) })} />
            <span className="text-xs text-muted-foreground tabular-nums">{commissionExample(config.commissionBps, m)}</span>
          </div>
        </SettingsRow>
        <SettingsRow label={m.admin_market_settlement_days()} description={m.admin_market_settlement_days_hint()}>
          <PresetNumberField ariaLabel={m.admin_market_settlement_days()} value={config.settlementDays} min={0} max={90} suffix={m.admin_market_days()}
            presets={[0, 3, 7, 14].map(value => ({ value, label: value ? m.admin_market_days_count({ count: value }) : m.admin_market_immediately() }))} onChange={value => set({ settlementDays: value ?? 0 })} />
        </SettingsRow>
      </SettingsSection>

      <SettingsSection title={m.admin_market_section_trial()} description={m.admin_market_section_trial_hint()}>
        <SettingsRow label={m.admin_market_trial_turns()} description={m.admin_market_trial_turns_hint()}>
          <PresetNumberField ariaLabel={m.admin_market_trial_turns()} value={config.trialTurnLimit} min={0} max={100}
            presets={[0, 5, 10, 20].map(value => ({ value, label: value ? String(value) : m.admin_market_trial_off() }))} onChange={value => set({ trialTurnLimit: value ?? 0 })} />
        </SettingsRow>
        <SettingsRow label={m.admin_market_trial_retention()} description={m.admin_market_trial_retention_hint()}>
          <PresetNumberField ariaLabel={m.admin_market_trial_retention()} value={config.trialRetentionDays} min={1} max={90} suffix={m.admin_market_days()}
            presets={[3, 7, 14, 30].map(value => ({ value, label: m.admin_market_days_count({ count: value }) }))} onChange={value => set({ trialRetentionDays: value ?? 7 })} />
        </SettingsRow>
      </SettingsSection>

      <div className="sticky bottom-0 flex items-center justify-end gap-2 border-t border-border bg-surface-container-lowest py-3">
        {!valid ? <span className="mr-auto text-xs text-warning">{m.admin_market_settings_invalid()}</span>
          : dirty ? <span className="mr-auto flex items-center gap-1.5 text-xs text-muted-foreground"><span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />{m.admin_market_unsaved()}</span> : null}
        <Button variant="ghost" disabled={!dirty} onClick={() => setConfig(view.data!.config)}>{m.admin_market_reset()}</Button>
        <Button disabled={!dirty || !valid || save.isPending} onClick={() => save.mutate()}>{save.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.admin_market_save()}</Button>
      </div>
    </div> : null}
  </AdminPageShell>
}

/** "On a 200-credit sale the platform keeps 40, the seller 160": the rate as a sale reads it. */
const commissionExample = (bps: number, m: WebMessages): string => {
  const price = 200
  const commission = Math.round(price * bps / 100) / 100
  return m.admin_market_commission_example({ price, commission, income: Math.round((price - commission) * 100) / 100 })
}

/** The price presets sellers pick from: chips to remove, one field to add, and the recommended set in one click. */
function PriceSteps({ steps, min, max, onChange }: { steps: number[]; min: number; max: number; onChange(steps: number[]): void }) {
  const { messages: m } = useI18n()
  const [next, setNext] = useState<number | undefined>()
  const sorted = [...steps].sort((a, b) => a - b)
  const canAdd = next !== undefined && !sorted.includes(next) && sorted.length < 12
  return <div className="grid gap-3">
    <div className="flex flex-wrap gap-1.5">
      {sorted.map(step => <span key={step} className="inline-flex h-7 items-center gap-1 rounded-md bg-muted pr-1 pl-2.5 text-caption text-foreground tabular-nums">
        {step === 0 ? m.market_price_free() : step}
        <button type="button" aria-label={m.admin_market_price_step_remove({ price: step })} onClick={() => onChange(sorted.filter(value => value !== step))}
          className="grid size-5 place-items-center rounded-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none">
          <X aria-hidden="true" className="size-3" />
        </button>
      </span>)}
      {!sorted.length ? <span className="text-xs text-muted-foreground">{m.admin_market_price_steps_empty()}</span> : null}
    </div>
    <div className="flex flex-wrap items-center gap-2">
      <NumberStepper ariaLabel={m.admin_market_price_step_add()} className="w-36" min={min} max={max} value={next} allowEmpty suffix={m.market_credits_unit()} onChange={setNext} />
      <Button size="sm" variant="outline" disabled={!canAdd} onClick={() => { if (next !== undefined) { onChange([...sorted, next]); setNext(undefined) } }}><Plus aria-hidden="true" />{m.admin_market_price_step_add()}</Button>
      <Button size="sm" variant="ghost" className="ml-auto text-muted-foreground" onClick={() => onChange(RECOMMENDED_STEPS.filter(value => value >= min && value <= max))}><RotateCcw aria-hidden="true" />{m.admin_market_price_steps_recommended()}</Button>
    </div>
  </div>
}
