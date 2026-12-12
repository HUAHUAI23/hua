import { useState } from 'react'
import { toast } from 'sonner'
import type { PlatformChannel, PlatformModelRoute, SystemProvider } from '@mina/contracts/modules/admin'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../../../app/i18n-provider'
import { modelDisplayName } from '../../../../components/settings/ai-providers'
import { effectiveUpstream } from '@mina/contracts/schemas/ai-upstreams'
import { connectionUpstreamTag, upstreamTitle } from '../../../../components/settings/ai-upstreams'
import { sharePercents, TrafficSplitBar, TrafficSplitDialog, TrafficSplitLegend, type SplitMember } from '../../../../components/settings/traffic-split'
import { savePlatformModelRoute } from '../../api/system-settings.client'
import { useAiServicesMutation } from './use-ai-services'

/**
 * Each offered model's effective split across the channels that serve it. A model follows the
 * channels' default shares until it is given its own; "follow again" removes its own split.
 */
export function ModelRoutes({ provider, channels, routes }: {
  provider: SystemProvider
  channels: readonly PlatformChannel[]
  routes: readonly PlatformModelRoute[]
}) {
  const m = useMessages()
  const [editing, setEditing] = useState<PlatformModelRoute>()
  const save = useAiServicesMutation((input: { model: string; weights: Record<string, number> | null }) => savePlatformModelRoute(provider, input))
  // Colours follow the channel list's order, so a channel looks the same in both sections.
  const toneOf = new Map(channels.map((channel, index) => [channel.id, index]))
  const membersOf = (route: PlatformModelRoute): SplitMember[] => channels
    .filter(channel => channel.enabled && channel.id in route.weights)
    .map(channel => ({ id: channel.id, name: channel.name, tone: toneOf.get(channel.id) ?? 0,
      detail: connectionUpstreamTag(channel.provider, channel.upstream, channel.baseUrl, m) || m.system_channel_official() }))
  /**
   * The same split read by channel (官方 / 蘑菇云 / 其他中转): what an operator usually asks first.
   * Only worth a line when the model's traffic really goes to more than one channel.
   */
  const byUpstream = (route: PlatformModelRoute): string | undefined => {
    const totals = new Map<string, number>()
    for (const channel of channels) {
      if (!channel.enabled || !(channel.id in route.weights)) continue
      const upstream = effectiveUpstream(channel.provider, channel.upstream, channel.baseUrl)
      if (!upstream) return undefined
      const title = upstreamTitle(upstream, m)
      totals.set(title, (totals.get(title) ?? 0) + (route.weights[channel.id] ?? 0))
    }
    const titles = [...totals.keys()].filter(title => (totals.get(title) ?? 0) > 0)
    if (titles.length < 2) return undefined
    const shares = sharePercents(titles.map(title => totals.get(title)!))
    return titles.map((title, index) => `${title} ${shares[index]}%`).join(' · ')
  }
  const live = channels.filter(channel => channel.enabled)
  const editable = channels.some(channel => channel.origin === 'database')
  return <section aria-labelledby={`${provider}-routes`} className="grid gap-3">
    <div className="grid gap-1">
      <h2 id={`${provider}-routes`} className="m-0 text-sm font-semibold">{m.system_routes_title()}</h2>
      <p className="m-0 max-w-2xl text-xs leading-5 text-muted-foreground">{m.system_routes_hint()}</p>
    </div>
    {live.length < 2 ? <p className="m-0 border-y border-border py-4 text-sm text-muted-foreground">{m.system_routes_single()}</p>
      : <ul className="m-0 list-none border-y border-border p-0">
        {routes.map(route => {
          const members = membersOf(route)
          const name = modelDisplayName(provider, route.model)
          const upstreamSummary = byUpstream(route)
          return <li key={route.model} className="grid items-center gap-x-6 gap-y-2 border-b border-border-subtle py-3 last:border-0 md:grid-cols-[minmax(10rem,14rem)_minmax(0,1fr)_11rem]">
            <div className="min-w-0">
              <p className="m-0 truncate text-sm">{name}</p>
              {name !== route.model ? <p className="m-0 truncate font-mono text-xs text-muted-foreground">{route.model}</p> : null}
            </div>
            {members.length ? <div className="grid min-w-0 gap-1.5">
              <TrafficSplitBar members={members} weights={route.weights} />
              <TrafficSplitLegend members={members} weights={route.weights} />
              {upstreamSummary ? <p className="m-0 text-xs text-muted-foreground">{m.ai_split_by_upstream({ summary: upstreamSummary })}</p> : null}
            </div> : <p className="m-0 text-xs text-warning">{m.system_routes_none()}</p>}
            <div className="flex items-center justify-end gap-2">
              <span className={cn('rounded-sm px-1.5 py-0.5 text-xs', route.custom ? 'bg-primary/10 text-primary' : 'text-muted-foreground')}>
                {route.custom ? m.system_routes_custom() : m.system_routes_default()}
              </span>
              <Button size="sm" variant="ghost" disabled={!editable || members.length < 1} title={editable ? undefined : m.system_routes_env_only()} onClick={() => setEditing(route)}>
                {m.system_routes_adjust()}
              </Button>
            </div>
          </li>
        })}
      </ul>}
    {editing ? <TrafficSplitDialog
      title={m.system_routes_dialog_title({ model: modelDisplayName(provider, editing.model) })}
      description={m.system_routes_dialog_hint()}
      members={membersOf(editing).filter(member => channels.find(channel => channel.id === member.id)?.origin === 'database')}
      initial={editing.weights}
      onClose={() => setEditing(undefined)}
      onSave={async weights => { await save.mutateAsync({ model: editing.model, weights }); toast.success(m.settings_saved()) }}
      {...(editing.custom ? {
        onReset: async () => { await save.mutateAsync({ model: editing.model, weights: null }); toast.success(m.settings_saved()) },
        resetLabel: m.system_routes_reset(),
      } : {})}
    /> : null}
  </section>
}
