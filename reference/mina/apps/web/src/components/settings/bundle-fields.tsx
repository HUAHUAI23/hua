/**
 * The pieces of an all-in-one relay form (蘑菇云): which uses to open, a key for each use when one
 * should not take the shared key, and the relay's addresses — all filled in, so a person only
 * types a key. The account and administration dialogs compose these with their own extras.
 */
import { useEffect, useRef, useState } from 'react'
import { Check, Loader2, RotateCcw } from 'lucide-react'
import {
  AI_UPSTREAM_DEFINITIONS,
  bundleMemberModels,
  bundleMemberSites,
  bundleMembers,
  BUNDLE_USES,
  type AiUpstream,
  type BundleUse,
  type SiteUrls,
  type UpstreamSite,
} from '@mina/contracts/schemas/ai-upstreams'
import { Button } from '@mina/ui/components/button'
import { HoverTooltip } from '@mina/ui/components/hover-tooltip'
import { Input } from '@mina/ui/components/input'
import { cn } from '@mina/ui/lib/utils'
import { useMessages } from '../../app/i18n-provider'
import type { WebMessages } from '../../lib/i18n-messages'
import { modelDisplayName } from './ai-providers'
import { siteLabel, upstreamTitle } from './ai-upstreams'

export const useNames = (m: WebMessages): Record<BundleUse, string> => ({
  image: m.ai_credentials_capability_image(),
  video: m.ai_credentials_capability_video(),
  llm: m.ai_credentials_capability_llm(),
})

/** The uses a relay offers, in its order. */
export const bundleUsesOf = (upstream: AiUpstream): BundleUse[] =>
  BUNDLE_USES.filter(use => bundleMembers(upstream, [use]).length)

/** One line under a use: the models it opens, by the names the canvas shows. */
const useModels = (upstream: AiUpstream, use: BundleUse, m: WebMessages): string => {
  if (use === 'llm') return m.ai_bundle_use_llm_hint()
  const names = bundleMembers(upstream, [use]).flatMap(member => bundleMemberModels(upstream, member).map(model => modelDisplayName(member.family, model)))
  return [...new Set(names)].join(' · ')
}

/** The uses to open, as a list of switches in the segmented track the 渠道 picker uses. */
export function BundleUseList({ upstream, value, onChange }: { upstream: AiUpstream; value: readonly BundleUse[]; onChange(value: BundleUse[]): void }) {
  const m = useMessages()
  const names = useNames(m)
  const uses = bundleUsesOf(upstream)
  const toggle = (use: BundleUse) => {
    const next = value.includes(use) ? value.filter(item => item !== use) : uses.filter(item => item === use || value.includes(item))
    if (next.length) onChange(next)
  }
  return <div className="grid gap-1.5">
    <span id="bundle-uses" className="text-sm font-medium">{m.ai_bundle_uses()}</span>
    <div role="group" aria-labelledby="bundle-uses" className="grid gap-0.5 rounded-md bg-muted p-0.5">
      {uses.map(use => {
        const on = value.includes(use)
        return <button key={use} type="button" role="checkbox" aria-checked={on} onClick={() => toggle(use)}
          // The last use cannot be turned off: a connection with nothing to do is no connection.
          disabled={on && value.length === 1}
          className={cn('flex min-w-0 items-center gap-3 rounded-sm px-3 py-2 text-left transition-colors focus-visible:ring-2 focus-visible:ring-(--ring-soft) focus-visible:outline-none disabled:cursor-default',
            on ? 'bg-raised' : 'hover:bg-accent')}>
          {/* Drawn like the project's Checkbox: the row itself is the control. */}
          <span aria-hidden className={cn('grid size-4 shrink-0 place-items-center rounded-sm border transition-colors', on ? 'border-primary bg-primary text-primary-foreground' : 'border-input bg-background')}>
            {on ? <Check size={14} /> : null}
          </span>
          <span className="grid min-w-0 flex-1 gap-0.5">
            <span className={cn('text-sm', on ? 'font-medium text-foreground' : 'text-foreground-secondary')}>{names[use]}</span>
            <span className="truncate text-xs leading-5 text-muted-foreground">{useModels(upstream, use, m)}</span>
          </span>
        </button>
      })}
    </div>
    <p className="m-0 text-xs leading-5 text-muted-foreground">{m.ai_bundle_uses_hint()}</p>
  </div>
}

/** One known address: shown in use, editable, and back to the relay's own with one click. */
function AddressRow({ id, label, title, fallback, value, onChange, resetLabel }: {
  id: string; label: string; title?: string; fallback: string; value: string | undefined; onChange(value: string | undefined): void; resetLabel: string
}) {
  const set = (next: string) => onChange(next.trim() && next.trim().replace(/\/+$/, '') !== fallback ? next : undefined)
  return <div className="grid gap-1">
    <label htmlFor={id} className="truncate text-xs text-muted-foreground" {...(title ? { title } : {})}>{label}</label>
    <div className="flex min-w-0 items-center gap-1">
      <Input id={id} className="h-8 min-w-0 flex-1 font-mono text-xs" type="url" inputMode="url" autoCapitalize="none" spellCheck={false}
        value={value ?? fallback} onChange={event => set(event.target.value)} />
      {value !== undefined
        ? <HoverTooltip label={resetLabel}><Button type="button" variant="ghost" size="icon" className="size-8 text-muted-foreground" aria-label={`${resetLabel} · ${label}`}
            onClick={() => onChange(undefined)}><RotateCcw size={14} /></Button></HoverTooltip>
        : <span aria-hidden className="size-8 shrink-0" />}
    </div>
  </div>
}

