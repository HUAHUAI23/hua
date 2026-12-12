import { useState, type ReactNode } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { ChevronRight, MessageSquare, RefreshCw } from 'lucide-react'
import { toast } from 'sonner'
import { AuthPolicySchema, type AdminAuthOverview, type AuthPolicy } from '@mina/contracts/modules/admin'
import { Button } from '@mina/ui/components/button'
import { NumberStepper } from '../../../components/form/NumberStepper'
import { Input } from '@mina/ui/components/input'
import { Switch } from '@mina/ui/components/switch'
import { Tabs, TabsList, TabsTrigger } from '@mina/ui/components/tabs'
import { Collapsible, CollapsibleContent, CollapsibleTrigger } from '@mina/ui/components/collapsible'
import { RadioGroup, RadioGroupItem } from '@mina/ui/components/radio-group'
import { useMessages } from '../../../app/i18n-provider'
import { useAuth } from '../../auth/components/auth-provider'
import { getErrorMessage } from '../../../lib/http'
import { authAdminKeys, getAdminAuthSettings, updateAdminAuthSettings } from '../api/admin-auth.client'
import { AdminPageShell } from './AdminPageShell'
import { AdminIpLimits } from './AdminAuthLimits'

function Section({ title, hint, children }: { title: string; hint?: string; children: ReactNode }) {
  return <section className="grid gap-3 border-b border-border pb-4"><div className="grid gap-1"><h2 className="m-0 text-sm font-semibold">{title}</h2>{hint ? <p className="m-0 text-xs leading-5 text-muted-foreground">{hint}</p> : null}</div>{children}</section>
}

