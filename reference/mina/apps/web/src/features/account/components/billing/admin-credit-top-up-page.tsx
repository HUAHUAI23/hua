import { useEffect, useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { CreditTopUpConfigSchema, type CreditTopUpConfig, type CreditTopUpPack } from '@mina/contracts/modules/billing'
import { formatNumber } from '@mina/i18n'
import { Loader2, Plus, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Switch } from '@mina/ui/components/switch'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../../app/i18n-provider'
import { NumberStepper } from '../../../../components/form/NumberStepper'
import { SettingsRow, SettingsSection } from '../../../../components/settings/settings-rows'
import { getErrorMessage } from '../../../../lib/http'
import { AdminPageShell } from '../../../admin/components/AdminPageShell'
import { useAdminAccess } from '../../../admin/hooks/use-admin-access'
import { creditTopUpKeys, getCreditTopUpConfig, saveCreditTopUpConfig } from '../../api/credit-top-up.client'
import { byPrice, creditsPerYuan, nextPack, packTotal, worseValuePacks } from '../../domain/credit-top-up-packs'
import { PackOption } from './credit-top-up-dialog'

/** One grid for the header and every row, so the columns line up. */
const columns = 'grid grid-cols-[minmax(7rem,9rem)_minmax(7rem,9rem)_minmax(6.5rem,8rem)_minmax(0,1fr)_2rem] items-center gap-3'

/**
 * The credit packs people can buy. Packs read as a table — price, credits, bonus — with what each
 * works out to per yuan beside it, and the cards buyers will see next to the table.
 */
export function AdminCreditTopUpPage() {
  const { messages: m, locale } = useI18n()
  const operate = useAdminAccess().operate
  const queryClient = useQueryClient()
  const view = useQuery({ queryKey: creditTopUpKeys.config(), queryFn: getCreditTopUpConfig, enabled: operate })
  const [config, setConfig] = useState<CreditTopUpConfig>()
  useEffect(() => { if (view.data) setConfig(view.data.config) }, [view.data])
  const save = useMutation({
    // Buyers compare packs cheapest first, so they are stored that way; rows never jump while editing.
    mutationFn: () => saveCreditTopUpConfig({ ...config!, packs: byPrice(config!.packs) }, view.data!.revision),
    onSuccess: next => { queryClient.setQueryData(creditTopUpKeys.config(), next); toast.success(m.admin_market_settings_saved()) },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const valid = config ? CreditTopUpConfigSchema.safeParse(config).success : false
  const dirty = Boolean(config && view.data && JSON.stringify(config) !== JSON.stringify(view.data.config))
  const setPack = (id: string, patch: Partial<CreditTopUpPack>) =>
    setConfig(current => current ? { ...current, packs: current.packs.map(pack => pack.id === id ? { ...pack, ...patch } : pack) } : current)
  const worse = config ? worseValuePacks(config.packs) : new Set<string>()
  const preview = config ? byPrice(config.packs) : []

  return <AdminPageShell access="operate" title={m.admin_credit_top_up_title()} description={m.admin_credit_top_up_description()}>
    {view.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(view.error)}</p> : null}
    {config ? <div className="grid max-w-5xl gap-8 pb-4">
      <SettingsSection title={m.admin_credit_top_up_title()} description={m.admin_credit_top_up_description()} className="max-w-3xl">
        <SettingsRow label={m.admin_credit_top_up_enabled()} description={m.admin_credit_top_up_enabled_hint()} inlineControl>
          <Switch aria-label={m.admin_credit_top_up_enabled()} checked={config.enabled} onCheckedChange={enabled => setConfig({ ...config, enabled })} />
        </SettingsRow>
      </SettingsSection>

      <div className="grid gap-8 lg:grid-cols-[minmax(0,1fr)_17rem] lg:items-start">
        <SettingsSection title={m.admin_credit_top_up_packs()} description={m.admin_credit_top_up_hint()}
          action={<Button size="sm" variant="ghost" onClick={() => setConfig({ ...config, packs: view.data!.defaults.packs })}>{m.admin_credit_top_up_defaults()}</Button>}>
          <div className="overflow-x-auto">
            <div className="min-w-[36rem]">
              <div className={cn(columns, 'border-b border-border px-4 py-2 text-xs text-muted-foreground')}>
                <span>{m.admin_credit_top_up_price()}</span>
                <span>{m.admin_credit_top_up_credits()}</span>
                <span>{m.admin_credit_top_up_bonus()}</span>
                <span>{m.admin_credit_top_up_works_out()}</span>
                <span className="sr-only">{m.admin_credit_top_up_remove()}</span>
              </div>
              {config.packs.map((pack, index) => {
                const flagged = worse.has(pack.id)
                const label = m.admin_credit_top_up_pack({ index: index + 1 })
                return <div key={pack.id} role="group" aria-label={label} className={cn(columns, 'border-b border-border px-4 py-2.5 last:border-b-0')}>
                  <NumberStepper ariaLabel={`${label} ${m.admin_credit_top_up_price()}`} className="w-full" min={1} max={100000} suffix={m.admin_credit_top_up_yuan()}
                    value={pack.amountMinor / 100} onChange={value => setPack(pack.id, { amountMinor: Math.round((value ?? 1) * 100) })} />
                  <NumberStepper ariaLabel={`${label} ${m.admin_credit_top_up_credits()}`} className="w-full" min={1} max={10000000} step={10}
                    value={pack.credits} onChange={value => setPack(pack.id, { credits: value ?? 1 })} />
                  <NumberStepper ariaLabel={`${label} ${m.admin_credit_top_up_bonus()}`} className="w-full" min={0} max={10000000} step={5}
                    value={pack.bonusCredits} onChange={value => setPack(pack.id, { bonusCredits: value ?? 0 })} />
                  <span className="grid min-w-0 gap-0.5 text-sm tabular-nums">
                    <span className="truncate text-foreground">{m.admin_credit_top_up_total({ credits: formatNumber(packTotal(pack), locale) })}</span>
                    <span className={cn('truncate text-xs', flagged ? 'text-warning' : 'text-muted-foreground')}>
                      {m.admin_credit_top_up_per_yuan({ credits: formatNumber(Math.round(creditsPerYuan(pack) * 10) / 10, locale) })}
                    </span>
                    {flagged ? <span className="text-xs leading-4 text-warning">{m.admin_credit_top_up_worse_value()}</span> : null}
                  </span>
                  <Button size="icon-sm" variant="ghost" className="text-muted-foreground hover:text-foreground" aria-label={`${m.admin_credit_top_up_remove()} ${label}`}
                    onClick={() => setConfig({ ...config, packs: config.packs.filter(item => item.id !== pack.id) })}><Trash2 aria-hidden="true" /></Button>
                </div>
              })}
              {!config.packs.length ? <p className="m-0 px-4 py-6 text-center text-sm text-muted-foreground">{m.admin_credit_top_up_empty()}</p> : null}
              <div className="border-t border-border px-2 py-1.5">
                <Button size="sm" variant="ghost" className="text-muted-foreground hover:text-foreground" disabled={config.packs.length >= 8}
                  onClick={() => setConfig({ ...config, packs: [...config.packs, nextPack(config.packs, `pack-${crypto.randomUUID().slice(0, 8)}`)] })}>
                  <Plus aria-hidden="true" />{m.admin_credit_top_up_add()}
                </Button>
              </div>
            </div>
          </div>
        </SettingsSection>

        {/* The cards buyers choose from, as the top-up dialog draws them; looked at, not clicked. */}
        <aside aria-labelledby="credit-top-up-preview" className="grid content-start gap-3">
          <div className="grid gap-1">
            <h2 id="credit-top-up-preview" className="m-0 text-sm font-semibold text-foreground">{m.admin_credit_top_up_preview()}</h2>
            <p className="m-0 text-xs leading-5 text-muted-foreground">{m.admin_credit_top_up_preview_hint()}</p>
          </div>
          {preview.length
            ? <div inert className="grid grid-cols-2 gap-2 rounded-md border border-border bg-background p-3">
                {preview.map(pack => <PackOption key={pack.id} pack={pack} selected={false} onSelect={() => {}} />)}
              </div>
            : <p className="m-0 rounded-md bg-muted px-4 py-3 text-xs text-muted-foreground">{m.admin_credit_top_up_empty()}</p>}
          {!config.enabled ? <p className="m-0 text-xs leading-5 text-warning">{m.admin_credit_top_up_preview_off()}</p> : null}
        </aside>
      </div>

      <div className="sticky bottom-0 flex items-center justify-end gap-2 border-t border-border bg-surface-container-lowest py-3">
        {!valid ? <span className="mr-auto text-xs text-warning">{m.admin_market_settings_invalid()}</span>
          : dirty ? <span className="mr-auto flex items-center gap-1.5 text-xs text-muted-foreground"><span aria-hidden="true" className="size-1.5 rounded-full bg-warning" />{m.admin_market_unsaved()}</span> : null}
        <Button variant="ghost" disabled={!dirty} onClick={() => setConfig(view.data!.config)}>{m.admin_market_reset()}</Button>
        <Button disabled={!dirty || !valid || save.isPending} onClick={() => save.mutate()}>{save.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.admin_market_save()}</Button>
      </div>
    </div> : null}
  </AdminPageShell>
}
