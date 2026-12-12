import { useState } from 'react'
import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import { Globe, Loader2, Plus, RotateCcw, Trash2 } from 'lucide-react'
import { toast } from 'sonner'
import { formatDateTime } from '@mina/i18n'
import { BrowserAccessConfigSchema, BrowserOriginSchema, type BrowserAccessView } from '@mina/contracts/modules/admin'
import { Button } from '@mina/ui/components/button'
import { Input } from '@mina/ui/components/input'
import { useI18n, useMessages } from '../../../app/i18n-provider'
import { ApiClientError, getErrorMessage } from '../../../lib/http'
import { useAuth } from '../../auth/components/auth-provider'
import { getBrowserAccess, resetBrowserAccess, saveBrowserAccess } from '../api/system-settings.client'
import { AdminPageShell } from './AdminPageShell'

const queryKey = ['admin', 'browser-access'] as const

export function AdminBrowserAccessPanel() {
  const m = useMessages()
  const { user } = useAuth()
  const query = useQuery({ queryKey, queryFn: getBrowserAccess, enabled: user?.role === 'admin', refetchOnWindowFocus: false })
  return <AdminPageShell title={m.admin_browser_access_title()} description={m.admin_browser_access_description()}>
    {query.isPending ? <div role="status" className="flex items-center gap-2 py-4 text-sm text-muted-foreground"><Loader2 className="animate-spin" size={18} />{m.ai_credentials_loading()}</div> : null}
    {query.isError ? <div role="alert" className="rounded-md border border-destructive/20 p-5 text-sm text-destructive">{getErrorMessage(query.error)}<Button className="ml-3" variant="outline" onClick={() => void query.refetch()}>{m.settings_retry()}</Button></div> : null}
    {query.data ? <BrowserAccessForm key={query.data.revision} item={query.data} onReload={() => void query.refetch()} /> : null}
  </AdminPageShell>
}