function PolicyEditor({ overview }: { overview: AdminAuthOverview }) {
  const m = useMessages()
  const client = useQueryClient()
  const [policy, setPolicy] = useState(overview.policy)
  const [reason, setReason] = useState('')
  const [tab, setTab] = useState('access')
  const [validation, setValidation] = useState(false)
  const mutation = useMutation({ mutationFn: updateAdminAuthSettings, onSuccess: data => {
    client.setQueryData(authAdminKeys.settings, data)
    void client.invalidateQueries({ queryKey: ['auth', 'config'] })
    toast.success(m.admin_auth_saved())
  } })
  const smsLabels: Record<keyof AuthPolicy['sms'], string> = {
    ttlSeconds: m.admin_auth_ttlSeconds(), cooldownSeconds: m.admin_auth_cooldownSeconds(), maxAttempts: m.admin_auth_maxAttempts(),
    phoneHourlyLimit: m.admin_auth_phoneHourlyLimit(), phoneDailyLimit: m.admin_auth_phoneDailyLimit(), ipHourlyLimit: m.admin_auth_ipHourlyLimit(), ipDailyLimit: m.admin_auth_ipDailyLimit(), globalDailyLimit: m.admin_auth_globalDailyLimit(),
  }
  const flags = [
    ['passwordLoginEnabled', m.admin_auth_passwordLoginEnabled()], ['smsLoginEnabled', m.admin_auth_smsLoginEnabled()],
    ['registrationEnabled', m.admin_auth_registrationEnabled()], ['passwordRegistrationEnabled', m.admin_auth_passwordRegistrationEnabled()], ['smsRegistrationEnabled', m.admin_auth_smsRegistrationEnabled()],
  ] as const
  const numberField = (label: string, value: number, onChange: (value: number) => void, min = 1, max = 1000000) => <div className="grid min-w-0 gap-2 text-xs text-muted-foreground" key={label}><span>{label}</span><NumberStepper ariaLabel={label} min={min} max={max} value={value} onChange={next => onChange(next ?? min)} /></div>
  return <form className="grid min-w-0 gap-4" onInvalidCapture={event => {
    const group = (event.target as HTMLElement).closest('[data-policy-group]')?.getAttribute('data-policy-group')
    if (group) setTab(group)
  }} onSubmit={e => {
    e.preventDefault(); const parsed = AuthPolicySchema.safeParse(policy); setValidation(!parsed.success)
    if (parsed.success && reason.trim().length >= 2 && !mutation.isPending) mutation.mutate({ policy: parsed.data, revision: overview.revision, reason: reason.trim() })
  }}>
    <Tabs value={tab} onValueChange={setTab}>
      <TabsList aria-label={m.admin_auth_policy()} className="w-full">
        {([['access', m.admin_auth_tab_access()], ['sms', m.admin_auth_tab_sms()], ['protection', m.admin_auth_tab_protection()]] as const).map(([value, label]) =>
          <TabsTrigger key={value} value={value} className="flex-1">{label}</TabsTrigger>)}
      </TabsList>
    </Tabs>
    <fieldset className="contents" disabled={mutation.isPending}>
      <div data-policy-group="access" className={tab === 'access' ? 'grid gap-4' : 'hidden'}>
      <Section title={m.admin_auth_methods()} hint={m.admin_auth_methods_hint()}>
        <div className="grid gap-x-8 gap-y-4 sm:grid-cols-2">{flags.map(([key, label]) => <label className="flex items-center justify-between gap-4 text-sm" key={key}>
          <span>{label}{key.startsWith('sms') && !overview.capabilities.sms ? <span className="ml-2 text-xs text-muted-foreground">{m.admin_auth_not_ready()}</span> : null}</span>
          <Switch checked={policy[key]} disabled={key.startsWith('sms') && !overview.capabilities.sms} onCheckedChange={value => setPolicy(p => ({ ...p, [key]: value }))} />
        </label>)}</div>
      </Section>
      <Section title={m.admin_auth_captcha()} hint={m.admin_auth_captcha_hint()}>
        <RadioGroup aria-label={m.admin_auth_captcha()} className="gap-2" onValueChange={provider => setPolicy(p => ({ ...p, captchaProvider: provider as typeof p.captchaProvider }))} value={policy.captchaProvider}>{(['altcha', 'aliyun', 'off'] as const).map(provider => <label className={`flex min-h-8 cursor-pointer items-center gap-3 rounded-md px-2 py-1.5 text-sm ${policy.captchaProvider === provider ? 'bg-accent' : 'hover:bg-accent'}`} key={provider}>
          <RadioGroupItem disabled={provider !== 'off' && !overview.capabilities[provider]} value={provider} />
          <span>{provider === 'altcha' ? m.admin_auth_captcha_altcha() : provider === 'aliyun' ? m.admin_auth_captcha_aliyun() : m.admin_auth_captcha_off()}</span>
          {provider !== 'off' && !overview.capabilities[provider] ? <span className="ml-auto text-xs text-muted-foreground">{m.admin_auth_not_ready()}</span> : null}
        </label>)}</RadioGroup>
      </Section>
      </div>
      <div data-policy-group="sms" className={tab === 'sms' ? 'grid gap-4' : 'hidden'}>
      <Section title={m.admin_auth_sms()}><div className="grid grid-cols-2 gap-4">{(Object.keys(smsLabels) as (keyof AuthPolicy['sms'])[]).map(key => numberField(smsLabels[key], policy.sms[key], value => setPolicy(p => ({ ...p, sms: { ...p.sms, [key]: value } })), key === 'ttlSeconds' || key === 'cooldownSeconds' ? 60 : 1, key === 'ttlSeconds' || key === 'cooldownSeconds' ? 600 : key === 'maxAttempts' ? 10 : 1000000))}</div></Section>
      </div>
      <div data-policy-group="protection" className={tab === 'protection' ? 'grid gap-4 xl:grid-cols-2' : 'hidden'}>
        <Section title={m.admin_auth_registration_ip()}>{numberField(m.admin_auth_limit(), policy.registrationIp.limit, value => setPolicy(p => ({ ...p, registrationIp: { ...p.registrationIp, limit: value } })))}{numberField(m.admin_auth_windowMinutes(), policy.registrationIp.windowMinutes, value => setPolicy(p => ({ ...p, registrationIp: { ...p.registrationIp, windowMinutes: value } })))}{numberField(m.admin_auth_blockMinutes(), policy.registrationIp.blockMinutes, value => setPolicy(p => ({ ...p, registrationIp: { ...p.registrationIp, blockMinutes: value } })))}</Section>
        <Section title={m.admin_auth_lockout()}><label className="flex items-center justify-between gap-2 text-xs">{m.admin_auth_enabled()}<Switch checked={policy.passwordLockout.enabled} onCheckedChange={enabled => setPolicy(p => ({ ...p, passwordLockout: { ...p.passwordLockout, enabled } }))} /></label>{numberField(m.admin_auth_threshold(), policy.passwordLockout.threshold, value => setPolicy(p => ({ ...p, passwordLockout: { ...p.passwordLockout, threshold: value } })))}{numberField(m.admin_auth_windowMinutes(), policy.passwordLockout.windowMinutes, value => setPolicy(p => ({ ...p, passwordLockout: { ...p.passwordLockout, windowMinutes: value } })))}{numberField(m.admin_auth_durationMinutes(), policy.passwordLockout.durationMinutes, value => setPolicy(p => ({ ...p, passwordLockout: { ...p.passwordLockout, durationMinutes: value } })))}</Section>
      </div>
      <Collapsible className="text-xs text-muted-foreground">
        <CollapsibleTrigger className="group flex h-8 w-full items-center gap-1.5 rounded-md px-1 text-left transition-colors hover:bg-accent hover:text-foreground">
          <ChevronRight aria-hidden="true" className="size-3.5 transition-transform group-data-[state=open]:rotate-90" />{m.admin_auth_system_protection()}
        </CollapsibleTrigger>
        <CollapsibleContent><p className="m-0 px-1 py-2 leading-5">{m.admin_auth_fixed_hint()}</p></CollapsibleContent>
      </Collapsible>
      <div className="grid gap-3 border-t border-border pt-4">
        <label className="grid gap-2 text-xs font-medium">{m.admin_auth_reason()}<Input aria-describedby="auth-change-note-hint" maxLength={500} minLength={2} onChange={e => setReason(e.target.value)} placeholder={m.admin_auth_reason_hint()} required value={reason} /></label><p id="auth-change-note-hint" className="m-0 text-xs leading-5 text-muted-foreground">{m.admin_auth_reason_description()}</p>
        {validation || mutation.isError ? <p className="m-0 text-xs text-destructive" role="alert">{mutation.isError ? getErrorMessage(mutation.error) : m.admin_auth_invalid()}</p> : null}
        <div className="flex flex-wrap items-center justify-between gap-3"><span className="text-xs text-muted-foreground">{overview.source === 'database' ? m.admin_auth_db() : m.admin_auth_env()}</span><Button disabled={mutation.isPending || reason.trim().length < 2} type="submit">{mutation.isPending ? m.admin_auth_saving() : m.admin_auth_save()}</Button></div>
      </div>
    </fieldset>
  </form>
}

