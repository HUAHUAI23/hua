/**
 * What an all-in-one relay key (蘑菇云) becomes: one ordinary connection per chosen use and model
 * family, all with that key, the relay's names for its models and only the site addresses someone
 * changed. Platform channels and personal credentials are built from the same
 * plan, so the two stay alike.
 */
import {
  AI_UPSTREAM_DEFINITIONS,
  bundleMemberAliases,
  bundleMemberModels,
  bundleMemberSites,
  bundleMembers,
  type AiUpstream,
  type BundleMember,
  type BundleUse,
  type SiteUrls,
} from '@mina/contracts/schemas/ai-upstreams'

export interface BundleMemberPlan {
  member: BundleMember
  /** The models it serves; empty for the language connection, which serves what it is asked. */
  models: string[]
  modelAliases: Record<string, string>
  /** Only this member's changed site addresses. */
  siteUrls: SiteUrls
  /** Whether any address it uses was typed by a person rather than known for the relay. */
  typedAddress: boolean
}

const normalized = (url: string): string => url.trim().replace(/\/+$/, '')

/** The site addresses that differ from the relay's own, across all its families. */
export const changedSiteUrls = (upstream: AiUpstream, siteUrls: SiteUrls | undefined, members: readonly BundleMember[]): SiteUrls => {
  const defaults = new Map(members.flatMap(member => bundleMemberSites(upstream, member)).map(site => [site.id, site.baseUrl]))
  return Object.fromEntries(Object.entries(siteUrls ?? {})
    .map(([id, url]) => [id, normalized(url)] as const)
    .filter(([id, url]) => url && defaults.has(id) && url !== defaults.get(id)))
}

/** The language address a bundle uses, and whether a person typed it. */
export const bundleLlmAddress = (upstream: AiUpstream, baseUrl: string | undefined): { baseUrl: string; typed: boolean } => {
  const known = AI_UPSTREAM_DEFINITIONS[upstream].llmBaseUrl ?? ''
  const address = baseUrl?.trim() ? normalized(baseUrl) : known
  return { baseUrl: address, typed: address !== known }
}

export const bundlePlan = (upstream: AiUpstream, uses: readonly BundleUse[], siteUrls: SiteUrls | undefined, llmBaseUrl?: string): BundleMemberPlan[] => {
  const members = bundleMembers(upstream, uses)
  const changed = changedSiteUrls(upstream, siteUrls, members)
  return members.map(member => {
    if (member.family === 'llm') {
      return { member, models: [], modelAliases: {}, siteUrls: {}, typedAddress: bundleLlmAddress(upstream, llmBaseUrl).typed }
    }
    const own = Object.fromEntries(bundleMemberSites(upstream, member).flatMap(site => changed[site.id] ? [[site.id, changed[site.id]!]] : []))
    return {
      member,
      models: bundleMemberModels(upstream, member),
      modelAliases: bundleMemberAliases(upstream, member),
      siteUrls: own,
      typedAddress: Object.keys(own).length > 0,
    }
  })
}

/**
 * The language model a bundle's language connection uses: the one picked, else the relay's default
 * — the catalogue's when an administrator named one, the code's otherwise.
 */
export const bundleLlmModel = (upstream: AiUpstream, picked: string | undefined, catalogDefault?: string): string | undefined =>
  picked?.trim() || catalogDefault || AI_UPSTREAM_DEFINITIONS[upstream].llmDefaultModel

