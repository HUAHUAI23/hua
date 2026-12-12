import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { PaymentMethodView } from '@mina/contracts/modules/payments'
import { formatDateTime } from '@mina/i18n'
import { Loader2, MoreHorizontal, QrCode, Trash2 } from 'lucide-react'
import { toast } from 'sonner'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@mina/ui/components/alert-dialog'
import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { Skeleton } from '@mina/ui/components/skeleton'
import { Switch } from '@mina/ui/components/switch'
import { cn } from '@mina/ui/lib/utils'

import { useI18n } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { useAuth } from '../../auth/components/auth-provider'
import { AdminPageShell } from '../../admin/components/AdminPageShell'
import { deletePaymentMethod, listPaymentMethods, setPaymentMethodEnabled, testPaymentMethod } from '../api/payments.client'
import { paymentKeys } from '../api/payments-keys'
import { AlipayMethodDialog } from './alipay-method-dialog'
import { WechatPayMethodDialog } from './wechat-pay-method-dialog'

const statusDotClassName: Record<PaymentMethodView['status'], string> = {
  ok: 'bg-success',
  untested: 'bg-foreground-quaternary',
  failing: 'bg-destructive',
}

/** "2021…0001": enough to tell two applications apart. */
const maskAppId = (appId: string) => appId.length > 8 ? `${appId.slice(0, 4)}…${appId.slice(-4)}` : appId

export function AdminPaymentMethodsPanel() {
  const { messages: m } = useI18n()
  const { user } = useAuth()
  const query = useQuery({ queryKey: paymentKeys.methods(), queryFn: listPaymentMethods, enabled: user?.role === 'admin', refetchOnWindowFocus: false })
  const [editing, setEditing] = useState<{ method?: PaymentMethodView; provider?: 'alipay' | 'wechat_pay' } | undefined>(undefined)
  const methods = query.data?.items.filter(method => method.provider === 'alipay' || method.provider === 'wechat_pay') ?? []

  return <AdminPageShell title={m.payment_methods_title()} description={m.payment_methods_description()}>
    {query.data && !query.data.secretsAvailable ? <p role="status" className="m-0 max-w-3xl rounded-md bg-muted px-4 py-2.5 text-xs leading-5 text-foreground-secondary">{m.payment_secrets_unavailable()}</p> : null}
    {query.isPending ? <Skeleton className="h-24 max-w-3xl" /> : null}
    {query.isError ? <div role="alert" className="flex max-w-3xl flex-wrap items-center gap-3 rounded-md border border-destructive/20 px-4 py-3 text-sm text-destructive">
      {getErrorMessage(query.error)}<Button variant="outline" size="sm" onClick={() => void query.refetch()}>{m.settings_retry()}</Button>
    </div> : null}

    {query.data ? <div className="grid max-w-3xl gap-3">
      {methods.length ? <ul className="m-0 list-none rounded-md border border-border p-0">
        {methods.map((method, index) => <MethodRow key={method.id} method={method} first={index === 0} onEdit={() => setEditing({ method, provider: method.provider === 'wechat_pay' ? 'wechat_pay' : 'alipay' })} />)}
      </ul> : null}
      {!methods.some(method => method.provider === 'alipay') ? <EmptyState provider="alipay" onAdd={() => setEditing({ provider: 'alipay' })} disabled={!query.data.secretsAvailable} /> : null}
      {!methods.some(method => method.provider === 'wechat_pay') ? <EmptyState provider="wechat_pay" onAdd={() => setEditing({ provider: 'wechat_pay' })} disabled={!query.data.secretsAvailable} /> : null}
    </div> : null}

    {editing?.provider === 'alipay' ? <AlipayMethodDialog key={editing.method?.id ?? 'alipay-new'} method={editing.method?.provider === 'alipay' ? editing.method : undefined} open onClose={() => setEditing(undefined)} /> : null}
    {editing?.provider === 'wechat_pay' ? <WechatPayMethodDialog key={editing.method?.id ?? 'wechat-new'} method={editing.method?.provider === 'wechat_pay' ? editing.method : undefined} open onClose={() => setEditing(undefined)} /> : null}
  </AdminPageShell>
}

function EmptyState({ provider, onAdd, disabled }: { provider: 'alipay' | 'wechat_pay'; onAdd(): void; disabled: boolean }) {
  const { messages: m } = useI18n()
  const wechat = provider === 'wechat_pay'
  return <div className="flex flex-wrap items-center gap-4 rounded-md border border-border px-5 py-4">
    <span className="grid size-9 place-items-center rounded-md bg-muted"><QrCode aria-hidden="true" className="size-4 text-muted-foreground" /></span>
    <span className="grid flex-1 gap-0.5">
      <span className="text-sm font-medium text-foreground">{wechat ? m.payment_wechat_name() : m.payment_alipay_name()}</span>
      <span className="text-xs leading-5 text-muted-foreground">{wechat ? m.payment_wechat_empty_hint() : m.payment_alipay_empty_hint()}</span>
    </span>
    <Button disabled={disabled} onClick={onAdd}>{wechat ? m.payment_wechat_configure() : m.payment_alipay_configure()}</Button>
  </div>
}