export function AdminAuthPanel() {
  const m = useMessages()
  const { user } = useAuth()
  const query = useQuery({ queryKey: authAdminKeys.settings, queryFn: getAdminAuthSettings, enabled: user?.role === 'admin', refetchOnWindowFocus: false })
  const data = query.data
  return <AdminPageShell title={m.admin_auth_title()} description={m.admin_auth_desc()}>
    {query.isError ? <p className="text-sm text-destructive" role="alert">{getErrorMessage(query.error)}</p> : null}
    {data ? <>
      <div className="grid items-start gap-4 lg:grid-cols-[minmax(0,1.35fr)_minmax(0,1fr)]">
        <div className="grid min-w-0 gap-4">
          {/* Today's SMS spend first: it is the number that runs out. Refresh lives with what it refreshes. */}
          <section className="grid gap-3 rounded-md border border-border px-5 py-4">
            <div className="flex items-center gap-2">
              <MessageSquare aria-hidden="true" className="size-4 text-muted-foreground" />
              <h2 className="m-0 text-sm font-medium text-foreground">{m.admin_auth_global()}</h2>
              <span className="ml-auto text-xs text-muted-foreground">{m.admin_auth_usage()}</span>
              <Button aria-label={m.admin_auth_refresh()} disabled={query.isFetching} onClick={() => void query.refetch()} size="icon-xs" title={m.admin_auth_refresh()} variant="ghost">
                <RefreshCw aria-hidden="true" className={query.isFetching ? 'animate-spin' : undefined} />
              </Button>
            </div>
            <div className="flex items-baseline gap-1.5 tabular-nums">
              <strong className="text-xl font-semibold text-foreground">{data.globalUsage.count.toLocaleString()}</strong>
              <span className="text-sm text-muted-foreground">/ {data.globalUsage.limit.toLocaleString()}</span>
            </div>
            <div className="h-1 overflow-hidden rounded-full bg-surface-container-highest"><div className={`h-full rounded-full ${data.globalUsage.limited ? 'bg-destructive' : 'bg-foreground-quaternary'}`} style={{ width: `${Math.min(100, data.globalUsage.count / data.globalUsage.limit * 100)}%` }} /></div>
            <p className="m-0 text-xs leading-5 text-muted-foreground">
              {m.admin_auth_reset_time()} · {data.globalUsage.expiresAt ? new Date(data.globalUsage.expiresAt).toLocaleString() : m.admin_auth_idle()}
              <span className="block">{m.admin_auth_usage_hint()}</span>
            </p>
          </section>
          <PolicyEditor key={data.revision} overview={data} />
        </div>
        <div className="grid min-w-0 gap-4">
          <div className="rounded-md border border-border px-5 py-4"><AdminIpLimits /></div>
          <Section title={m.admin_auth_history()}>
            {data.recentChanges.length ? <div className="grid">{data.recentChanges.map(change => <div className="grid gap-0.5 border-b border-border-subtle py-2.5 last:border-0" key={change.id}>
              <p className="m-0 text-caption text-foreground">{change.reason}</p>
              <p className="m-0 text-xs text-muted-foreground tabular-nums" title={change.actorId ?? undefined}>{new Date(change.at).toLocaleString()}</p>
            </div>)}</div> : <p className="m-0 text-xs text-muted-foreground">{m.admin_auth_no_history()}</p>}
          </Section>
        </div>
      </div>
    </> : query.isPending ? <p className="text-sm text-muted-foreground" role="status">{m.auth_config_loading()}</p> : null}
  </AdminPageShell>
}