function BrowserAccessForm({ item, onReload }: { item: BrowserAccessView; onReload(): void }) {
  const { messages: m, locale } = useI18n()
  const queryClient = useQueryClient()
  const [rows, setRows] = useState(() => item.config.allowedOrigins.map(value => ({ id: crypto.randomUUID(), value })))
  const [validationError, setValidationError] = useState(false)
  const currentOrigin = window.location.origin
  const parsed = BrowserAccessConfigSchema.safeParse({ allowedOrigins: rows.map(row => row.value) })
  const changed = !parsed.success || JSON.stringify(parsed.data) !== JSON.stringify(item.config)
  const draftHasCurrent = rows.some(row => BrowserOriginSchema.safeParse(row.value).data === currentOrigin)
  const mutation = useMutation({ mutationFn: async (reset: boolean) => {
    if (reset) return resetBrowserAccess(item.revision)
    if (!parsed.success) throw new Error(m.admin_browser_access_invalid())
    return saveBrowserAccess({ expectedRevision: item.revision, config: parsed.data })
  }, onSuccess: response => {
    queryClient.setQueryData(queryKey, response)
    toast.success(m.admin_browser_access_saved())
  } })
  const conflict = mutation.error instanceof ApiClientError && mutation.error.code === 'SYSTEM_SETTINGS_CONFLICT'
  const add = (value: string) => {
    setRows(current => [...current, { id: crypto.randomUUID(), value }])
    setValidationError(false)
  }
  return <form className="grid max-w-3xl gap-5" onSubmit={event => {
    event.preventDefault()
    if (!parsed.success) { setValidationError(true); return }
    setValidationError(false)
    mutation.mutate(false)
  }}>
    <div className="flex flex-wrap items-center justify-between gap-3">
      <div className="flex min-w-0 items-center gap-2 text-sm"><Globe aria-hidden="true" size={16} className="shrink-0 text-muted-foreground" /><span className="break-all">{currentOrigin}</span><span className="shrink-0 text-xs text-muted-foreground">{m.admin_browser_access_current()}</span></div>
      <span className="rounded-sm bg-muted px-2 py-1 text-xs text-muted-foreground">{item.source === 'database' ? m.system_source_database() : m.system_source_env()}</span>
    </div>
    {!item.config.allowedOrigins.includes(currentOrigin) ? <div role="status" className="rounded-md border border-border bg-muted/40 px-4 py-3 text-sm leading-6">{m.admin_browser_access_current_missing()}</div> : null}
    <fieldset disabled={mutation.isPending} className="grid min-w-0 gap-3">
      <legend className="mb-2 text-sm font-semibold">{m.admin_browser_access_origins()}</legend>
      <p id="browser-access-hint" className="m-0 text-xs leading-5 text-muted-foreground">{m.admin_browser_access_origins_hint()}</p>
      <div className="grid gap-2">
        {rows.map((row, index) => <div key={row.id} className="flex min-w-0 items-center gap-2">
          <Input className="min-w-0 flex-1" aria-label={m.admin_browser_access_origin_label({ index: index + 1 })} aria-describedby="browser-access-hint" aria-invalid={validationError && !BrowserOriginSchema.safeParse(row.value).success}
            placeholder={m.admin_browser_access_placeholder()} value={row.value} autoCapitalize="none" spellCheck={false} maxLength={2048}
            onChange={event => { setRows(current => current.map(candidate => candidate.id === row.id ? { ...candidate, value: event.target.value } : candidate)); setValidationError(false) }} />
          <Button type="button" variant="ghost" size="icon-sm" aria-label={m.admin_browser_access_remove({ index: index + 1 })} onClick={() => { setRows(current => current.filter(candidate => candidate.id !== row.id)); setValidationError(false) }}><Trash2 aria-hidden="true" /></Button>
        </div>)}
      </div>
      <div className="flex flex-wrap gap-2">
        <Button type="button" size="sm" variant="outline" disabled={rows.length >= 100} onClick={() => add('')}><Plus aria-hidden="true" />{m.admin_browser_access_add()}</Button>
        {!draftHasCurrent ? <Button type="button" size="sm" variant="ghost" disabled={rows.length >= 100} onClick={() => add(currentOrigin)}>{m.admin_browser_access_add_current()}</Button> : null}
      </div>
    </fieldset>
    <div className="grid gap-2 border-t border-border pt-4 text-xs leading-5 text-muted-foreground">
      <p className="m-0">{m.admin_browser_access_effect_hint()}</p>
      <p className="m-0">{m.admin_browser_access_login_hint()}</p>
      {item.updatedAt ? <p className="m-0">{m.admin_browser_access_updated({ time: formatDateTime(item.updatedAt, locale) })}</p> : null}
      <details><summary className="w-fit cursor-pointer rounded-md py-1 hover:bg-accent">{m.admin_browser_access_defaults()}</summary><ul className="mt-2 list-inside list-disc break-all">{item.defaults.allowedOrigins.map(origin => <li key={origin}>{origin}</li>)}</ul></details>
    </div>
    {validationError || mutation.isError ? <div role="alert" className="text-sm text-destructive">
      {validationError ? m.admin_browser_access_invalid() : conflict ? m.system_revision_conflict() : getErrorMessage(mutation.error)}
      {conflict ? <Button type="button" className="ml-2" size="sm" variant="outline" onClick={onReload}>{m.admin_auth_refresh()}</Button> : null}
    </div> : null}
    <div className="flex flex-wrap items-center justify-between gap-3 border-t border-border pt-4">
      <Button type="button" variant="ghost" size="sm" disabled={mutation.isPending || item.source === 'env'} onClick={() => { setValidationError(false); mutation.mutate(true) }}><RotateCcw aria-hidden="true" />{m.admin_browser_access_restore()}</Button>
      <Button type="submit" disabled={mutation.isPending || !changed}>{mutation.isPending ? <><Loader2 aria-hidden="true" className="animate-spin" />{m.admin_auth_saving()}</> : m.settings_save()}</Button>
    </div>
  </form>
}