function MethodRow({ method, first, onEdit }: { method: PaymentMethodView; first: boolean; onEdit(): void }) {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const [confirmDelete, setConfirmDelete] = useState(false)
  const refresh = () => queryClient.invalidateQueries({ queryKey: paymentKeys.methods() })
  const toggle = useMutation({
    mutationFn: (enabled: boolean) => setPaymentMethodEnabled(method.id, { enabled, expectedRevision: method.revision }),
    onSuccess: async next => { await refresh(); toast.success(next.enabled ? m.payment_method_enabled() : m.payment_method_disabled()) },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const test = useMutation({
    mutationFn: () => testPaymentMethod(method.id),
    onSuccess: async result => {
      await refresh()
      if (result.ok) toast.success(method.provider === 'wechat_pay' ? m.payment_wechat_test_ok() : m.payment_test_ok())
      else toast.error(m.payment_test_failed({ code: result.errorCode ?? '' }), { description: result.detail })
    },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const remove = useMutation({
    mutationFn: () => deletePaymentMethod(method.id, method.revision),
    onSuccess: async () => { setConfirmDelete(false); await refresh(); toast.success(m.payment_method_deleted()) },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const status = method.status === 'ok' ? m.payment_status_ok() : method.status === 'failing' ? m.payment_status_failing({ code: method.lastErrorCode ?? '' }) : m.payment_status_untested()
  return <li className={cn('flex flex-wrap items-center gap-x-4 gap-y-2 px-5 py-4', !first && 'border-t border-border')}>
    <span className="grid size-9 place-items-center rounded-md bg-muted"><QrCode aria-hidden="true" className="size-4 text-muted-foreground" /></span>
    <span className="grid min-w-0 flex-1 gap-1">
      <span className="flex flex-wrap items-center gap-2">
        <span className="text-sm font-medium text-foreground">{method.name}</span>
        {method.environment === 'sandbox' ? <Badge variant="outline" className="text-micro font-normal text-warning">{m.payment_environment_sandbox()}</Badge> : null}
        {!method.enabled ? <Badge variant="outline" className="text-micro font-normal text-muted-foreground">{m.payment_method_off()}</Badge> : null}
      </span>
      <span className="flex flex-wrap items-center gap-x-3 gap-y-0.5 text-xs text-muted-foreground tabular-nums">
        <span>App ID {maskAppId(method.config.appId)}</span>
        {method.keyPreview ? <span>{m.payment_key_fingerprint({ preview: method.keyPreview })}</span> : <span className="text-warning">{m.payment_keys_missing()}</span>}
        <span className="flex items-center gap-1.5" title={method.checkedAt ? formatDateTime(method.checkedAt, locale) : undefined}>
          <span aria-hidden="true" className={cn('size-1.5 rounded-full', statusDotClassName[method.status])} />{status}
        </span>
      </span>
      {!method.config.notifyUrl ? <span className="text-xs leading-5 text-muted-foreground">{m.payment_notify_missing()}</span> : null}
    </span>
    <span className="flex items-center gap-2">
      <Button variant="ghost" size="sm" disabled={test.isPending || !method.keyPreview} onClick={() => test.mutate()}>
        {test.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.payment_test()}
      </Button>
      <Button variant="ghost" size="sm" onClick={onEdit}>{m.payment_edit()}</Button>
      <Switch checked={method.enabled} disabled={toggle.isPending || (!method.enabled && !method.keyPreview)} aria-label={m.payment_method_toggle({ name: method.name })}
        onCheckedChange={enabled => toggle.mutate(enabled)} />
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon-sm" aria-label={m.payment_more()}><MoreHorizontal aria-hidden="true" /></Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-44 p-1">
          <DropdownMenuItem className="h-8 gap-2 rounded-sm px-2 text-sm text-destructive focus:text-destructive" onSelect={() => setConfirmDelete(true)}>
            <Trash2 aria-hidden="true" />{m.payment_delete()}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
    </span>
    <AlertDialog open={confirmDelete} onOpenChange={open => { if (!remove.isPending) setConfirmDelete(open) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.payment_delete_title({ name: method.name })}</AlertDialogTitle>
          <AlertDialogDescription>{m.payment_delete_description()}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>{m.settings_cancel()}</AlertDialogCancel>
          <AlertDialogAction disabled={remove.isPending} onClick={event => { event.preventDefault(); remove.mutate() }}>
            {remove.isPending ? <Loader2 aria-hidden="true" className="animate-spin" /> : null}{m.payment_delete_confirm()}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </li>
}
