/**
 * The first decision when adding a media connection: where its key comes from (渠道). Picking one
 * decides the rest of the form — the official API needs only a key, a named relay comes with its
 * address when known, any other relay asks for one — so the address field only appears when it
 * has something to say. A saved connection keeps its upstream; editing shows it, never changes it.
 */
import { Check, ExternalLink, Loader2, RotateCcw } from 'lucide-react'
import { useQuery } from '@tanstack/react-query'
import {
  apiFormatOf,
  pickableUpstreams,
  upstreamSites,
  type AiUpstream,
  type MediaModelProvider,
  type SiteUrls,
} from '@mina/contracts/schemas/ai-upstreams'
import type { EndpointCapability, ProviderEndpoints } from '@mina/contracts/schemas/provider-endpoints'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Input } from '@mina/ui/components/input'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../app/i18n-provider'
import { useAuth } from '../../features/auth/components/auth-provider'
import { getMoguPortalLink, moguPortalQueryKey } from '../../lib/mogu-referral.client'
import { ConnectionField } from './connection-fields'
import { EndpointFields } from './endpoint-fields'
import { officialHost, siteLabel, upstreamAddressRule, upstreamHint, upstreamKeyUrl, upstreamPresetUrl, upstreamTitle } from './ai-upstreams'

/** The 渠道 choice as a segmented list: one row per option, its name and one line about it. */
function UpstreamOptions<T extends string>({ id, options, value, onChange, hint }: {
  id: string
  options: readonly { value: T; title: string; hint: string }[]
  value: T
  onChange(value: T): void
  hint?: string
}) {
  const m = useMessages()
  return <div className="grid gap-1.5">
    <span id={id} className="text-sm font-medium">{m.ai_upstream_label()}</span>
    <div role="radiogroup" aria-labelledby={id} className="grid gap-0.5 rounded-md bg-muted p-0.5">
      {options.map(option => {
        const selected = option.value === value
        return <button key={option.value} type="button" role="radio" aria-checked={selected} onClick={() => onChange(option.value)}
          className={cn('flex min-w-0 items-center gap-3 rounded-sm px-3 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none',
            selected ? 'bg-raised' : 'hover:bg-accent')}>
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className={cn('text-sm', selected ? 'font-medium text-foreground' : 'text-foreground-secondary')}>{option.title}</span>
            <span className="text-xs leading-5 text-muted-foreground">{option.hint}</span>
          </span>
          <Check aria-hidden size={16} className={cn('shrink-0 text-primary transition-opacity', selected ? 'opacity-100' : 'opacity-0')} />
        </button>
      })}
    </div>
    {hint ? <p className="m-0 text-xs leading-5 text-muted-foreground">{hint}</p> : null}
  </div>
}

export function UpstreamPicker({ provider, providerName, value, onChange }: {
  provider: MediaModelProvider
  providerName: string
  value: AiUpstream
  onChange(value: AiUpstream): void
}) {
  const m = useMessages()
  // An all-in-one relay (蘑菇云) has an entry of its own; here only the vendor and compatible relays.
  const options = pickableUpstreams(provider).map(upstream => ({ value: upstream, title: upstreamTitle(upstream, m), hint: upstreamHint(upstream, providerName, m) }))
  return <UpstreamOptions id={`upstream-${provider}`} options={options} value={value} onChange={onChange} hint={m.ai_upstream_hint()} />
}

/** A saved connection's upstream, shown where the picker was: it cannot change. */
export function UpstreamSummary({ upstream, providerName }: { upstream: AiUpstream; providerName: string }) {
  const m = useMessages()
  return <div className="grid gap-1.5">
    <span className="text-sm font-medium">{m.ai_upstream_label()}</span>
    <div className="grid gap-0.5 rounded-md bg-muted px-3 py-2">
      <span className="text-sm font-medium">{upstreamTitle(upstream, m)}</span>
      <span className="text-xs leading-5 text-muted-foreground">{upstreamHint(upstream, providerName, m)}</span>
    </div>
    <p className="m-0 text-xs leading-5 text-muted-foreground">{m.ai_upstream_fixed()}</p>
  </div>
}

/** Where the upstream's keys are created, when it says. */
export function UpstreamKeyLink({ upstream }: { upstream: AiUpstream }) {
  const m = useMessages()
  const { user } = useAuth()
  const portal = useQuery({ queryKey: [...moguPortalQueryKey, user?.id], queryFn: getMoguPortalLink, enabled: upstream === 'mogu' && Boolean(user), staleTime: 0 })
  const url = upstream === 'mogu' ? portal.data?.url : upstreamKeyUrl(upstream)
  if (upstream === 'mogu' && !url) return <Button type="button" variant="link" className="-mt-2 h-8 w-fit px-0" disabled={portal.isFetching} onClick={() => void portal.refetch()}>
    {portal.isFetching ? <Loader2 aria-hidden className="size-4 animate-spin" /> : null}{portal.isError ? m.mogu_portal_retry() : m.ai_key_help()}
  </Button>
  return url ? <a className="-mt-2 inline-flex w-fit items-center gap-1 rounded-sm text-sm text-primary underline-offset-4 hover:underline focus-visible:ring-2 focus-visible:ring-(--ring-soft)" href={url} target="_blank" rel="noopener noreferrer">{m.ai_key_help()}<ExternalLink aria-hidden className="size-4" /></a> : null
}

