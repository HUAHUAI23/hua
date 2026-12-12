import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AuthLimitStatus } from '@mina/contracts/modules/admin'
import { AuthIpQuerySchema } from '@mina/contracts/modules/admin'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { Dialog, DialogContent, DialogDescription, DialogHeader, DialogTitle, DialogFooter } from '@mina/ui/components/dialog'
import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { useAuth } from '../../auth/components/auth-provider'
import { authAdminKeys, getAdminIpAuth, getAdminUserAuth, resetAdminIpAuth, resetAdminUserAuth } from '../api/admin-auth.client'

export function AuthLimitTable({ limits }: { limits: AuthLimitStatus[] }) {
  const m = useMessages()
  const labels: Record<string, string> = {
    phone_cooldown: m.admin_auth_phone_cooldown(), phone_hour: m.admin_auth_phone_hour(), phone_day: m.admin_auth_phone_day(), phone_verify: m.admin_auth_phone_verify(),
    password_bind: `${m.auth_password_method()} · ${m.admin_auth_phone()}`, password_identifier: m.admin_auth_password_identifier(), password_email: m.admin_auth_password_email(),
    ip_auth: m.admin_auth_ip_auth(), ip_sms_request: m.admin_auth_ip_sms_request(), ip_hour: m.admin_auth_ip_hour(), ip_day: m.admin_auth_ip_day(),
    ip_verify: m.admin_auth_ip_verify(), ip_password: m.admin_auth_ip_password(), ip_captcha: m.admin_auth_ip_captcha(),
  }
  return <div className="overflow-x-auto rounded-lg border border-border"><table className="w-full text-left text-xs">
    <thead className="bg-muted/40 text-muted-foreground"><tr><th className="p-3 font-normal">{m.admin_auth_user()}</th><th className="p-3 font-normal">{m.admin_auth_count()}</th><th className="p-3 font-normal">{m.admin_auth_reset_time()}</th></tr></thead>
    <tbody>{limits.map(l => <tr className="border-t border-border/60" key={l.id}><td className="p-3"><span className="inline-flex items-center gap-2"><span className={`size-1.5 shrink-0 rounded-full ${l.limited ? 'bg-destructive' : 'bg-muted-foreground/40'}`} /><span>{labels[l.id] ?? l.id}</span></span></td><td className={`whitespace-nowrap p-3 tabular-nums ${l.limited ? 'font-medium text-destructive' : ''}`}>{l.count} / {l.limit}</td><td className="whitespace-nowrap p-3 text-muted-foreground">{l.expiresAt ? new Date(l.expiresAt).toLocaleString() : '—'}</td></tr>)}</tbody>
  </table></div>
}

function ResetDialog({ title, description, onReset, onClose }: { title: string; description: string; onReset(reason: string): Promise<unknown>; onClose(): void }) {
  const m = useMessages()
  const [reason, setReason] = useState('')
  const mutation = useMutation({ mutationFn: onReset, onSuccess: onClose })
  return <Dialog onOpenChange={open => { if (!open && !mutation.isPending) onClose() }} open>
    <DialogContent className="sm:max-w-md"><DialogHeader><DialogTitle>{title}</DialogTitle><DialogDescription>{description}</DialogDescription></DialogHeader>
      <form className="grid gap-4" onSubmit={e => { e.preventDefault(); if (reason.trim().length >= 2 && !mutation.isPending) mutation.mutate(reason.trim()) }}>
        <label className="grid gap-2 text-sm">{m.admin_auth_reason()}<Input autoFocus disabled={mutation.isPending} maxLength={500} minLength={2} onChange={e => setReason(e.target.value)} placeholder={m.admin_auth_reason_hint()} required value={reason} /></label>
        {mutation.isError ? <p className="text-sm text-destructive" role="alert">{getErrorMessage(mutation.error)}</p> : null}
        <DialogFooter><Button disabled={mutation.isPending} onClick={onClose} type="button" variant="ghost">{m.admin_auth_cancel()}</Button><Button disabled={mutation.isPending || reason.trim().length < 2} type="submit">{m.admin_auth_confirm()}</Button></DialogFooter>
      </form>
    </DialogContent>
  </Dialog>
}

