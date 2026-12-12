import { useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { PAYMENT_QR_MINUTES, SavePaymentMethodSchema, type PaymentMethodView } from '@mina/contracts/modules/payments'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'

import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { Textarea } from '@mina/ui/components/textarea'

import { useI18n } from '../../../app/i18n-provider'
import { NumberStepper } from '../../../components/form/NumberStepper'
import { ConnectionField } from '../../../components/settings/connection-fields'
import { getErrorMessage } from '../../../lib/http'
import { createPaymentMethod, updatePaymentMethod } from '../api/payments.client'
import { paymentKeys } from '../api/payments-keys'

const NOTIFY_PATH = '/api/payments/notify/wechat_pay'
const keyClassName = 'field-sizing-fixed h-20 resize-none font-mono text-xs leading-5'
const defaultNotifyUrl = (): string => {
  const { origin, hostname, protocol } = window.location
  return protocol !== 'https:' || /^(localhost|127\.|0\.0\.0\.0|10\.|192\.168\.|172\.(1[6-9]|2\d|3[01])\.)/.test(hostname) ? '' : `${origin}${NOTIFY_PATH}`
}

type WechatMethod = Extract<PaymentMethodView, { provider: 'wechat_pay' }>
const credentialNames = ['merchantPrivateKey', 'merchantCertificateSerialNumber', 'apiV3Key', 'platformPublicKey', 'platformKeyId'] as const

export function WechatPayMethodDialog({ method, open, onClose }: { method: WechatMethod | undefined; open: boolean; onClose(): void }) {
  const { messages: m } = useI18n()
  const queryClient = useQueryClient()
  const [name, setName] = useState(method?.name ?? m.payment_wechat_name())
  const [appId, setAppId] = useState(method?.config.appId ?? '')
  const [mchId, setMchId] = useState(method?.config.mchId ?? '')
  const [notifyUrl, setNotifyUrl] = useState(method?.config.notifyUrl ?? defaultNotifyUrl())
  const [qrMinutes, setQrMinutes] = useState(method?.config.qrExpiresMinutes ?? PAYMENT_QR_MINUTES.default)
  const [secret, setSecret] = useState<Record<typeof credentialNames[number], string>>({
    merchantPrivateKey: '', merchantCertificateSerialNumber: '', apiV3Key: '', platformPublicKey: '', platformKeyId: '',
  })
  const credentials = [
    { key: 'merchantPrivateKey', label: m.payment_wechat_private_key(), hint: m.payment_wechat_private_key_hint(), multiline: true },
    { key: 'merchantCertificateSerialNumber', label: m.payment_wechat_certificate_serial(), hint: m.payment_wechat_certificate_serial_hint(), multiline: false },
    { key: 'apiV3Key', label: m.payment_wechat_api_v3_key(), hint: m.payment_wechat_api_v3_key_hint(), multiline: false },
    { key: 'platformPublicKey', label: m.payment_wechat_platform_certificate(), hint: m.payment_wechat_platform_certificate_hint(), multiline: true },
    { key: 'platformKeyId', label: m.payment_wechat_platform_serial(), hint: m.payment_wechat_platform_serial_hint(), multiline: false },
  ] as const
  const payload = {
    provider: 'wechat_pay' as const,
    name: name.trim(), environment: 'production' as const,
    config: { appId: appId.trim(), mchId: mchId.trim(), notifyUrl: notifyUrl.trim(), qrExpiresMinutes: qrMinutes },
    secret,
  }
  const save = useMutation({
    mutationFn: () => method
      ? updatePaymentMethod(method.id, { method: payload, expectedRevision: method.revision })
      : createPaymentMethod(payload),
    onSuccess: async () => {
      await queryClient.invalidateQueries({ queryKey: paymentKeys.methods() })
      toast.success(m.payment_method_created())
      onClose()
    },
  })
  const complete = credentialNames.every(key => secret[key].trim() || method?.secrets[key])
  const canSave = complete && SavePaymentMethodSchema.safeParse(payload).success && !save.isPending

  return <Dialog open={open} onOpenChange={next => { if (!next && !save.isPending) onClose() }}>
    <DialogContent className="max-h-[90dvh] gap-0 overflow-y-auto rounded-md p-0 sm:max-w-[640px]" showCloseButton={!save.isPending} closeLabel={m.settings_cancel()}>
      <DialogHeader className="px-5 pb-4 pt-5">
        <DialogTitle className="text-base">{method ? m.payment_wechat_edit_title() : m.payment_wechat_add_title()}</DialogTitle>
        <DialogDescription className="leading-6">{m.payment_wechat_dialog_hint()}</DialogDescription>
      </DialogHeader>
      <form onSubmit={event => { event.preventDefault(); if (canSave) save.mutate() }}>
        <fieldset disabled={save.isPending} className="grid min-w-0 gap-5 border-t border-border px-5 py-4">
          <p role="status" className="m-0 rounded-md bg-muted p-3 text-xs leading-5 text-muted-foreground">{m.payment_wechat_live_hint()}</p>
          <div className="grid gap-5 sm:grid-cols-2">
            <ConnectionField label={m.payment_wechat_app_id()} hint={m.payment_wechat_app_id_hint()}>
              <Input className="h-8 font-mono" required placeholder="wx…" value={appId} onChange={event => setAppId(event.target.value.replace(/\s/g, ''))} />
            </ConnectionField>
            <ConnectionField label={m.payment_wechat_mch_id()} hint={m.payment_wechat_mch_id_hint()}>
              <Input className="h-8 font-mono" required inputMode="numeric" value={mchId} onChange={event => setMchId(event.target.value.replace(/\s/g, ''))} />
            </ConnectionField>
          </div>
          <ConnectionField label={m.payment_method_name()} hint={m.payment_method_name_hint()}>
            <Input className="h-8" required maxLength={40} value={name} onChange={event => setName(event.target.value)} />
          </ConnectionField>
          <ConnectionField label={m.payment_notify_url()} hint={m.payment_notify_required()}>
            <Input className="h-8 font-mono text-xs" type="url" required placeholder={`https://example.com${NOTIFY_PATH}`} value={notifyUrl} onChange={event => setNotifyUrl(event.target.value)} />
          </ConnectionField>
          {credentials.map(field => <ConnectionField key={field.key} label={field.label} hint={field.hint}>
            {field.multiline
              ? <Textarea className={keyClassName} spellCheck={false} autoComplete="off" required={!method?.secrets[field.key]}
                  placeholder={method?.secrets[field.key] ? m.payment_wechat_key_keep() : undefined}
                  value={secret[field.key]} onChange={event => setSecret(current => ({ ...current, [field.key]: event.target.value }))} />
              : <Input className="h-8 font-mono" spellCheck={false} autoComplete="off" type={field.key === 'apiV3Key' ? 'password' : 'text'} required={!method?.secrets[field.key]}
                  placeholder={method?.secrets[field.key] ? m.payment_wechat_key_keep() : undefined}
                  value={secret[field.key]} onChange={event => setSecret(current => ({ ...current, [field.key]: event.target.value }))} />}
          </ConnectionField>)}
          <div className="grid content-start gap-1.5">
            <span className="text-sm font-medium">{m.payment_qr_minutes()}</span>
            <NumberStepper ariaLabel={m.payment_qr_minutes()} className="w-36" min={PAYMENT_QR_MINUTES.min} max={PAYMENT_QR_MINUTES.max} largeStep={5}
              suffix={m.payment_unit_minutes()} value={qrMinutes} onChange={value => setQrMinutes(value ?? PAYMENT_QR_MINUTES.default)} />
          </div>
          <p className="m-0 text-xs leading-5 text-muted-foreground">{m.payment_wechat_test_hint()}</p>
          {save.error ? <p role="alert" className="m-0 rounded-md bg-destructive/5 p-3 text-sm leading-6 text-destructive">{getErrorMessage(save.error)}</p> : null}
        </fieldset>
        <div className="flex items-center justify-end gap-2 border-t border-border px-5 py-3">
          <Button type="button" variant="outline" disabled={save.isPending} onClick={onClose}>{m.settings_cancel()}</Button>
          <Button type="submit" disabled={!canSave}>{save.isPending ? <Loader2 aria-hidden className="animate-spin" /> : null}{m.settings_save()}</Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
