import type { ReactNode, SubmitEvent } from 'react'
import { useEffect, useState } from 'react'
import { useMutation, useQuery } from '@tanstack/react-query'
import { PasswordInput } from '@mina/ui/components/password-input'
import { useNavigate } from '@tanstack/react-router'

import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Label } from '@mina/ui/components/label'

import { useI18n, useMessages } from '../../../app/i18n-provider'
import { BrandWordmark } from '../../../app/brand-wordmark'
import { LocaleSwitcher } from '../../../app/locale-switcher'
import { getErrorMessage } from '../../../lib/http'
import { getAuthConfig, loginWithPassword, registerWithPassword } from '../api/auth.client'
import { InviteBannerPreview } from '../../growth/components/invite-banner'
import { InviteCodeField, useInviteCode, type InviteCodeState } from '../../growth/components/invite-code-field'
import { clearInviteCode, readInviteCode } from '../../growth/domain/invite-code-store'
import { sanitizeAuthRedirectPath } from '../redirect'
import { SmsAuthForm } from './sms-auth-form'
import { useAuth } from './auth-provider'

type AuthMode = 'login' | 'register'

interface LoginFormState {
  identifier: string
  password: string
}

interface RegisterFormState {
  displayName: string
  email: string
  password: string
  username: string
}

const initialLoginForm: LoginFormState = {
  identifier: '',
  password: '',
}

const initialRegisterForm: RegisterFormState = {
  displayName: '',
  email: '',
  password: '',
  username: '',
}

const fieldClassName = 'grid gap-2'
const labelClassName = 'text-xs font-medium text-foreground-secondary'
const inputClassName = 'h-12 rounded-lg border border-border bg-muted/35 px-3.5 shadow-none focus-visible:bg-background'

interface AuthFieldProps {
  children: ReactNode
  htmlFor: string
  label: string
}

function AuthField({ children, htmlFor, label }: AuthFieldProps) {
  return (
    <div className={fieldClassName}>
      <Label className={labelClassName} htmlFor={htmlFor}>
        {label}
      </Label>
      {children}
    </div>
  )
}

interface PasswordFieldProps {
  autoComplete: string
  id: string
  label: string
  onChange(value: string): void
  onToggle(): void
  placeholder: string
  toggleLabel: string
  value: string
  visible: boolean
}

function PasswordField({ autoComplete, id, label, onChange, onToggle, placeholder, toggleLabel, value, visible }: PasswordFieldProps) {
  return (
    <AuthField htmlFor={id} label={label}>
      <PasswordInput
        autoComplete={autoComplete}
        className={inputClassName}
        id={id}
        maxLength={256}
        minLength={8}
        onChange={(event) => onChange(event.target.value)}
        placeholder={placeholder}
        required
        visible={visible}
        onVisibleChange={onToggle}
        toggleLabel={toggleLabel}
        value={value}
      />
    </AuthField>
  )
}

interface AuthPageProps {
  redirectPath?: string | undefined
}