/**
 * The relay's addresses for the chosen uses, already in place. Only a changed one is kept, so a
 * bundle left alone keeps following the relay; the language address sits last when that use is on.
 */
export function BundleAddressFields({ upstream, uses, siteUrls, onSiteUrlsChange, llmBaseUrl, onLlmBaseUrlChange }: {
  upstream: AiUpstream
  uses: readonly BundleUse[]
  siteUrls: SiteUrls
  onSiteUrlsChange(value: SiteUrls): void
  /** Empty: the relay's own language address. */
  llmBaseUrl: string
  onLlmBaseUrlChange(value: string): void
}) {
  const m = useMessages()
  const name = upstreamTitle(upstream, m)
  const sites = new Map<string, { site: UpstreamSite; family: string }>()
  for (const member of bundleMembers(upstream, uses)) {
    if (member.family === 'llm') continue
    for (const site of bundleMemberSites(upstream, member)) sites.set(site.id, { site, family: member.family })
  }
  const llmDefault = AI_UPSTREAM_DEFINITIONS[upstream].llmBaseUrl
  const reset = m.ai_upstream_site_reset({ name })
  return <section className="grid gap-2">
    <div className="grid gap-1">
      <h3 className="m-0 text-sm font-medium">{m.ai_upstream_address()}</h3>
      <p className="m-0 text-xs leading-5 text-muted-foreground">{m.ai_upstream_sites_hint({ name })}</p>
    </div>
    <div className="grid gap-2 rounded-md border border-border-subtle p-3">
      {[...sites.values()].map(({ site, family }) => <AddressRow key={site.id} id={`bundle-site-${site.id}`} label={siteLabel(site, family, m)} title={site.models.join(', ')}
        fallback={site.baseUrl} value={siteUrls[site.id]} resetLabel={reset}
        onChange={next => { const { [site.id]: _previous, ...rest } = siteUrls; onSiteUrlsChange(next === undefined ? rest : { ...rest, [site.id]: next }) }} />)}
      {uses.includes('llm') && llmDefault
        ? <AddressRow id="bundle-llm-address" label={m.ai_bundle_llm_address()} fallback={llmDefault} value={llmBaseUrl || undefined} resetLabel={reset}
            onChange={next => onLlmBaseUrlChange(next ?? '')} />
        : null}
    </div>
  </section>
}

/**
 * The relay's language models for a key, loaded as soon as there is a key to ask with: a typed
 * one, or the saved one when editing. Loading waits for typing to settle.
 */
export function useBundleModels(discover: (input: { apiKey?: string; bundleId?: string; baseUrl?: string }) => Promise<{ models: string[]; errorCode?: string | undefined }>, input: {
  enabled: boolean; apiKey: string; bundleId?: string | undefined; baseUrl: string
}) {
  const [state, setState] = useState<{ models: string[]; loading: boolean; failed: boolean }>({ models: [], loading: false, failed: false })
  const [attempt, setAttempt] = useState(0)
  const discoverRef = useRef(discover)
  discoverRef.current = discover
  const key = input.apiKey.trim()
  const canAsk = input.enabled && (key.length >= 8 || Boolean(input.bundleId))
  useEffect(() => {
    if (!canAsk) { setState(previous => ({ ...previous, loading: false })); return }
    let live = true
    const timer = setTimeout(() => {
      setState(previous => ({ ...previous, loading: true }))
      discoverRef.current({ ...(key ? { apiKey: key } : {}), ...(input.bundleId ? { bundleId: input.bundleId } : {}), ...(input.baseUrl.trim() ? { baseUrl: input.baseUrl.trim() } : {}) })
        .then(result => { if (live) setState({ models: result.models, loading: false, failed: !result.models.length }) })
        .catch(() => { if (live) setState(previous => ({ ...previous, loading: false, failed: true })) })
    }, 500)
    return () => { live = false; clearTimeout(timer) }
  }, [canAsk, key, input.bundleId, input.baseUrl, attempt])
  return { ...state, canAsk, reload: () => setAttempt(value => value + 1) }
}

/** The line under a model picker that says where its options come from. */
export function BundleModelsStatus({ status }: { status: ReturnType<typeof useBundleModels> }) {
  const m = useMessages()
  if (status.loading) return <span className="inline-flex items-center gap-1.5 text-xs text-muted-foreground"><Loader2 size={12} className="animate-spin" />{m.ai_bundle_llm_loading()}</span>
  if (!status.canAsk) return <span className="text-xs text-muted-foreground">{m.ai_bundle_llm_need_key()}</span>
  if (status.failed) return <span className="inline-flex flex-wrap items-center gap-x-2 text-xs text-muted-foreground">{m.ai_bundle_llm_failed()}
    <Button type="button" variant="link" className="h-auto p-0 text-xs" onClick={status.reload}>{m.ai_bundle_llm_reload()}</Button></span>
  return null
}

/** The key preview a bundle shows: one when every use shares it. */
export const bundleKeyPreview = (previews: readonly string[], m: WebMessages): string =>
  new Set(previews).size === 1 ? previews[0]! : m.ai_bundle_keys_mixed()
