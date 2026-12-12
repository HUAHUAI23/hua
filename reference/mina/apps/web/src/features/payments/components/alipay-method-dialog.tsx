import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { PAYMENT_QR_MINUTES, type PaymentEnvironment, type PaymentMethodView } from '@mina/contracts/modules/payments'
import { ChevronDown, Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'
import { ToggleGroup, ToggleGroupItem } from '@mina/ui/components/toggle-group'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { NumberStepper } from '../../../components/form/NumberStepper'
import { ConnectionField } from '../../../components/settings/connection-fields'
import { getErrorMessage } from '../../../lib/http'
import { createPaymentMethod, updatePaymentMethod } from '../api/payments.client'
import { paymentKeys } from '../api/payments-keys'

const QR_PRESETS = [5, 15, 30]
const ALIPAY_NOTIFY_PATH = '/api/payments/notify/alipay'

/** A notification address can be filled in only where Alipay can reach it; a local one would never be called. */
const defaultNotifyUrl = (): string => {
  const { origin, hostname } = window.location
  return /^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname) ? '' : `${origin}${ALIPAY_NOTIFY_PATH}`
}

const keyClassName = 'field-sizing-fixed h-20 resize-none font-mono text-xs leading-5'

/**
 * Alipay face-to-face payment. The three things every merchant has to hand — App ID and the two
 * keys — are in the open; the notification address, seller id and code validity sit under Advanced
 * with working defaults. Saved keys are never shown again: an empty key field keeps the saved one.
 */
