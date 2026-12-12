import { useState } from 'react'
import { Loader2, MoreHorizontal, Plus } from 'lucide-react'
import { toast } from 'sonner'
import type { PlatformChannel, SystemProvider, SystemSettingsOverview } from '@mina/contracts/modules/admin'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { Button } from '@mina/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Switch } from '@mina/ui/components/switch'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../../app/i18n-provider'
import { effectiveUpstream, isBundleUpstream } from '@mina/contracts/schemas/ai-upstreams'
import { upstreamTitle } from '../../../../components/settings/ai-upstreams'
import { useNames } from '../../../../components/settings/bundle-fields'
import { cooldownText, errorCodeFault, faultLabel } from '../../../../components/settings/channel-health'
import { channelTone, sharePercents } from '../../../../components/settings/traffic-split'
import { getErrorMessage } from '../../../../lib/http'
import { connectionDiagnostic, isConnectionNotice } from '../../../account/domain/connection-diagnostics'
import { deletePlatformChannel, testPlatformChannel, updatePlatformChannel } from '../../api/system-settings.client'
import { PlatformBundleDialog, platformBundleUse, type PlatformBundle } from './bundle-dialog'
import { platformBundles } from './bundle-panel'
import { ChannelDialog } from './channel-dialog'
import { useAiServices, useAiServicesMutation } from './use-ai-services'
import { INTEGRATED_MEDIA_MODELS } from '@mina/contracts/modules/tasks/model-display-names'
import { MediaReviewLine } from '../../../media-review/components/MediaReviewLine'
import { useMediaReviewBindings } from '../../../media-review/hooks/use-media-review'

type Status = { tone: string; text: string; detail?: string }

const hostOf = (url: string): string => { try { return new URL(url).host } catch { return url } }

/** Volcengine video is where real-person registration applies; other families never need it. */
const servesVolcengineVideo = (channel: PlatformChannel): boolean => channel.provider === 'volcengine'
  && INTEGRATED_MEDIA_MODELS.some(item => item.provider === 'volcengine' && item.capability === 'video' && (!channel.models.length || channel.models.includes(item.model)))

/** One line a person can act on: paused, cooling and when it retries, failing and why, or fine. */
const channelStatus = (channel: PlatformChannel, m: ReturnType<typeof useMessages>): Status => {
  if (!channel.enabled) return { tone: 'bg-foreground-faint', text: m.system_channel_paused() }
  const cooling = cooldownText(channel.health, m)
  if (cooling) return { tone: 'bg-warning', text: m.system_channel_status_cooling({ time: cooling }), ...(channel.health.fault ? { detail: faultLabel(channel.health.fault, m) } : {}) }
  const failedLast = channel.lastErrorAt && (!channel.lastSuccessAt || channel.lastErrorAt > channel.lastSuccessAt)
  if (failedLast && channel.lastErrorCode) return { tone: 'bg-destructive', text: m.system_channel_status_error({ reason: faultLabel(errorCodeFault(channel.lastErrorCode), m) }) }
  if (channel.lastSuccessAt || channel.traffic.success) return { tone: 'bg-success', text: m.system_channel_status_healthy() }
  return { tone: 'bg-foreground-faint', text: m.system_channel_status_idle() }
}

/**
 * The provider's channels: who serves, what share each takes by default, and how each is doing.
 * Pausing is one switch; everything else is in the row's menu.
 */