export function AuthPage({ redirectPath }: AuthPageProps) {
  const m = useMessages()
  const { setLocale } = useI18n()
  const { isAuthenticated, setAuthenticatedSession } = useAuth()
  const navigate = useNavigate()
  // Someone arriving through an invitation link came to sign up, not to sign in.
  const [linkInviteCode] = useState(readInviteCode)
  const invite = useInviteCode(linkInviteCode)
  const [mode, setMode] = useState<AuthMode>(() => linkInviteCode ? 'register' : 'login')
  const [method, setMethod] = useState<'password' | 'sms'>('sms')
  const [showPassword, setShowPassword] = useState(false)
  const [loginForm, setLoginForm] = useState<LoginFormState>(initialLoginForm)
  const [registerForm, setRegisterForm] = useState<RegisterFormState>(initialRegisterForm)
  const resolvedRedirectPath = sanitizeAuthRedirectPath(redirectPath)
  const authConfig = useQuery({ queryKey: ['auth', 'config'], queryFn: getAuthConfig, enabled: !isAuthenticated })
  const registrationEnabled = authConfig.data?.registrationEnabled === true &&
    (authConfig.data.passwordRegistrationEnabled || authConfig.data.smsRegistrationEnabled)
  const invitationsEnabled = authConfig.data?.invitationsEnabled === true
  const invitePayload = invitationsEnabled && invite.code ? { inviteCode: invite.code, inviteChannel: invite.channel } : {}
  const inviteBlocked = invitationsEnabled && invite.blocked

  const loginMutation = useMutation({
    mutationFn: loginWithPassword,
    onSuccess: (response) => {
      setAuthenticatedSession(response)
      if (response.user.preferredLocale) {
        setLocale(response.user.preferredLocale)
      }
      void navigate({ href: resolvedRedirectPath, replace: true })
    },
  })

  const registerMutation = useMutation({
    mutationFn: registerWithPassword,
    onSuccess: (response) => {
      clearInviteCode()
      setAuthenticatedSession(response)
      if (response.user.preferredLocale) {
        setLocale(response.user.preferredLocale)
      }
      void navigate({ href: resolvedRedirectPath, replace: true })
    },
  })

  useEffect(() => {
    if (isAuthenticated) {
      void navigate({ href: resolvedRedirectPath, replace: true })
    }
  }, [isAuthenticated, navigate, resolvedRedirectPath])

  if (isAuthenticated) {
    return null
  }

  const isLogin = mode === 'login' || !registrationEnabled
  const activeMutation = isLogin ? loginMutation : registerMutation
  const passwordEnabled = (isLogin ? authConfig.data?.passwordLoginEnabled : authConfig.data?.passwordRegistrationEnabled) === true
  const smsEnabled = (isLogin ? authConfig.data?.smsLoginEnabled : authConfig.data?.smsRegistrationEnabled) === true
  const activeMethod = method === 'sms' && smsEnabled ? 'sms' : passwordEnabled ? 'password' : 'sms'

  const handleModeChange = (nextMode: AuthMode) => {
    if (nextMode === 'register' && !registrationEnabled) return
    setMode(nextMode)
    setShowPassword(false)
    loginMutation.reset()
    registerMutation.reset()
  }

  const handleLoginSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!passwordEnabled) return
    loginMutation.mutate({
      identifier: loginForm.identifier.trim(),
      password: loginForm.password,
    })
  }

  const handleRegisterSubmit = (event: SubmitEvent<HTMLFormElement>) => {
    event.preventDefault()
    if (!registrationEnabled || !passwordEnabled || inviteBlocked) return
    registerMutation.mutate({
      displayName: registerForm.displayName.trim() || undefined,
      ...invitePayload,
      email: registerForm.email.trim(),
      password: registerForm.password,
      username: registerForm.username.trim(),
    })
  }

  return (
    <main className="relative flex min-h-dvh w-full items-center justify-center overflow-y-auto bg-muted/40 px-4 py-20 text-foreground sm:px-8">
      <div aria-hidden="true" className="pointer-events-none fixed inset-0 bg-[radial-gradient(ellipse_at_top_left,var(--muted),transparent_65%)]" />
      <div className="absolute right-5 top-5 z-20 rounded-lg border border-border/70 bg-background/90 p-1">
        <LocaleSwitcher className="[&>svg]:hidden" compact />
      </div>
      <section aria-labelledby="mina-auth-title" className="relative z-10 grid w-full max-w-[920px] overflow-hidden rounded-2xl border border-border/80 bg-background shadow-[0_24px_80px_-32px_rgba(0,0,0,0.22)] md:grid-cols-[0.9fr_1.1fr]">
        <aside className="relative hidden min-h-[600px] flex-col justify-between overflow-hidden bg-[#272823] p-9 text-white md:flex">
          <img alt="" aria-hidden="true" className="absolute inset-0 size-full object-cover opacity-65" src="/images/mina-cinematic-wall.webp" />
          <div aria-hidden="true" className="absolute inset-0 bg-linear-to-b from-black/20 via-black/20 to-black/80" />
          <BrandWordmark className="relative" variant="auth" />
          <div className="relative">
            <div aria-hidden="true" className="mb-6 h-px w-8 bg-white/60" />
            <p className="m-0 max-w-64 text-[28px] font-medium leading-[1.55] tracking-tight">{m.auth_art_title()}</p>
            <p className="m-0 mt-3 text-xs leading-6 text-white/65">{m.auth_art_hint()}</p>
          </div>
        </aside>
        <div className="flex flex-col justify-center px-6 py-9 sm:px-10 sm:py-12 md:px-11">
          <BrandWordmark className="mb-7 md:hidden" variant="auth-mobile" />
          <h1 className="m-0 text-2xl font-semibold tracking-tight" id="mina-auth-title">{isLogin ? m.auth_welcome() : m.auth_join()}</h1>
          <p className="m-0 mt-2 text-sm leading-6 text-muted-foreground">{isLogin ? m.auth_welcome_hint() : m.auth_join_hint()}</p>
          {!isLogin && invitationsEnabled ? <InviteNotice invite={invite} /> : null}

          {authConfig.data?.registrationEnabled === false ? (
            <p className="m-0 mt-4 text-sm text-muted-foreground" role="status">{m.api_error_registration_disabled()}</p>
          ) : null}

          {authConfig.isPending ? <p className="mt-4 text-sm text-muted-foreground" role="status">{m.auth_config_loading()}</p> : null}
          {authConfig.isError ? <div className="mt-4 grid gap-2" role="alert">
            <p className="m-0 text-sm text-destructive">{m.auth_config_failed()}</p>
            <Button onClick={() => void authConfig.refetch()} type="button" variant="outline">{m.auth_retry()}</Button>
          </div> : null}
          {passwordEnabled && smsEnabled ? <div aria-label={m.auth_gate_mode_label()} className="mt-7 grid grid-cols-2 border-b border-border">
            {(['sms', 'password'] as const).map(value => <button aria-pressed={activeMethod === value} className={`relative -mb-px border-b-2 px-3 pb-3 text-sm font-medium transition-colors focus-visible:outline-2 focus-visible:outline-ring ${activeMethod === value ? 'border-foreground text-foreground' : 'border-transparent text-muted-foreground hover:text-foreground'}`} key={value} onClick={() => { setMethod(value); activeMutation.reset() }} type="button">{value === 'sms' ? m.auth_sms_method() : m.auth_password_method()}</button>)}
          </div> : null}

          {authConfig.data && activeMethod === 'sms' && smsEnabled ? (
            <SmsAuthForm key={isLogin ? 'login' : 'register'} config={authConfig.data} purpose={isLogin ? 'login' : 'register'}
              invite={!isLogin && invitationsEnabled ? { ...invitePayload, blocked: inviteBlocked, field: <InviteCodeField state={invite} inputClassName={inputClassName} /> } : undefined}
              onSuccess={(response) => {
              if (!isLogin) clearInviteCode()
              setAuthenticatedSession(response)
              if (response.user.preferredLocale) setLocale(response.user.preferredLocale)
              void navigate({ href: resolvedRedirectPath, replace: true })
            }} />
          ) : !passwordEnabled ? null : isLogin ? (
            <form className="mt-6 grid gap-4" onSubmit={handleLoginSubmit}>
              <AuthField htmlFor="mina-auth-identifier" label={m.auth_username_or_email_label()}>
                <Input
                  autoComplete="username"
                  className={inputClassName}
                  id="mina-auth-identifier"
                  minLength={3}
                  onChange={(event) =>
                    setLoginForm((form) => ({
                      ...form,
                      identifier: event.target.value,
                    }))
                  }
                  placeholder={m.auth_username_or_email_label()}
                  required
                  type="text"
                  value={loginForm.identifier}
                />
              </AuthField>

              <PasswordField
                autoComplete="current-password"
                id="mina-auth-password"
                label={m.auth_password_label()}
                onChange={(password) => setLoginForm((form) => ({ ...form, password }))}
                onToggle={() => setShowPassword((visible) => !visible)}
                placeholder={m.auth_password_placeholder()}
                toggleLabel={showPassword ? m.auth_hide_password() : m.auth_show_password()}
                value={loginForm.password}
                visible={showPassword}
              />

              <AuthSubmit label={loginMutation.isPending ? m.auth_signing_in() : m.auth_sign_in_submit()} pending={loginMutation.isPending} />
            </form>
          ) : (
            <form className="mt-6 grid gap-4" onSubmit={handleRegisterSubmit}>
              <AuthField htmlFor="mina-auth-username" label={m.auth_username_label()}>
                <Input
                  autoComplete="username"
                  className={inputClassName}
                  id="mina-auth-username"
                  maxLength={64}
                  minLength={3}
                  onChange={(event) =>
                    setRegisterForm((form) => ({
                      ...form,
                      username: event.target.value,
                    }))
                  }
                  pattern="[a-zA-Z0-9_.-]+"
                  placeholder={m.auth_username_label()}
                  required
                  type="text"
                  value={registerForm.username}
                />
              </AuthField>

              <AuthField htmlFor="mina-auth-email" label={m.auth_email_label()}>
                <Input
                  autoComplete="email"
                  className={inputClassName}
                  id="mina-auth-email"
                  onChange={(event) =>
                    setRegisterForm((form) => ({
                      ...form,
                      email: event.target.value,
                    }))
                  }
                  placeholder={m.auth_email_label()}
                  required
                  type="email"
                  value={registerForm.email}
                />
              </AuthField>

              <AuthField htmlFor="mina-auth-display-name" label={m.auth_display_name_label()}>
                <Input
                  autoComplete="name"
                  className={inputClassName}
                  id="mina-auth-display-name"
                  maxLength={120}
                  onChange={(event) =>
                    setRegisterForm((form) => ({
                      ...form,
                      displayName: event.target.value,
                    }))
                  }
                  placeholder={m.auth_display_name_label()}
                  type="text"
                  value={registerForm.displayName}
                />
              </AuthField>

              <PasswordField
                autoComplete="new-password"
                id="mina-auth-new-password"
                label={m.auth_password_label()}
                onChange={(password) => setRegisterForm((form) => ({ ...form, password }))}
                onToggle={() => setShowPassword((visible) => !visible)}
                placeholder={m.auth_password_placeholder()}
                toggleLabel={showPassword ? m.auth_hide_password() : m.auth_show_password()}
                value={registerForm.password}
                visible={showPassword}
              />

              {invitationsEnabled ? <InviteCodeField state={invite} inputClassName={inputClassName} /> : null}

              <AuthSubmit
                label={registerMutation.isPending ? m.auth_creating_account() : m.auth_create_account_submit()}
                pending={registerMutation.isPending}
                disabled={inviteBlocked}
              />
            </form>
          )}

          {activeMethod === 'password' && activeMutation.isError ? (
            <p className="m-0 mt-4 rounded-md bg-destructive/8 px-3 py-2 text-caption text-destructive" role="alert">
              {getErrorMessage(activeMutation.error)}
            </p>
          ) : null}
          {registrationEnabled ? <p className="m-0 mt-7 border-t border-border/60 pt-6 text-center text-xs text-muted-foreground">
            {isLogin ? m.auth_no_account() : m.auth_have_account()}
            <button className="ml-2 rounded-sm font-semibold text-foreground underline-offset-4 hover:underline focus-visible:outline-2 focus-visible:outline-ring" onClick={() => handleModeChange(isLogin ? 'register' : 'login')} type="button">{isLogin ? m.auth_register_tab() : m.auth_login_tab()}</button>
          </p> : null}
        </div>
      </section>
    </main>
  )
}

function AuthSubmit({ label, pending, disabled = false }: { label: string; pending: boolean; disabled?: boolean }) {
  return (
    <Button className="mt-2 h-12 w-full rounded-lg shadow-xs" disabled={pending || disabled} type="submit">
      {label}
    </Button>
  )
}

/** Who invited this visitor and, while invitations pay, what signing up earns them. */
function InviteNotice({ invite }: { invite: InviteCodeState }) {
  const data = invite.status === 'valid' ? invite.invite : undefined
  if (!data) return null
  return <div className="mt-4">
    <InviteBannerPreview inviterName={data.inviterName} policy={data.inviteeReward && data.rewardTrigger
      ? { enabled: true, inviteeReward: data.inviteeReward, rewardTrigger: data.rewardTrigger }
      : { enabled: false, inviteeReward: { image: 0, video: 0, token: 0 }, rewardTrigger: 'registration' }} />
  </div>
}
