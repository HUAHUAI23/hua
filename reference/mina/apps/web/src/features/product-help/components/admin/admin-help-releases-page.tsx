import { useMutation, useQuery, useQueryClient } from '@tanstack/react-query'
import type { AdminHelpReleasesView, AdminHelpVectorView } from '@mina/contracts/modules/product-help'
import { formatDateTime } from '@mina/i18n'
import { Loader2, RotateCcw, Upload } from 'lucide-react'
import { toast } from 'sonner'

import { Badge } from '@mina/ui/components/badge'
import { Button } from '@mina/ui/components/button'
import { Progress } from '@mina/ui/components/progress'
import { Skeleton } from '@mina/ui/components/skeleton'

import { useI18n } from '../../../../app/i18n-provider'
import { SettingsRow, SettingsSection } from '../../../../components/settings/settings-rows'
import { getErrorMessage } from '../../../../lib/http'
import { AdminPageShell } from '../../../admin/components/AdminPageShell'
import { useAdminAccess } from '../../../admin/hooks/use-admin-access'
import { activateHelpRelease, getHelpIndex, getHelpReleases, helpAdminKeys, publishHelpRelease, retryHelpIndex } from '../../api/help-admin.client'
import { localeLabel } from './help-admin-shared'

/** What publishing would change, the releases (any one can be made active again), and the vector index of the active one. */
export function AdminHelpReleasesPage() {
  const { messages: m, locale } = useI18n()
  const allowed = useAdminAccess().operate
  const queryClient = useQueryClient()
  const releases = useQuery({ queryKey: helpAdminKeys.releases(), queryFn: getHelpReleases, enabled: allowed })
  // A build runs in the background; the page follows it while one is under way.
  const index = useQuery({
    queryKey: helpAdminKeys.index(), queryFn: getHelpIndex, enabled: allowed,
    refetchInterval: query => query.state.data?.builds.some(build => build.status === 'queued' || build.status === 'building') || query.state.data?.pendingSpace ? 5000 : false,
  })
  const settle = async (view: AdminHelpReleasesView) => {
    queryClient.setQueryData(helpAdminKeys.releases(), view)
    await queryClient.invalidateQueries({ queryKey: helpAdminKeys.index() })
    await queryClient.invalidateQueries({ queryKey: helpAdminKeys.articles() })
  }
  const publish = useMutation({
    mutationFn: () => publishHelpRelease(releases.data!.activeRevision),
    onSuccess: async view => { await settle(view); toast.success(m.help_admin_published()) },
    onError: error => toast.error(getErrorMessage(error)),
  })
  const activate = useMutation({
    mutationFn: (releaseId: string) => activateHelpRelease(releaseId, releases.data!.activeRevision),
    onSuccess: settle,
    onError: error => toast.error(getErrorMessage(error)),
  })
  const retry = useMutation({
    mutationFn: ({ releaseId, spaceId }: { releaseId: string; spaceId: string }) => retryHelpIndex(releaseId, spaceId),
    onSuccess: (view: AdminHelpVectorView) => queryClient.setQueryData(helpAdminKeys.index(), view),
    onError: error => toast.error(getErrorMessage(error)),
  })

  const data = releases.data
  const changes = data ? data.pending.length + (data.settingsChanged ? 1 : 0) : 0
  return <AdminPageShell access="operate" title={m.help_admin_releases_title()}>
    {releases.isError ? <p role="alert" className="m-0 text-sm text-destructive">{getErrorMessage(releases.error)}</p> : null}
    {releases.isPending && allowed ? <Skeleton className="h-64" /> : null}
    {data ? <div className="grid max-w-4xl gap-8">
      <SettingsSection title={m.help_admin_pending_title()} action={<Button size="sm" disabled={!changes || publish.isPending} onClick={() => publish.mutate()}>
        {publish.isPending ? <Loader2 className="animate-spin" /> : <Upload />}{m.help_admin_publish()}
      </Button>}>
        {!changes ? <div className="px-4 py-3.5 text-sm text-muted-foreground">{m.help_admin_nothing_pending()}</div> : null}
        {data.pending.map(change => <div key={`${change.articleKey}:${change.locale}`} className="flex items-center gap-2 px-4 py-2.5 text-sm">
          <Badge variant={change.change === 'removed' ? 'destructive' : 'outline'}>{change.change === 'added' ? m.help_admin_change_added() : change.change === 'changed' ? m.help_admin_change_changed() : m.help_admin_change_removed()}</Badge>
          <span className="min-w-0 flex-1 truncate">{change.title}</span>
          <span className="font-mono text-xs text-muted-foreground">{change.articleKey}</span>
          <span className="text-xs text-muted-foreground">{localeLabel(m, change.locale)}</span>
        </div>)}
        {data.settingsChanged ? <div className="flex items-center gap-2 px-4 py-2.5 text-sm"><Badge variant="outline">{m.help_admin_change_changed()}</Badge>{m.help_admin_settings_title()}</div> : null}
      </SettingsSection>

      <SettingsSection title={m.help_admin_index_title()}>
        {index.data ? <>
          <SettingsRow label={m.help_admin_vector_model()}>
            <span className="text-sm">{index.data.activeSpace ? `${index.data.activeSpace.model} · ${index.data.activeSpace.dimensions}` : m.help_admin_vector_off()}
              {!index.data.platformEnabled ? <Badge variant="secondary" className="ml-2">{m.help_admin_platform_off()}</Badge> : null}</span>
          </SettingsRow>
          {index.data.pendingSpace ? <SettingsRow label={m.help_admin_vector_pending()}><span className="text-sm">{`${index.data.pendingSpace.model} · ${index.data.pendingSpace.dimensions}`}</span></SettingsRow> : null}
          {index.data.builds.map(build => <SettingsRow key={build.spaceId} label={`${build.model} · ${build.dimensions}`}
            description={build.lastErrorCode ? `${build.lastErrorCode}${build.nextRetryAt ? ` · ${m.help_admin_retry_at({ time: formatDateTime(build.nextRetryAt, locale) })}` : ''}` : undefined}>
            <div className="flex w-full items-center gap-2">
              <Progress value={build.sections ? build.embedded / build.sections * 100 : 0} className="h-1.5 flex-1" />
              <span className="shrink-0 text-xs tabular-nums text-muted-foreground">{build.embedded}/{build.sections}</span>
              <Badge variant={build.status === 'failed' ? 'destructive' : build.status === 'ready' ? 'secondary' : 'outline'}>{
                build.status === 'ready' ? m.help_admin_build_ready() : build.status === 'failed' ? m.help_admin_build_failed() : build.status === 'building' ? m.help_admin_build_building() : m.help_admin_build_queued()}</Badge>
              {build.status === 'failed' ? <Button size="icon-xs" variant="ghost" aria-label={m.help_admin_retry()} onClick={() => retry.mutate({ releaseId: build.releaseId, spaceId: build.spaceId })}><RotateCcw /></Button> : null}
            </div>
          </SettingsRow>)}
        </> : <Skeleton className="m-4 h-10" />}
      </SettingsSection>

      <SettingsSection title={m.help_admin_history_title()}>
        {data.releases.length === 0 ? <div className="px-4 py-3.5 text-sm text-muted-foreground">{m.help_admin_no_releases()}</div> : null}
        {data.releases.map(release => <div key={release.id} className="flex items-center gap-3 px-4 py-2.5 text-sm">
          <span className="w-10 font-mono text-xs text-muted-foreground">#{release.sequence}</span>
          <span className="flex-1">{m.help_admin_release_articles({ count: release.articleCount })}</span>
          <span className="text-xs text-muted-foreground">{formatDateTime(release.createdAt, locale)}</span>
          {release.active ? <Badge>{m.help_admin_active()}</Badge>
            : <Button size="xs" variant="outline" disabled={activate.isPending} onClick={() => activate.mutate(release.id)}>{m.help_admin_activate()}</Button>}
        </div>)}
      </SettingsSection>
    </div> : null}
  </AdminPageShell>
}