/**
 * A relay's known addresses, one per group of models, already filled in. The field shows the
 * address in use; only one someone changed is kept (`siteUrls`), so a connection left alone keeps
 * following the relay, and a changed one can go back with one click.
 */
function SiteAddressFields({ provider, upstream, models, siteUrls, onChange, error }: {
  provider: MediaModelProvider
  upstream: AiUpstream
  /** The models this connection is for; sites serving none of them are left out. */
  models?: readonly string[]
  siteUrls: SiteUrls
  onChange(value: SiteUrls): void
  error?: string
}) {
  const m = useMessages()
  const name = upstreamTitle(upstream, m)
  const sites = upstreamSites(upstream, provider).filter(site => !models || site.models.some(model => models.includes(model)))
  const set = (id: string, value: string, fallback: string) => {
    const { [id]: _previous, ...rest } = siteUrls
    onChange(value.trim() && value.trim().replace(/\/+$/, '') !== fallback ? { ...rest, [id]: value } : rest)
  }
  return <div className="grid gap-2">
    <div className="grid gap-1">
      <span className="text-sm font-medium">{m.ai_upstream_address()}</span>
      <p className="m-0 text-xs leading-5 text-muted-foreground">{m.ai_upstream_sites_hint({ name })}</p>
    </div>
    <div className="grid gap-2 rounded-md border border-border-subtle p-3">
      {sites.map(site => {
        const changed = siteUrls[site.id] !== undefined
        const label = siteLabel(site, provider, m)
        return <div key={site.id} className="grid gap-1">
          <label htmlFor={`site-${site.id}`} className="truncate text-xs text-muted-foreground" title={site.models.join(', ')}>{label}</label>
          <div className="flex min-w-0 items-center gap-1">
            <Input id={`site-${site.id}`} className="h-8 min-w-0 flex-1 font-mono text-xs" type="url" inputMode="url" autoCapitalize="none" spellCheck={false}
              value={siteUrls[site.id] ?? site.baseUrl} aria-invalid={Boolean(error)} onChange={event => set(site.id, event.target.value, site.baseUrl)} />
            {changed
              ? <HoverTooltip label={m.ai_upstream_site_reset({ name })}><Button type="button" variant="ghost" size="icon" className="size-8 text-muted-foreground"
                  aria-label={`${m.ai_upstream_site_reset({ name })} · ${label}`} onClick={() => set(site.id, '', site.baseUrl)}><RotateCcw size={14} /></Button></HoverTooltip>
              : <span aria-hidden className="size-8 shrink-0" />}
          </div>
        </div>
      })}
    </div>
    {error ? <p role="alert" className="m-0 text-xs leading-5 text-destructive">{error}</p> : null}
  </div>
}

/**
 * The address a connection sends to, as its upstream allows: a quiet line for the official API,
 * a relay's known addresses already filled in, an optional field over a relay's single known
 * address, a required one otherwise — and, for a single-address relay, the custom request paths
 * beneath it.
 */
export function UpstreamAddressFields({ provider, upstream, capability, models, baseUrl, onBaseUrlChange, siteUrls, onSiteUrlsChange, endpoints, onEndpointsChange, error }: {
  provider: MediaModelProvider
  upstream: AiUpstream
  /** Only this capability's paths; a platform channel serving both omits it. */
  capability?: EndpointCapability
  /** The models the connection is for, when it is for some only (a personal connection's capability). */
  models?: readonly string[]
  baseUrl: string
  onBaseUrlChange(value: string): void
  siteUrls: SiteUrls
  onSiteUrlsChange(value: SiteUrls): void
  endpoints: ProviderEndpoints
  onEndpointsChange(value: ProviderEndpoints): void
  /** The server's rejection of the address, shown under the field. */
  error?: string
}) {
  const m = useMessages()
  const rule = upstreamAddressRule(upstream, provider)
  const format = apiFormatOf(upstream, provider)
  if (rule === 'fixed') {
    const host = officialHost(upstream, provider)
    return host ? <p className="-mt-2 mb-0 text-xs leading-5 text-muted-foreground">{m.ai_upstream_official_host({ host })}</p> : null
  }
  if (rule === 'sites') {
    return <SiteAddressFields provider={provider} upstream={upstream} {...(models ? { models } : {})} siteUrls={siteUrls} onChange={onSiteUrlsChange} {...(error ? { error } : {})} />
  }
  const preset = upstreamPresetUrl(upstream)
  return <>
    <ConnectionField label={m.ai_upstream_address()} hint={preset ? m.ai_upstream_address_preset_hint({ name: upstreamTitle(upstream, m) }) : m.ai_upstream_address_hint()}>
      <Input className="h-8" type="url" inputMode="url" autoCapitalize="none" spellCheck={false} required={rule === 'required'}
        placeholder={preset ?? 'https://api.example.com/v1'} value={baseUrl} aria-invalid={Boolean(error)} onChange={event => onBaseUrlChange(event.target.value)} />
    </ConnectionField>
    {error ? <p role="alert" className="-mt-3 mb-0 text-xs leading-5 text-destructive">{error}</p> : null}
    {format ? <EndpointFields format={format} {...(capability ? { capability } : {})} baseUrl={baseUrl.trim() || preset || ''} value={endpoints} onChange={onEndpointsChange} /> : null}
  </>
}