export function AlipayMethodDialog({ method, open, onClose }: { method: Extract<PaymentMethodView, { provider: 'alipay' }> | undefined; open: boolean; onClose(): void }) {
  const { messages: m } = useI18n()
  const queryClient = useQueryClient()
  const existing = method?.provider === 'alipay' ? method : undefined
  const [name, setName] = useState(existing?.name ?? m.payment_alipay_name())
  const [environment, setEnvironment] = useState<PaymentEnvironment>(existing?.environment ?? 'production')
  const [appId, setAppId] = useState(existing?.config.appId ?? '')
  const [privateKey, setPrivateKey] = useState('')
  const [alipayPublicKey, setAlipayPublicKey] = useState('')
  const [notifyUrl, setNotifyUrl] = useState(existing ? existing.config.notifyUrl ?? '' : defaultNotifyUrl())
  const [sellerId, setSellerId] = useState(existing && 'sellerId' in existing.config ? existing.config.sellerId ?? '' : '')
  const [qrMinutes, setQrMinutes] = useState(existing?.config.qrExpiresMinutes ?? PAYMENT_QR_MINUTES.default)
  const [advancedOpen, setAdvancedOpen] = useState(false)
  const keysSaved = Boolean(existing?.secrets.privateKey)

  const save = useMutation({
    mutationFn: () => {
      const payload = {
        provider: 'alipay' as const,
        name: name.trim(),
        environment,
        config: { appId: appId.trim(), sellerId: sellerId.trim(), notifyUrl: notifyUrl.trim(), qrExpiresMinutes: qrMinutes },
        secret: { privateKey: privateKey.trim(), alipayPublicKey: alipayPublicKey.trim() },
      }
      return existing ? updatePaymentMethod(existing.id, { method: payload, expectedRevision: existing.revision }) : createPaymentMethod(payload)
    },
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: paymentKeys.methods() })
      toast.success(existing ? m.settings_saved() : m.payment_method_created())
      onClose()
    },
  })
  const keysMissing = !keysSaved && (!privateKey.trim() || !alipayPublicKey.trim())
  const halfKeys = keysSaved && Boolean(privateKey.trim()) !== Boolean(alipayPublicKey.trim())
  const canSave = Boolean(name.trim() && /^\d{8,32}$/.test(appId.trim())) && !keysMissing && !halfKeys && !save.isPending
  const customized = Boolean(sellerId.trim()) || qrMinutes !== PAYMENT_QR_MINUTES.default || (notifyUrl.trim() !== '' && notifyUrl.trim() !== defaultNotifyUrl())
  const error = save.error ? getErrorMessage(save.error) : undefined

  return <Dialog open={open} onOpenChange={next => { if (!next && !save.isPending) onClose() }}>
    <DialogContent className="max-h-[90dvh] gap-0 overflow-y-auto rounded-md p-0 sm:max-w-[600px]" showCloseButton={!save.isPending} closeLabel={m.settings_cancel()}>
      <DialogHeader className="px-5 pt-5 pb-4">
        <DialogTitle className="text-base">{existing ? m.payment_alipay_edit_title() : m.payment_alipay_add_title()}</DialogTitle>
        <DialogDescription className="leading-6">{m.payment_alipay_dialog_hint()}</DialogDescription>
      </DialogHeader>
      <form onSubmit={event => { event.preventDefault(); if (canSave) save.mutate() }}>
        <fieldset disabled={save.isPending} className="grid min-w-0 gap-5 border-t border-border px-5 py-4">
          <div className="grid gap-1.5">
            <span className="text-sm font-medium">{m.payment_environment()}</span>
            <ToggleGroup type="single" size="sm" aria-label={m.payment_environment()} className="w-fit gap-0.5 rounded-md bg-muted p-0.5" value={environment}
              onValueChange={value => { if (value) setEnvironment(value as PaymentEnvironment) }}>
              {(['production', 'sandbox'] as const).map(value => <ToggleGroupItem key={value} value={value}
                className="h-7 px-3 text-xs font-normal text-muted-foreground data-[state=on]:bg-raised data-[state=on]:font-medium data-[state=on]:text-foreground">
                {value === 'production' ? m.payment_environment_production() : m.payment_environment_sandbox()}
              </ToggleGroupItem>)}
            </ToggleGroup>
            <span className="text-xs leading-5 text-muted-foreground">{environment === 'sandbox' ? m.payment_environment_sandbox_hint() : m.payment_environment_production_hint()}</span>
          </div>
          <div className="grid gap-5 sm:grid-cols-2">
            <ConnectionField label={m.payment_alipay_app_id()} hint={m.payment_alipay_app_id_hint()}>
              <Input className="h-8 font-mono" inputMode="numeric" required placeholder="2021000000000000" value={appId} onChange={event => setAppId(event.target.value.replace(/\s/g, ''))} />
            </ConnectionField>
            <ConnectionField label={m.payment_method_name()} hint={m.payment_method_name_hint()}>
              <Input className="h-8" required maxLength={40} value={name} onChange={event => setName(event.target.value)} />
            </ConnectionField>
          </div>
          <ConnectionField label={m.payment_alipay_private_key()} hint={keysSaved ? m.payment_alipay_key_keep() : m.payment_alipay_private_key_hint()}>
            <Textarea className={keyClassName} spellCheck={false} autoComplete="off" value={privateKey} onChange={event => setPrivateKey(event.target.value)}
              placeholder={keysSaved ? m.payment_alipay_key_saved({ preview: existing?.keyPreview ?? '' }) : 'MIIEvQIBADANBgkqhkiG9w0BAQEFAASC…'} />
          </ConnectionField>
          <ConnectionField label={m.payment_alipay_public_key()} hint={keysSaved ? m.payment_alipay_key_keep() : m.payment_alipay_public_key_hint()}>
            <Textarea className={keyClassName} spellCheck={false} autoComplete="off" value={alipayPublicKey} onChange={event => setAlipayPublicKey(event.target.value)}
              placeholder={keysSaved ? m.payment_alipay_key_saved({ preview: '' }) : 'MIIBIjANBgkqhkiG9w0BAQEFAAOCAQ8AMIIBCgKCAQEA…'} />
          </ConnectionField>
          {halfKeys ? <p className="-mt-2 mb-0 text-xs text-warning">{m.payment_alipay_keys_together()}</p> : null}

          <Collapsible open={advancedOpen} onOpenChange={setAdvancedOpen} className="border-t border-border pt-1">
            <CollapsibleTrigger asChild>
              <Button type="button" variant="ghost" className="h-8 w-full justify-start px-2 text-sm font-medium">
                {m.settings_advanced()}
                {customized && !advancedOpen ? <span className="text-xs font-normal text-muted-foreground">{m.payment_advanced_customized()}</span> : null}
                <ChevronDown aria-hidden className={cn('ml-auto size-4 text-muted-foreground transition-transform', advancedOpen && 'rotate-180')} />
              </Button>
            </CollapsibleTrigger>
            <CollapsibleContent className="grid gap-5 px-0.5 pt-3">
              <ConnectionField label={m.payment_notify_url()} hint={notifyUrl.trim() ? m.payment_notify_url_hint() : m.payment_notify_url_empty_hint()}>
                <Input className="h-8 font-mono text-xs" type="url" placeholder={`https://example.com${ALIPAY_NOTIFY_PATH}`} value={notifyUrl} onChange={event => setNotifyUrl(event.target.value)} />
              </ConnectionField>
              <div className="grid gap-5 sm:grid-cols-2">
                <ConnectionField label={m.payment_alipay_seller_id()} hint={m.payment_alipay_seller_id_hint()}>
                  <Input className="h-8 font-mono" inputMode="numeric" placeholder="2088000000000000" value={sellerId} onChange={event => setSellerId(event.target.value.replace(/\s/g, ''))} />
                </ConnectionField>
                <div className="grid content-start gap-1.5">
                  <span className="text-sm font-medium">{m.payment_qr_minutes()}</span>
                  <NumberStepper ariaLabel={m.payment_qr_minutes()} className="w-36" min={PAYMENT_QR_MINUTES.min} max={PAYMENT_QR_MINUTES.max} largeStep={5}
                    suffix={m.payment_unit_minutes()} value={qrMinutes} onChange={value => setQrMinutes(value ?? PAYMENT_QR_MINUTES.default)} />
                  <div className="flex gap-1">
                    {QR_PRESETS.map(minutes => <button key={minutes} type="button" aria-pressed={qrMinutes === minutes} onClick={() => setQrMinutes(minutes)}
                      className={cn('h-6 rounded-sm px-2 text-xs tabular-nums transition-colors focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
                        qrMinutes === minutes ? 'bg-accent font-medium text-foreground' : 'text-muted-foreground hover:bg-accent hover:text-foreground')}>
                      {m.payment_minutes({ minutes })}
                    </button>)}
                  </div>
                </div>
              </div>
            </CollapsibleContent>
          </Collapsible>
          {error ? <p role="alert" className="m-0 rounded-md bg-destructive/5 p-3 text-sm leading-6 text-destructive">{error}</p> : null}
        </fieldset>
        <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
          <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>{m.settings_cancel()}</Button>
          <Button type="submit" disabled={!canSave}>{save.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.settings_save()}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
