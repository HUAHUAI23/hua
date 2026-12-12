import { getAccountAuthMethods, getAuthConfig } from '../../auth/api/auth.client'
import type { SubmitEvent } from 'react'
import { useId, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { PasswordInput } from '@mina/ui/components/password-input'

import { Input } from '@mina/ui/components/input'
import { Button } from '@mina/ui/components/button'
import { SmsCaptchaButton } from '../../auth/components/sms-captcha-button'
import { usePasswordSetup } from '../hooks/use-password-setup'

import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { changeAccountPassword } from '../api/account.client'
import { useAuth } from '../../auth/components/auth-provider'
import { useAccountProfile } from '../hooks/use-account-queries'
import { PhoneBindingPanel } from './phone-binding-panel'
import { AccountPageShell } from './account-page-shell'

interface PasswordFormState {
  confirmPassword: string
  currentPassword: string
  newPassword: string
}

const initialForm: PasswordFormState = {
  confirmPassword: '',
  currentPassword: '',
  newPassword: '',
}

type PasswordField = 'confirmPassword' | 'currentPassword' | 'newPassword'

interface PasswordInputFieldProps {
  autoComplete: string
  hidePasswordLabel: string
  label: string
  name: PasswordField
  onChange(value: string): void
  onToggle(): void
  show: boolean
  showPasswordLabel: string
  value: string
}

function PasswordInputField({
  autoComplete,
  hidePasswordLabel,
  label,
  name,
  onChange,
  onToggle,
  show,
  showPasswordLabel,
  value,
}: PasswordInputFieldProps) {
  return (
    <label className="grid gap-2">
      <span className="text-sm font-normal text-foreground">{label}</span>
      <PasswordInput
        autoComplete={autoComplete}
        className="h-8"
        maxLength={256}
        minLength={8}
        name={name}
        onChange={(event) => onChange(event.target.value)}
        required
        visible={show}
        onVisibleChange={onToggle}
        toggleLabel={show ? hidePasswordLabel : showPasswordLabel}
        value={value}
      />
    </label>
  )
}

export function PasswordPanel() {
  const m = useMessages()
  const codeId = useId()
  const { user } = useAuth()
  const profile = useAccountProfile()
  const methods = useQuery({ queryKey: ['auth', 'methods'], queryFn: getAccountAuthMethods })
  const config = useQuery({ queryKey: ['auth', 'config'], queryFn: getAuthConfig })
  const setup = usePasswordSetup()
  const phone = (profile.data?.user ?? user)?.phone
  const initialSetup = methods.data?.hasPassword === false
  const setupAvailable = Boolean(phone && config.data?.smsLoginEnabled)
  const [form, setForm] = useState<PasswordFormState>(initialForm)
  const [visibleFields, setVisibleFields] = useState<Record<PasswordField, boolean>>({
    confirmPassword: false,
    currentPassword: false,
    newPassword: false,
  })
  const [formError, setFormError] = useState<string | undefined>(undefined)

  const mutation = useMutation({
    mutationFn: changeAccountPassword,
    onSuccess: () => {
      setForm(initialForm)
      setFormError(undefined)
    },
  })

  const handleSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (form.newPassword !== form.confirmPassword) {
      setFormError(m.account_password_mismatch())
      return
    }
    setFormError(undefined)
    if (initialSetup) {
      if (!setupAvailable || !setup.canSubmit || !setup.challenge) return
      setup.save.mutate({ challengeId: setup.challenge.challengeId, code: setup.code, newPassword: form.newPassword }, {
        onSuccess: () => { setForm(initialForm); setVisibleFields({ confirmPassword: false, currentPassword: false, newPassword: false }) },
      })
      return
    }
    mutation.mutate({
      currentPassword: form.currentPassword,
      newPassword: form.newPassword,
    })
  }


  return (
    <AccountPageShell description={m.settings_security_description()} title={m.account_password_title()}>
      <section className="grid w-full max-w-3xl gap-5">
        <header><h1 className="m-0 text-base font-semibold">{m.account_nav_password()}</h1><p className="mt-2 mb-0 text-sm text-muted-foreground">{m.settings_security_description()}</p></header>
        <PhoneBindingPanel phone={phone} />

        {config.isError || methods.isError ? <div role="alert" className="text-sm text-destructive"><p>{m.account_phone_load_failed()}</p><Button variant="outline" onClick={() => { void config.refetch(); void methods.refetch() }}>{m.auth_retry()}</Button></div>
          : config.isPending || methods.isPending ? <p role="status" className="text-sm text-muted-foreground">{m.account_phone_loading()}</p>
          : config.data.passwordLoginEnabled === false ? <p className="text-sm text-muted-foreground">{m.account_password_login_disabled()}</p>
          : <form className="grid gap-5 border-t border-border bg-background pt-5" onSubmit={handleSubmit}>
          <h2 className="m-0 text-sm font-semibold">{initialSetup ? m.account_password_setup_title() : m.account_password_panel_title()}</h2>
          {initialSetup ? <div className="grid gap-3">
            <p className="m-0 text-sm leading-6 text-muted-foreground">{setupAvailable ? m.account_password_setup_description({ phone: `+86 ${phone!.slice(3, 6)} **** ${phone!.slice(-4)}` }) : m.account_password_setup_unavailable()}</p>
            {setupAvailable ? <div className="grid gap-2">
              <label htmlFor={codeId} className="text-sm text-foreground">{m.auth_sms_code_label()}</label>
              <div className="flex min-w-0 gap-2">
                <Input id={codeId} autoComplete="one-time-code" className="h-8 min-w-0 flex-1" disabled={setup.busy} inputMode="numeric" minLength={6} maxLength={6} pattern="[0-9]{6}" required value={setup.code} onChange={event => setup.setCode(event.target.value.replace(/\D/g, ''))} />
                {config.data.smsCaptcha
                  ? <SmsCaptchaButton config={config.data.smsCaptcha} disabled={!setup.canSend} label={setup.remaining ? m.auth_sms_resend_countdown({ seconds: setup.remaining }) : setup.send.isPending ? m.auth_sms_sending() : m.auth_sms_send()} onVerified={setup.requestCode} />
                  : <Button disabled={!setup.canSend} onClick={() => setup.requestCode()} type="button" variant="outline">{setup.remaining ? m.auth_sms_resend_countdown({ seconds: setup.remaining }) : setup.send.isPending ? m.auth_sms_sending() : m.auth_sms_send()}</Button>}
              </div>
              {setup.expired ? <span role="status" className="text-xs text-destructive">{m.account_phone_code_expired()}</span> : setup.challenge ? <span role="status" className="text-xs text-success">{m.auth_sms_sent()}</span> : null}
            </div> : null}
          </div> : <PasswordInputField
            autoComplete="current-password"
            hidePasswordLabel={m.auth_hide_password()}
            label={m.account_password_current_label()}
            name="currentPassword"
            onChange={(currentPassword) => setForm((value) => ({ ...value, currentPassword }))}
            onToggle={() => setVisibleFields((value) => ({ ...value, currentPassword: !value.currentPassword }))}
            show={visibleFields.currentPassword}
            showPasswordLabel={m.auth_show_password()}
            value={form.currentPassword}
          />}
          <PasswordInputField
            autoComplete="new-password"
            hidePasswordLabel={m.auth_hide_password()}
            label={m.account_password_new_label()}
            name="newPassword"
            onChange={(newPassword) => setForm((value) => ({ ...value, newPassword }))}
            onToggle={() => setVisibleFields((value) => ({ ...value, newPassword: !value.newPassword }))}
            show={visibleFields.newPassword}
            showPasswordLabel={m.auth_show_password()}
            value={form.newPassword}
          />
          <PasswordInputField
            autoComplete="new-password"
            hidePasswordLabel={m.auth_hide_password()}
            label={m.account_password_confirm_label()}
            name="confirmPassword"
            onChange={(confirmPassword) => setForm((value) => ({ ...value, confirmPassword }))}
            onToggle={() => setVisibleFields((value) => ({ ...value, confirmPassword: !value.confirmPassword }))}
            show={visibleFields.confirmPassword}
            showPasswordLabel={m.auth_show_password()}
            value={form.confirmPassword}
          />

          {formError ? (
            <p className="m-0 rounded-md bg-destructive/10 p-3 text-sm font-normal text-destructive">
              {formError}
            </p>
          ) : null}

          {mutation.isError ? (
            <p className="m-0 rounded-md bg-destructive/10 p-3 text-sm font-normal text-destructive">
              {getErrorMessage(mutation.error)}
            </p>
          ) : null}

          {setup.send.error || setup.save.error ? <p role="alert" className="m-0 rounded-md bg-destructive/10 p-3 text-sm text-destructive">{getErrorMessage(setup.save.error ?? setup.send.error)}</p> : null}

          {mutation.isSuccess || setup.save.isSuccess ? (
            <p className="m-0 rounded-md bg-muted px-3 py-2 text-caption text-foreground-secondary">
              {m.account_password_saved()}
            </p>
          ) : null}

          <Button
            className="justify-self-end"
            disabled={mutation.isPending || setup.busy || (initialSetup && (!setupAvailable || !setup.canSubmit))}
            type="submit"
          >
            {mutation.isPending || setup.save.isPending ? m.account_saving() : initialSetup ? m.account_password_setup_title() : m.account_password_submit()}
          </Button>
        </form>}
      </section>
    </AccountPageShell>
  )
}
