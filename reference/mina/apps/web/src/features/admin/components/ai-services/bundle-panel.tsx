import { useState } from 'react'
import { Loader2, MoreHorizontal, Plus } from 'lucide-react'
import { toast } from 'sonner'
import type { PlatformChannel, SystemSettingsOverview } from '@mina/contracts/modules/admin'
import { isBundleUpstream, type AiUpstream, type BundleUse } from '@mina/contracts/schemas/ai-upstreams'
import { AlertDialog, AlertDialogAction, AlertDialogCancel, AlertDialogContent, AlertDialogDescription, AlertDialogFooter, AlertDialogHeader, AlertDialogTitle } from '@mina/ui/components/alert-dialog'
import { Button } from '@mina/ui/components/button'
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from '@mina/ui/components/dropdown-menu'
import { Switch } from '@mina/ui/components/switch'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../../app/i18n-provider'
import { upstreamTitle } from '../../../../components/settings/ai-upstreams'
import { bundleKeyPreview, useNames } from '../../../../components/settings/bundle-fields'
import { cooldownText, errorCodeFault, faultLabel } from '../../../../components/settings/channel-health'
import { getErrorMessage } from '../../../../lib/http'
import { isConnectionNotice } from '../../../account/domain/connection-diagnostics'
import { deletePlatformBundle, testPlatformChannel, updatePlatformBundle } from '../../api/system-settings.client'
import { PlatformBundleDialog, platformBundleUse, type PlatformBundle } from './bundle-dialog'
import { useAiServicesMutation } from './use-ai-services'

/** Every platform bundle of a relay, its channels gathered from all the providers they serve. */
export const platformBundles = (overview: SystemSettingsOverview, upstream?: AiUpstream): PlatformBundle[] => {
  const bundles = new Map<string, PlatformBundle>()
  for (const channel of overview.items.flatMap(item => item.channels)) {
    if (!channel.bundleId || !channel.upstream || !isBundleUpstream(channel.upstream)) continue
    if (upstream && channel.upstream !== upstream) continue
    const bundle = bundles.get(channel.bundleId) ?? { id: channel.bundleId, upstream: channel.upstream, channels: [] }
    bundle.channels.push(channel); bundles.set(channel.bundleId, bundle)
  }
  return [...bundles.values()]
}

/** One line for a bundle, as for a channel: paused, cooling, failing and why, or fine. */
const bundleStatus = (channels: readonly PlatformChannel[], m: ReturnType<typeof useMessages>): { tone: string; text: string } => {
  if (channels.every(channel => !channel.enabled)) return { tone: 'bg-foreground-faint', text: m.ai_bundle_paused_hint() }
  const cooling = channels.map(channel => cooldownText(channel.health, m)).find(Boolean)
  if (cooling) return { tone: 'bg-warning', text: m.system_channel_status_cooling({ time: cooling }) }
  const failing = channels.find(channel => channel.lastErrorCode && channel.lastErrorAt && (!channel.lastSuccessAt || channel.lastErrorAt > channel.lastSuccessAt))
  if (failing?.lastErrorCode) return { tone: 'bg-destructive', text: m.system_channel_status_error({ reason: faultLabel(errorCodeFault(failing.lastErrorCode), m) }) }
  if (channels.some(channel => channel.lastSuccessAt || channel.traffic.success)) return { tone: 'bg-success', text: m.system_channel_status_healthy() }
  return { tone: 'bg-foreground-faint', text: m.system_channel_status_idle() }
}

/**
 * The 蘑菇云 tab: each key the platform holds, the uses it opened and how they are doing. The
 * channels it opened also show under each provider, where their split is set with the others'.
 */
