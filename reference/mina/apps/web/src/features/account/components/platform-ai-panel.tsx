import { useEffect, useState } from 'react'
import { Loader2 } from 'lucide-react'
import { toast } from 'sonner'
import { Button } from '@mina/ui/components/button'
import { Switch } from '@mina/ui/components/switch'
import { Checkbox } from '@mina/ui/components/checkbox'
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from '@mina/ui/components/table'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../app/i18n-provider'
import { getErrorMessage } from '../../../lib/http'
import { useAuth } from '../../auth/components/auth-provider'
import { AdminPageShell } from '../../admin/components/AdminPageShell'
import { SettingsRow, SettingsSection } from '../../../components/settings/settings-rows'
import { usePlatformAiReadiness, useUpdatePlatformAiSettings } from '../hooks/use-ai-credentials'

export function PlatformAiPanel() {
  const m = useMessages(); const { user } = useAuth()
  const readiness = usePlatformAiReadiness(user?.role === 'admin'); const mutation = useUpdatePlatformAiSettings()
  const [enabled, setEnabled] = useState(true); const [force, setForce] = useState(false)
  useEffect(() => { if (readiness.data) { setEnabled(readiness.data.settings.systemCredentialsEnabled); setForce(false) } }, [readiness.data])
  const changed = readiness.data && enabled !== readiness.data.settings.systemCredentialsEnabled
  const gaps = readiness.data && (Object.values(readiness.data.missingByCapability).some(Boolean) || Object.values(readiness.data.invalidByCapability).some(Boolean) || readiness.data.activeSystemTaskCount > 0)
  return <AdminPageShell title={m.platform_ai_title()} description={m.platform_ai_description()}>
    {readiness.isPending ? <p role="status" className="flex items-center gap-2 text-sm text-muted-foreground"><Loader2 size={18} className="animate-spin" />{m.ai_credentials_loading()}</p> : null}
    {readiness.isError ? <div role="alert" className="rounded-md border border-destructive/20 p-5 text-sm text-destructive">{getErrorMessage(readiness.error)}<Button className="ml-3" variant="outline" onClick={() => void readiness.refetch()}>{m.settings_retry()}</Button></div> : null}
    {readiness.data ? <form className="grid max-w-4xl gap-6" onSubmit={event => {
      event.preventDefault(); if (!readiness.data || !changed) return
      if (!enabled && !window.confirm(m.platform_ai_disable_confirm())) return
      mutation.mutate({ systemCredentialsEnabled: enabled, expectedRevision: readiness.data.settings.revision, force: !enabled && force }, { onSuccess: () => toast.success(m.settings_saved()) })
    }}>
      <SettingsSection title={m.ai_service_platform()} description={m.ai_platform_hint()}>
        <SettingsRow label={m.ai_service_platform()} description={m.platform_ai_active_tasks({ count: readiness.data.activeSystemTaskCount })}>
          <Switch aria-label={m.ai_service_platform()} checked={enabled} disabled={mutation.isPending} onCheckedChange={value => { setEnabled(value); setForce(false) }} />
        </SettingsRow>
      </SettingsSection>
      <SettingsSection title={m.platform_readiness_title()} description={m.platform_readiness_hint()}>
        <Table>
          <TableHeader><TableRow className="hover:bg-transparent">
            <TableHead className="h-9 px-4 text-xs font-normal text-muted-foreground">{m.ai_step_use()}</TableHead>
            <TableHead className="h-9 px-4 text-right text-xs font-normal text-muted-foreground">{m.platform_users_missing()}</TableHead>
            <TableHead className="h-9 px-4 text-right text-xs font-normal text-muted-foreground">{m.platform_users_invalid()}</TableHead>
          </TableRow></TableHeader>
          <TableBody>{(['image', 'video', 'llm'] as const).map(capability => <TableRow key={capability} className="hover:bg-transparent">
            <TableCell className="px-4 py-2.5 text-caption text-foreground">{capability === 'image' ? m.ai_credentials_capability_image() : capability === 'video' ? m.ai_credentials_capability_video() : m.ai_credentials_capability_llm()}</TableCell>
            <TableCell className={cn('px-4 py-2.5 text-right text-caption tabular-nums', readiness.data.missingByCapability[capability] ? 'text-foreground' : 'text-muted-foreground')}>{readiness.data.missingByCapability[capability]}</TableCell>
            <TableCell className={cn('px-4 py-2.5 text-right text-caption tabular-nums', readiness.data.invalidByCapability[capability] ? 'text-warning' : 'text-muted-foreground')}>{readiness.data.invalidByCapability[capability]}</TableCell>
          </TableRow>)}</TableBody>
        </Table>
      </SettingsSection>
      {!enabled && changed && gaps ? <div className="grid gap-3 rounded-md bg-muted p-4">
        <p className="m-0 text-sm leading-6 text-foreground-secondary">{m.platform_disable_impact()}</p>
        <label className="flex items-start gap-2 text-sm text-foreground"><Checkbox className="mt-0.5" checked={force} onCheckedChange={value => setForce(value === true)} />{m.platform_ai_force()}</label>
      </div> : null}
      {mutation.isError ? <p role="alert" className="m-0 rounded-md bg-destructive/5 p-4 text-sm text-destructive">{getErrorMessage(mutation.error)}</p> : null}
      <div className="flex justify-end"><Button type="submit" disabled={mutation.isPending || !changed || (!enabled && Boolean(gaps) && !force)}>{mutation.isPending ? <Loader2 size={16} className="animate-spin" /> : null}{m.platform_ai_apply()}</Button></div>
    </form> : null}
  </AdminPageShell>
}
