import { PasswordInput } from '@mina/ui/components/password-input'
import { useId } from 'react'
import { useQuery } from '@tanstack/react-query'
import { Check, CircleCheck, Loader2, ShieldCheck } from 'lucide-react'

import { Button } from '@mina/ui/components/button'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogTrigger } from '@mina/ui/components/dialog'
import { Input } from '@mina/ui/components/input'
import { cn } from '@mina/ui/lib/utils'

import { useMessages } from '../../../app/i18n-provider'
import { ApiClientError, getErrorMessage } from '../../../lib/http'
import { getAccountAuthMethods, getAuthConfig } from '../../auth/api/auth.client'
import { SmsCaptchaButton } from '../../auth/components/sms-captcha-button'
import { usePhoneBinding } from '../hooks/use-phone-binding'

const fieldClass = 'h-8 rounded-md border-transparent bg-muted px-3.5 shadow-none focus-visible:bg-background'

export function PhoneBindingPanel({ phone }: { phone: string | undefined }) {
  const m = useMessages()
  const id = useId()
  const binding = usePhoneBinding()
  const config = useQuery({ queryKey: ['auth', 'config'], queryFn: getAuthConfig })
  const methods = useQuery({ queryKey: ['auth', 'methods'], queryFn: getAccountAuthMethods, enabled: !phone && config.data?.smsLoginEnabled === true })
  const available = config.data?.smsLoginEnabled === true && methods.data?.hasPassword === true
  const failed = config.isError || (!phone && methods.isError)
  const loading = config.isPending || (!phone && config.data?.smsLoginEnabled && methods.isPending)
  const maskedPhone = phone ? `+86 ${phone.slice(3, 6)} •••• ${phone.slice(-4)}` : undefined
  const description = failed ? m.account_phone_load_failed()
    : loading ? m.account_phone_loading()
      : config.data?.smsLoginEnabled === false ? m.account_phone_unavailable()
        : phone ? m.account_phone_bound_description()
          : methods.data?.hasPassword === false ? m.account_phone_password_required()
            : m.account_phone_description()
  const sendLabel = binding.remaining > 0 ? m.auth_sms_resend_countdown({ seconds: binding.remaining })
    : binding.isSending ? m.auth_sms_sending() : m.auth_sms_send()
  const errorMessage = binding.error instanceof ApiClientError && binding.error.code === 'PHONE_ALREADY_REGISTERED'
    ? m.account_phone_in_use() : getErrorMessage(binding.error)

  return <Dialog open={binding.open} onOpenChange={binding.changeOpen}>
    <section aria-labelledby={`${id}-title`} className="border-t border-border bg-background">
      <div className="flex flex-wrap items-center gap-4 py-4">
        <div className="min-w-0 flex-1 basis-48">
          <div className="flex flex-wrap items-center gap-2.5">
            <h2 className="m-0 text-sm font-semibold" id={`${id}-title`}>{m.account_phone_title()}</h2>
            <span className={cn('inline-flex items-center gap-1 rounded-full px-2 py-0.5 text-xs', phone ? 'bg-success/10 text-success' : 'bg-muted text-muted-foreground')}>
              {phone ? <Check aria-hidden="true" size={12} /> : null}{phone ? m.account_phone_bound() : m.account_phone_unbound()}
            </span>
          </div>
          {maskedPhone ? <p className="mt-2 mb-0 text-base font-medium tabular-nums">{maskedPhone}</p> : null}
          <p className="mt-1.5 mb-0 text-sm leading-6 text-muted-foreground">{description}</p>
          {binding.boundSuccessfully ? <p className="mt-2 text-sm text-success" role="status">{m.account_phone_bound_success()}</p> : null}
          {failed ? <Button className="mt-2 h-8 px-0" variant="link" onClick={() => { void config.refetch(); if (!phone) void methods.refetch() }}>{m.auth_retry()}</Button> : null}
        </div>
        {!phone ? <DialogTrigger asChild><Button className="h-8" variant="outline" disabled={!available || loading || failed}>
          {loading ? <Loader2 aria-hidden="true" className="animate-spin" size={14} /> : null}{m.account_phone_bind_title()}
        </Button></DialogTrigger> : null}
      </div>
    </section>

    <DialogContent className="max-h-[calc(100dvh-2rem)] gap-0 overflow-y-auto rounded-md p-0 sm:max-w-[460px]" showCloseButton={!binding.busy}>
      <DialogHeader className="gap-0 px-5 pt-5">
        <DialogTitle className="text-sm font-semibold tracking-tight">{m.account_phone_bind_title()}</DialogTitle>
        <DialogDescription className="mt-2 leading-6">{m.account_phone_bind_description()}</DialogDescription>
      </DialogHeader>

      <form className="grid min-w-0 gap-5 px-5 pt-4" onSubmit={(event) => { event.preventDefault(); if (available) binding.submit() }}>
        <div className="grid gap-2">
          <label className="text-xs font-medium text-foreground-secondary" htmlFor={`${id}-password`}>{m.account_phone_current_password()}</label>
          <PasswordInput autoComplete="current-password" className={fieldClass} disabled={binding.busy} id={`${id}-password`}
            maxLength={256} minLength={8} onChange={(event) => binding.changePassword(event.target.value)} placeholder={m.account_phone_password_placeholder()}
            required visible={binding.showPassword} onVisibleChange={binding.setShowPassword}
            toggleLabel={binding.showPassword ? m.auth_hide_password() : m.auth_show_password()} value={binding.password} />
        </div>

        <div className="grid gap-2">
          <label className="text-xs font-medium text-foreground-secondary" htmlFor={`${id}-phone`}>{m.auth_phone_label()}</label>
          <span className="relative block">
            <span aria-hidden="true" className="absolute inset-y-2 left-0 z-10 flex w-16 items-center justify-center border-r border-border text-sm text-foreground-secondary">+86</span>
            <Input autoComplete="tel-national" className={cn(fieldClass, 'pl-20')} disabled={binding.busy} id={`${id}-phone`} inputMode="tel" maxLength={16}
              onChange={(event) => binding.changeNumber(event.target.value)} pattern="1[3-9][0-9]{9}" placeholder={m.account_phone_number_placeholder()} required type="tel" value={binding.number} />
          </span>
        </div>

        <div className="grid gap-2">
          <label className="text-xs font-medium text-foreground-secondary" htmlFor={`${id}-code`}>{m.auth_sms_code_label()}</label>
          <div className="relative">
            <Input autoComplete="one-time-code" className={cn(fieldClass, 'pr-36 text-base tracking-[0.2em] placeholder:text-sm placeholder:tracking-normal')} disabled={binding.busy}
              id={`${id}-code`} inputMode="numeric" maxLength={6} minLength={6} onChange={(event) => binding.changeCode(event.target.value)} pattern="[0-9]{6}" placeholder="000000" required type="text" value={binding.code} />
            <div className="absolute inset-y-0.5 right-0.5 flex items-center border-l border-border pl-1 [&_button]:h-7 [&_button]:border-0 [&_button]:bg-transparent [&_button]:px-3 [&_button]:text-xs [&_button]:shadow-none">
              {config.data?.smsCaptcha && binding.normalizedPhone
                ? <SmsCaptchaButton key={binding.normalizedPhone} config={config.data.smsCaptcha} disabled={!available || !binding.canSend} label={sendLabel} onVerified={binding.requestCode} />
                : <Button disabled={!available || !binding.canSend} onClick={() => binding.requestCode()} type="button" variant="outline">{sendLabel}</Button>}
            </div>
          </div>
          {binding.expired ? <p className="m-0 text-xs leading-5 text-destructive" role="status">{m.account_phone_code_expired()}</p>
            : binding.challenge ? <p className="m-0 flex items-center gap-1.5 text-xs leading-5 text-success" role="status"><CircleCheck aria-hidden="true" size={13} />{m.auth_sms_sent()}</p> : null}
        </div>

        {binding.error ? <p className="m-0 rounded-md bg-destructive/5 px-3.5 py-3 text-sm leading-5 text-destructive" role="alert">{errorMessage}</p> : null}

        <div className="flex items-start gap-2 rounded-md bg-muted px-3.5 py-3 text-xs leading-5 text-muted-foreground">
          <ShieldCheck aria-hidden="true" className="mt-0.5 shrink-0" size={15} strokeWidth={1.6} />
          <p className="m-0">{m.account_phone_account_preserved()}</p>
        </div>
        <div className="-mx-5 mt-1 grid grid-cols-[auto_minmax(0,1fr)] items-center gap-3 border-t border-border bg-background px-5 py-4 sm:flex sm:justify-end">
          <Button className="h-8 rounded-md px-5" disabled={binding.busy} onClick={() => binding.changeOpen(false)} type="button" variant="outline">{m.account_phone_cancel()}</Button>
          <Button className="h-8 min-w-0 rounded-md bg-foreground px-4 text-background shadow-none hover:bg-foreground/90 sm:min-w-36 sm:px-5" disabled={!available || !binding.canBind} type="submit">
            {binding.isBinding ? <Loader2 aria-hidden="true" className="animate-spin" size={16} /> : null}
            {binding.isBinding ? m.account_phone_binding() : m.account_phone_bind_submit()}
          </Button>
        </div>
      </form>
    </DialogContent>
  </Dialog>
}
