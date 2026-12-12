/**
 * How each upstream (渠道) — the provider's own API or a relay — is named and explained in settings,
 * and what a connection of it needs: a fixed official address, a relay's known one, or one typed in.
 * Platform channels and personal connections read the same table, so a new relay is added here once
 * (after `AI_UPSTREAM_DEFINITIONS` in contracts).
 */
import {
  AI_UPSTREAM_DEFINITIONS,
  apiFormatOf,
  effectiveUpstream,
  upstreamAddressRule,
  upstreamBaseUrl,
  upstreamModelAliases,
  upstreamServes,
  type AiUpstream,
  type MediaModelProvider,
  type UpstreamSite,
} from '@mina/contracts/schemas/ai-upstreams'
import { endpointHost } from '@mina/contracts/schemas/provider-endpoints'

import type { WebMessages } from '../../lib/i18n-messages'
import { modelDisplayName } from './ai-providers'
import type { ModelChoice } from './model-choice-picker'

const hostOf = (url: string): string => { try { return new URL(url).host } catch { return url } }

/** The upstream's name: 官方 / 蘑菇云 / 其他中转. */
export const upstreamTitle = (upstream: AiUpstream, m: WebMessages): string => {
  const kind = AI_UPSTREAM_DEFINITIONS[upstream].kind
  if (kind === 'official') return m.ai_upstream_official()
  if (kind === 'custom') return m.ai_upstream_custom()
  const names: Partial<Record<AiUpstream, () => string>> = { mogu: m.ai_upstream_mogu }
  return names[upstream]?.() ?? upstream
}

/** One line under the name: who it is and what key it takes. */
export const upstreamHint = (upstream: AiUpstream, providerName: string, m: WebMessages): string => {
  const kind = AI_UPSTREAM_DEFINITIONS[upstream].kind
  if (kind === 'official') return m.ai_upstream_official_hint({ provider: providerName })
  if (kind === 'custom') return m.ai_upstream_custom_hint({ provider: providerName })
  const hints: Partial<Record<AiUpstream, () => string>> = { mogu: m.ai_upstream_mogu_hint }
  return hints[upstream]?.() ?? ''
}

/**
 * How a saved connection is tagged in lists: 官方, 蘑菇云, or 中转 · its host. Connections saved
 * before upstreams existed read as the provider's own, or as a relay when they named an address.
 */
export const connectionUpstreamTag = (provider: string, upstream: string | undefined, baseUrl: string | undefined, m: WebMessages): string => {
  const id = effectiveUpstream(provider, upstream, baseUrl)
  if (!id) return baseUrl ? hostOf(baseUrl) : ''
  return AI_UPSTREAM_DEFINITIONS[id].kind === 'custom' && baseUrl ? m.ai_upstream_relay_tag({ host: hostOf(baseUrl) }) : upstreamTitle(id, m)
}

/** The name a new connection gets when none is typed. */
export const defaultConnectionName = (upstream: AiUpstream, providerName: string, baseUrl: string, m: WebMessages): string => {
  const kind = AI_UPSTREAM_DEFINITIONS[upstream].kind
  if (kind === 'official') return `${providerName} · ${m.ai_upstream_official()}`
  if (kind === 'custom') return baseUrl.trim() ? m.ai_upstream_relay_tag({ host: hostOf(baseUrl.trim()) }) : m.ai_upstream_custom()
  return `${upstreamTitle(upstream, m)} · ${providerName}`
}

/** The vendor's host, for the line that says where an official connection's requests go. */
export const officialHost = (upstream: AiUpstream, provider: MediaModelProvider): string | undefined => {
  const format = apiFormatOf(upstream, provider)
  return format ? endpointHost(format, upstreamBaseUrl(upstream, provider)) : undefined
}

/**
 * What picking an upstream fills into a new connection, among the models the form offers: the
 * relay's own model names and, for a relay that offers only some models, exactly those. The
 * vendor's own API fills in nothing: every model, by its own name.
 */
export const upstreamPresets = (upstream: AiUpstream, provider: string, choices: readonly ModelChoice[]): { aliases: Record<string, string>; models: string[] } => {
  const offered = choices.map(choice => choice.value).filter(model => upstreamServes(upstream, provider, model))
  const aliases = Object.fromEntries(Object.entries(upstreamModelAliases(upstream, provider)).filter(([model]) => offered.includes(model)))
  return { aliases, models: AI_UPSTREAM_DEFINITIONS[upstream].models ? offered : [] }
}

/** A site named by the models it serves: two by name, more as the first and a count. */
export const siteLabel = (site: UpstreamSite, provider: string, m: WebMessages): string => {
  const names = site.models.map(model => modelDisplayName(provider, model))
  return names.length <= 2 ? names.join(' · ') : m.ai_upstream_site_more({ first: names[0]!, count: names.length })
}

export const upstreamKeyUrl = (upstream: AiUpstream): string | undefined => AI_UPSTREAM_DEFINITIONS[upstream].keyUrl
export const upstreamPresetUrl = (upstream: AiUpstream): string | undefined => AI_UPSTREAM_DEFINITIONS[upstream].baseUrl
export { upstreamAddressRule }