export function AdminIpLimits({ initialIp = '' }: { initialIp?: string }) {
  const m = useMessages()
  const { user } = useAuth()
  const client = useQueryClient()
  const [input, setInput] = useState(initialIp)
  const [ip, setIp] = useState(initialIp)
  const [reset, setReset] = useState(false)
  const query = useQuery({ queryKey: authAdminKeys.ip(ip), queryFn: () => getAdminIpAuth(ip), enabled: user?.role === 'admin' && AuthIpQuerySchema.safeParse({ ip }).success, staleTime: 0 })
  return <section className="grid min-w-0 gap-3">
    <h3 className="m-0 text-sm font-semibold">{m.admin_auth_ip_title()}</h3>
    <p className="m-0 text-xs leading-5 text-muted-foreground">{m.admin_auth_ip_hint()}</p>
    <form className="flex gap-2" onSubmit={e => { e.preventDefault(); if (AuthIpQuerySchema.safeParse({ ip: input.trim() }).success) { setIp(input.trim()); if (input.trim() === ip) void query.refetch() } }}><Input aria-label="IP" className="min-w-0 font-mono text-xs" onChange={e => setInput(e.target.value)} placeholder={m.admin_auth_ip_placeholder()} value={input} /><Button disabled={!AuthIpQuerySchema.safeParse({ ip: input.trim() }).success || query.isFetching} type="submit" variant="outline">{m.admin_auth_lookup()}</Button></form>
    {query.isFetching ? <p className="m-0 text-xs text-muted-foreground" role="status">{m.auth_config_loading()}</p> : null}
    {query.isError ? <p className="text-sm text-destructive" role="alert">{getErrorMessage(query.error)}</p> : null}
    {query.data ? <>
      <div className="flex flex-wrap justify-between gap-2 rounded-lg bg-muted/40 p-3 text-xs"><span>{m.admin_auth_ip_attempts()} · {query.data.registrationAttempts} / {query.data.registrationLimit}</span><span>{m.admin_auth_ip_block()} · {query.data.blockedUntil ? new Date(query.data.blockedUntil).toLocaleString() : m.admin_auth_not_locked()}</span></div>
      <AuthLimitTable limits={query.data.limits} />
      <Button className="justify-self-start" onClick={() => setReset(true)} size="sm" variant="outline">{m.admin_auth_ip_reset()}</Button>
    </> : null}
    {reset ? <ResetDialog title={m.admin_auth_ip_reset()} description={`${ip} — ${m.admin_auth_ip_shared()}`} onClose={() => setReset(false)} onReset={async reason => {
      const data = await resetAdminIpAuth({ ip, reason }); client.setQueryData(authAdminKeys.ip(ip), data); await client.invalidateQueries({ queryKey: authAdminKeys.settings })
    }} /> : null}
  </section>
}

export function AdminUserAuthPanel({ userId, embedded = false }: { userId: string; embedded?: boolean }) {
  const m = useMessages()
  const { user } = useAuth()
  const client = useQueryClient()
  const [reset, setReset] = useState<'phone' | 'password'>()
  const [ip, setIp] = useState('')
  const query = useQuery({ queryKey: authAdminKeys.user(userId), queryFn: () => getAdminUserAuth(userId), enabled: user?.role === 'admin' })
  const info = query.data
  return <section className={embedded ? 'grid gap-3' : 'grid gap-3 border-t border-border pt-5'}>
    <div className="flex items-center justify-between">{embedded ? <span /> : <h3 className="text-sm font-semibold">{m.admin_auth_user()}</h3>}<Button disabled={query.isFetching} onClick={() => void query.refetch()} size="xs" variant="ghost">{m.admin_auth_refresh()}</Button></div>
    {query.isError ? <p className="text-xs text-destructive" role="alert">{getErrorMessage(query.error)}</p> : null}
    {info ? <>
      <div className="grid gap-2 text-xs"><div>{m.admin_auth_phone()} · <span className="font-mono">{info.phone ?? m.admin_auth_no_phone()}</span></div><div>{m.admin_auth_locked()} · {info.passwordLockedUntil && Date.parse(info.passwordLockedUntil) > Date.now() ? new Date(info.passwordLockedUntil).toLocaleString() : m.admin_auth_not_locked()} <span className="text-muted-foreground">({m.admin_auth_failed_count()} {info.failedLoginCount})</span></div></div>
      <AuthLimitTable limits={info.limits} />
      <div className="flex flex-wrap gap-2"><Button disabled={!info.phone} onClick={() => setReset('phone')} size="sm" variant="outline">{m.admin_auth_phone_reset()}</Button><Button onClick={() => setReset('password')} size="sm" variant="outline">{m.admin_auth_password_reset()}</Button></div>
      {info.ips.length ? <div className="grid gap-2"><p className="mb-0 mt-2 text-xs text-muted-foreground">{m.admin_auth_related_ips()}</p><div className="flex flex-wrap gap-2">{info.ips.map(address => <Button className="font-mono" key={address} onClick={() => setIp(address)} size="xs" type="button" variant="outline">{address}</Button>)}</div></div> : null}
      {ip ? <AdminIpLimits initialIp={ip} key={ip} /> : null}
    </> : query.isPending ? <p className="text-xs text-muted-foreground">{m.auth_config_loading()}</p> : null}
    {reset ? <ResetDialog title={reset === 'phone' ? m.admin_auth_phone_reset() : m.admin_auth_password_reset()} description={m.admin_auth_user_reset_hint()} onClose={() => setReset(undefined)} onReset={async reason => {
      const data = await resetAdminUserAuth(userId, { scope: reset, reason }); client.setQueryData(authAdminKeys.user(userId), data)
      await client.invalidateQueries({ queryKey: ['admin', 'users'] }); await client.invalidateQueries({ queryKey: authAdminKeys.settings })
    }} /> : null}
  </section>
}