export function BundlePanel({ upstream, overview }: { upstream: AiUpstream; overview: SystemSettingsOverview }) {
  const m = useMessages()
  const names = useNames(m)
  const name = upstreamTitle(upstream, m)
  const bundles = platformBundles(overview, upstream)
  const [dialog, setDialog] = useState<{ bundle?: PlatformBundle }>()
  const [deleting, setDeleting] = useState<PlatformBundle>()
  const [testing, setTesting] = useState<string>()
  const toggle = useAiServicesMutation((bundle: PlatformBundle) => updatePlatformBundle(bundle.id, { enabled: !bundle.channels.some(channel => channel.enabled) }))
  const remove = useAiServicesMutation((bundle: PlatformBundle) => deletePlatformBundle(bundle.id))
  const test = async (bundle: PlatformBundle) => {
    setTesting(bundle.id)
    try {
      let ok = 0
      for (const channel of bundle.channels) {
        const result = await testPlatformChannel(channel.id)
        if (result.ok || isConnectionNotice(result.errorCode)) ok += 1
      }
      const summary = m.ai_bundle_tested({ ok, total: bundle.channels.length })
      if (ok === bundle.channels.length) toast.success(summary); else toast.error(summary)
    } catch (failure) { toast.error(getErrorMessage(failure)) } finally { setTesting(undefined) }
  }
  return <section aria-labelledby={`${upstream}-bundles`} className="grid gap-3">
    <div className="flex flex-wrap items-start justify-between gap-3">
      <div className="grid gap-1">
        <h2 id={`${upstream}-bundles`} className="m-0 text-sm font-semibold">{m.system_channels_title()} <span className="ml-1 font-normal text-muted-foreground">{bundles.length}</span></h2>
        <p className="m-0 max-w-2xl text-xs leading-5 text-muted-foreground">{bundles.length ? m.ai_bundle_add_more_hint() : m.ai_bundle_uses_hint()}</p>
      </div>
      <Button onClick={() => setDialog({})}><Plus size={16} />{m.ai_bundle_add({ name })}</Button>
    </div>
    {bundles.length ? <ul className="m-0 list-none border-y border-border p-0">
      {bundles.map(bundle => {
        const status = bundleStatus(bundle.channels, m)
        const uses = [...new Set(bundle.channels.map(channel => platformBundleUse(bundle, channel)).filter((use): use is BundleUse => Boolean(use)))]
        const enabled = bundle.channels.some(channel => channel.enabled)
        const label = bundle.channels[0]!.name
        return <li key={bundle.id} className="grid grid-cols-[minmax(0,1fr)_auto] items-center gap-4 border-b border-border-subtle py-3 last:border-0">
          <div className="grid min-w-0 gap-1">
            <div className="flex min-w-0 flex-wrap items-center gap-2">
              <h3 className="m-0 max-w-64 truncate text-sm font-medium">{label}</h3>
              {uses.map(use => <span key={use} className="rounded-sm bg-muted px-1.5 py-0.5 text-xs text-muted-foreground">{names[use]}</span>)}
            </div>
            <p className="m-0 truncate text-xs text-muted-foreground"><span className="font-mono">{bundleKeyPreview(bundle.channels.map(channel => channel.keyPreview), m)}</span></p>
            <p className="m-0 flex min-w-0 items-center gap-1.5 text-xs text-muted-foreground">
              <span aria-hidden className={cn('size-1.5 shrink-0 rounded-full', status.tone)} />
              <span className={cn('truncate', status.tone === 'bg-destructive' && 'text-destructive', status.tone === 'bg-warning' && 'text-warning')}>{status.text}</span>
            </p>
          </div>
          <div className="flex items-center gap-3">
            <Switch size="sm" aria-label={m.system_channel_toggle({ name: label })} checked={enabled} disabled={toggle.isPending}
              onCheckedChange={() => toggle.mutate(bundle, { onError: failure => toast.error(getErrorMessage(failure)) })} />
            <DropdownMenu>
              <DropdownMenuTrigger asChild><Button size="icon-sm" variant="ghost" aria-label={m.system_channel_actions({ name: label })}>
                {testing === bundle.id ? <Loader2 size={16} className="animate-spin" /> : <MoreHorizontal size={16} />}
              </Button></DropdownMenuTrigger>
              <DropdownMenuContent align="end">
                <DropdownMenuItem disabled={!!testing} onSelect={() => void test(bundle)}>{m.ai_test()}</DropdownMenuItem>
                <DropdownMenuItem onSelect={() => setDialog({ bundle })}>{m.system_channel_edit_title()}</DropdownMenuItem>
                <DropdownMenuSeparator />
                <DropdownMenuItem variant="destructive" onSelect={() => setDeleting(bundle)}>{m.system_channel_delete()}</DropdownMenuItem>
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        </li>
      })}
    </ul> : <div className="grid justify-items-start gap-3 border-y border-border py-6">
      <p className="m-0 text-sm text-muted-foreground">{m.ai_bundle_empty({ name })}</p>
    </div>}
    {dialog ? <PlatformBundleDialog upstream={upstream} {...(dialog.bundle ? { bundle: dialog.bundle } : {})} onClose={() => setDialog(undefined)} /> : null}
    <AlertDialog open={!!deleting} onOpenChange={open => { if (!open && !remove.isPending) setDeleting(undefined) }}>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{m.ai_bundle_delete_title({ name: deleting?.channels[0]?.name ?? '' })}</AlertDialogTitle>
          <AlertDialogDescription>{m.ai_bundle_delete_hint()}</AlertDialogDescription>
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
