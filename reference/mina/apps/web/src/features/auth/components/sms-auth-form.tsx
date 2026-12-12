import { useEffect, useState } from 'react'
import type { ReactNode, SubmitEvent } from 'react'
import { useMutation } from '@tanstack/react-query'
import type { AuthConfig, AuthResponse, SendSmsCodeResponse, SmsPurpose, SmsRegisterInput } from '@mina/contracts/modules/accounts'
import { SmsPhoneSchema } from '@mina/contracts/modules/accounts'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { useMessages } from '../../../app/i18n-provider'
import { ApiClientError, getErrorMessage } from '../../../lib/http'
import { loginWithSms, registerWithSms, sendSmsCode } from '../api/auth.client'
import { SmsCaptchaButton } from './sms-captcha-button'

/** The invitation part of a registration: what to send, whether to wait, and its field. */
export interface SmsInvite {
  inviteCode?: string | undefined
  inviteChannel?: SmsRegisterInput['inviteChannel']
  blocked: boolean
  field: ReactNode
}

export function SmsAuthForm({ purpose, config, invite, onSuccess }: {
  purpose: SmsPurpose; config: AuthConfig; invite?: SmsInvite | undefined; onSuccess(response: AuthResponse): void
}) {
  const m = useMessages()
  const [phone, setPhone] = useState('')
  const [code, setCode] = useState('')
  const [displayName, setDisplayName] = useState('')
  const [challenge, setChallenge] = useState<(SendSmsCodeResponse & { phone: string }) | undefined>()
  const [retryAt, setRetryAt] = useState(0)
  const [secondsLeft, setSecondsLeft] = useState(0)
  const parsedPhone = SmsPhoneSchema.safeParse(phone)

  useEffect(() => {
    const tick = () => setSecondsLeft(Math.max(0, Math.ceil((retryAt - Date.now()) / 1000)))
    tick()
    const timer = setInterval(tick, 1000)
    return () => clearInterval(timer)
  }, [retryAt])

  const send = useMutation({
    mutationFn: sendSmsCode,
    onSuccess: (response, input) => {
      setChallenge({ ...response, phone: input.phone })
      setCode('')
      setRetryAt(Date.now() + response.retryAfterSeconds * 1000)
    },
    onError: (error) => {
      if (error instanceof ApiClientError && error.retryAfterSeconds) setRetryAt(Date.now() + error.retryAfterSeconds * 1000)
    },
  })
  const submit = useMutation({
    mutationFn: (input: SmsRegisterInput) => purpose === 'login' ? loginWithSms(input) : registerWithSms(input),
    onSuccess,
  })
  const requestCode = (captchaVerifyParam?: string) => {
    if (!parsedPhone.success || send.isPending || secondsLeft > 0) return
    submit.reset()
    setChallenge(undefined)
    send.mutate({ phone: parsedPhone.data, purpose, ...(captchaVerifyParam ? { captchaVerifyParam } : {}) })
  }
  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!parsedPhone.success || !challenge || challenge.phone !== parsedPhone.data || invite?.blocked) return
    submit.mutate({ phone: parsedPhone.data, code, challengeId: challenge.challengeId,
      ...(purpose === 'register' && displayName.trim() ? { displayName: displayName.trim() } : {}),
      ...(purpose === 'register' && invite?.inviteCode ? { inviteCode: invite.inviteCode, ...(invite.inviteChannel ? { inviteChannel: invite.inviteChannel } : {}) } : {}),
    })
  }
  const label = secondsLeft > 0 ? m.auth_sms_resend_countdown({ seconds: secondsLeft }) : send.isPending ? m.auth_sms_sending() : m.auth_sms_send()
  const disabled = !parsedPhone.success || send.isPending || secondsLeft > 0 || submit.isPending

  return <form className="mt-6 grid gap-4" onSubmit={handleSubmit}>
    <label className="grid gap-2">
      <span className="text-xs font-medium text-foreground-secondary">{m.auth_phone_label()}</span>
      <Input autoComplete="tel-national" className="h-12 rounded-lg border border-border bg-muted/35 px-3.5 shadow-none focus-visible:bg-background" id="mina-auth-phone" inputMode="tel" maxLength={16}
        disabled={send.isPending || submit.isPending}
        onChange={(event) => { setPhone(event.target.value); setChallenge(undefined); setCode(''); send.reset(); submit.reset() }}
        pattern="(\\+?86)?1[3-9][0-9]{9}" placeholder={m.auth_phone_label()} required type="tel" value={phone} />
    </label>
    <label className="grid gap-2">
      <span className="text-xs font-medium text-foreground-secondary">{m.auth_sms_code_label()}</span>
      <div className="relative">
        <Input autoComplete="one-time-code" className="h-12 rounded-lg border border-border bg-muted/35 pl-3.5 pr-36 text-base tracking-[0.2em] shadow-none placeholder:text-sm placeholder:tracking-normal focus-visible:bg-background" id="mina-auth-sms-code" inputMode="numeric" maxLength={6}
          minLength={6} onChange={(event) => setCode(event.target.value.replace(/\D/g, ''))} pattern="[0-9]{6}"
          placeholder="000000" required type="text" value={code} />
        <div className="absolute inset-y-1.5 right-1.5 flex items-center border-l border-border pl-1 [&_button]:h-9 [&_button]:border-0 [&_button]:bg-transparent [&_button]:px-3 [&_button]:text-xs [&_button]:shadow-none">
          {config.smsCaptcha && parsedPhone.success
            ? <SmsCaptchaButton key={`${purpose}:${parsedPhone.data}`} config={config.smsCaptcha} disabled={disabled} label={label} onVerified={requestCode} />
            : <Button disabled={disabled} onClick={() => requestCode()} type="button" variant="outline">{label}</Button>}
        </div>
      </div>
    </label>
    {challenge ? <p className="-mt-1 mb-0 text-xs leading-5 text-muted-foreground" role="status">{m.auth_sms_sent()}</p> : null}
    {purpose === 'register' ? <label className="grid gap-2">
      <span className="text-xs font-medium text-foreground-secondary">{m.auth_display_name_label()}</span>
      <Input autoComplete="name" className="h-12 rounded-lg border border-border bg-muted/35 px-3.5 shadow-none focus-visible:bg-background" maxLength={120} onChange={(event) => setDisplayName(event.target.value)}
        placeholder={m.auth_display_name_label()} value={displayName} />
    </label> : null}
    {purpose === 'register' ? invite?.field : null}
    <Button className="mt-2 h-12 w-full rounded-lg shadow-xs" disabled={!challenge || code.length !== 6 || !parsedPhone.success || challenge.phone !== parsedPhone.data || submit.isPending || send.isPending || Boolean(invite?.blocked)} type="submit">
      {purpose === 'login' ? m.auth_sign_in_submit() : m.auth_create_account_submit()}
    </Button>
    {send.isError || submit.isError ? <p className="m-0 text-sm text-destructive" role="alert">{getErrorMessage(submit.error ?? send.error)}</p> : null}
  </form>
}