export function ChannelList({ provider, providerName, channels, traffic }: {
  provider: SystemProvider
  providerName: string
  channels: readonly PlatformChannel[]
  traffic: SystemSettingsOverview['traffic']
}) {
  const m = useMessages()
  const [dialog, setDialog] = useState<{ channel?: PlatformChannel }>()
  const [managing, setManaging] = useState<PlatformBundle>()
  const overview = useAiServices().data
  const reviewBindings = useMediaReviewBindings('platform')
  const bundleUseNames = useNames(m)
  /** The bundle a channel was opened by: it is edited and removed there, with the others of its key. */
  const bundleOf = (channel: PlatformChannel) => channel.bundleId && overview ? platformBundles(overview).find(bundle => bundle.id === channel.bundleId) : undefined
  const [deleting, setDeleting] = useState<PlatformChannel>()
  const [testing, setTesting] = useState<string>()
  const toggle = useAiServicesMutation((channel: PlatformChannel) => updatePlatformChannel(channel.id, { expectedRevision: channel.revision, enabled: !channel.enabled }))
  const remove = useAiServicesMutation((channel: PlatformChannel) => deletePlatformChannel(channel.id, channel.revision))
  const live = channels.filter(channel => channel.enabled)
  const shares = sharePercents(channels.map(channel => channel.enabled ? channel.weight : 0))
  const fromEnvironment = channels.length > 0 && channels.every(channel => channel.origin === 'env')
  const test = async (channel: PlatformChannel) => {
    setTesting(channel.id)
    try {
      const result = await testPlatformChannel(channel.id)
      if (result.ok) toast.success(m.system_channel_test_passed({ ms: result.latencyMs ?? 0 }))
      else if (isConnectionNotice(result.errorCode)) toast(connectionDiagnostic(result.errorCode, m))
      else toast.error(connectionDiagnostic(result.errorCode ?? 'AI_PROVIDER_UNAVAILABLE', m))
    } catch (failure) { toast.error(getErrorMessage(failure)) } finally { setTesting(undefined) }
  }
  return <section aria-labelledby={`${provider}-channels`} className="grid gap-3">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="grid gap-1">
        <h2 id={`${provider}-channels`} className="m-0 text-sm font-semibold">{m.system_channels_title()} <span className="ml-1 font-normal text-muted-foreground">{channels.length}</span></h2>
        <p className="m-0 max-w-2xl text-xs leading-5 text-muted-foreground">{m.system_channels_hint()}</p>
      </div>
      <Button onClick={() => setDialog({})}><Plus size={16} />{m.system_channel_add()}</Button>
    </div>
    {channels.length ? <ul className="m-0 list-none border-y border-border p-0">
      {channels.map((channel, index) => {
        const status = channelStatus(channel, m)
        const env = channel.origin === 'env'
        const upstream = effectiveUpstream(channel.provider, channel.upstream, channel.baseUrl)
        // A name that already says its channel ("Volcengine · 官方") needs no tag repeating it.
        const bundle = bundleOf(channel)
        const bundleUse = bundle ? platformBundleUse(bundle, channel) : undefined
        const upstreamTag = bundle && bundleUse ? m.ai_bundle_member_tag({ name: upstreamTitle(bundle.upstream, m), use: bundleUseNames[bundleUse] })
          : upstream && !(channel.upstream && isBundleUpstream(channel.upstream) && channel.bundleId) ? upstreamTitle(upstream, m) : undefined
        const showUpstream = upstreamTag && (bundle || !channel.name.includes(upstreamTag))
        const requests = channel.traffic.success + channel.traffic.failure
        return <li key={channel.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 border-b border-border-subtle py-3 last:border-0">
          <div className="flex min-w-0 items-start gap-3">
            <span aria-hidden className={cn('mt-1.5 size-2.5 shrink-0 rounded-xs', channel.enabled && channel.weight > 0 ? channelTone(index) : 'bg-foreground-faint')} />
            <div className="grid min-w-0 gap-1">
              <div className="flex min-w-0 flex-wrap items-center gap-2">
                <h3 className="m-0 max-w-64 truncate text-sm font-medium">{channel.name}</h3>
                {showUpstream ? <span className="rounded-sm bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{upstreamTag}</span> : null}
                {env ? <HoverTooltip label={m.system_channel_env_hint()}><span className="rounded-sm bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{m.system_channel_env()}</span></HoverTooltip> : null}
              </div>
              <p className="m-0 truncate text-xs text-muted-foreground">
                {channel.baseUrl ? `${hostOf(channel.baseUrl)} · ` : upstream ? '' : `${m.system_channel_official()} · `}<span className="font-mono">{channel.keyPreview}</span> · {channel.models.length ? m.system_channel_models_count({ count: channel.models.length }) : m.system_channel_models_all()}
              </p>
              <p className="m-0 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
                <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', status.tone)} />
                <span className={cn('truncate', status.tone === 'bg-destructive' && 'text-destructive', status.tone === 'bg-warning' && 'text-warning')} title={status.detail}>{status.text}</span>
                {requests ? <span className="hidden truncate sm:inline">· {m.system_channel_traffic({ count: requests, minutes: traffic.windowMinutes })}{channel.traffic.failure ? ` · ${m.system_channel_traffic_failures({ count: channel.traffic.failure })}` : ''}</span> : null}
              </p>
              {!env && servesVolcengineVideo(channel) ? <MediaReviewLine binding={reviewBindings.data?.find(binding => binding.connection.id === channel.id)}
                connectionId={channel.id} connectionName={channel.name} scope="platform" upstream={upstream} /> : null}
            </div>
          </div>
          <div className="flex items-center gap-3">
            <span className={cn('w-12 text-right text-sm tabular-nums', shares[index] ? 'text-foreground' : 'text-muted-foreground')}>
              {!channel.enabled ? '—' : shares[index] ? `${shares[index]}%` : m.ai_split_standby()}
            </span>
            {env ? null : <Switch size="sm" aria-label={m.system_channel_toggle({ name: channel.name })} checked={channel.enabled} disabled={toggle.isPending}
              onCheckedChange={() => toggle.mutate(channel, { onError: failure => toast.error(getErrorMessage(failure)) })} />}
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label={m.system_channel_actions({ name: channel.name })}>
                {testing === channel.id ? <Loader2 size={16} className="animate-spin" /> : <MoreHorizontal size={16} />}
              </Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem disabled={!!testing} onSelect={() => void test(channel)}>{m.ai_test()}</DropdownMenuItem>
                {bundle ? <DropdownMenuItem onSelect={() => setManaging(bundle)}>{m.ai_bundle_manage_in({ name: upstreamTitle(bundle.upstream, m) })}</DropdownMenuItem> : env ? null : <>
                  <DropdownMenuItem onSelect={() => setDialog({ channel })}>{m.system_channel_edit_title()}</DropdownMenuItem>
                  <DropdownMenuSeparator />
                  <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(channel)}>{m.system_channel_delete()}</DropdownMenuItem>
                </>}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </li>
      })}
    </ul> : <div className="grid justify-items-start gap-3 border-y border-border py-6">
      <p className="m-0 text-sm text-muted-foreground">{m.system_channel_empty({ provider: providerName })}</p>
    </div>}
    {fromEnvironment ? <p className="m-0 text-xs leading-5 text-muted-foreground">{m.system_channel_env_hint()}</p> : null}
    {traffic.scope === 'replica' && live.length > 1 ? <p className="m-0 text-xs leading-5 text-muted-foreground">{m.system_channel_traffic_scope_replica()}</p> : null}
    {managing ? <PlatformBundleDialog upstream={managing.upstream} bundle={managing} onClose={() => setManaging(undefined)} /> : null}
    {dialog ? <ChannelDialog provider={provider} providerName={providerName} {...(dialog.channel ? { channel: dialog.channel } : {})} onClose={() => setDialog(undefined)} /> : null}
    <AlertDialog open={!!deleting} onOpenChange={open => { if (!open && !remove.isPending) setDeleting(undefined) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.system_channel_delete_title({ name: deleting?.name ?? '' })}</AlertDialogTitle>
          <AlertDialogDescription>{m.system_channel_delete_hint()}</AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={remove.isPending}>{m.settings_cancel()}</AlertDialogCancel>
          <AlertDialogAction variant="destructive" disabled={remove.isPending} onClick={event => {
            event.preventDefault()
            if (deleting) remove.mutate(deleting, { onSuccess: () => { setDeleting(undefined); toast.success(m.settings_saved()) }, onError: failure => toast.error(getErrorMessage(failure)) })
          }}>{remove.isPending ? <Loader2 size={16} className="animate-spin" /> : null}{m.system_channel_delete()}</AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  </section>
}
