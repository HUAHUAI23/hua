/**
 * Where a media request is sent (渠道): the model vendor's own API, a named relay that resells it,
 * or any other address that speaks the vendor's format. Every connection — a platform channel or a
 * personal credential — belongs to exactly one upstream, chosen when it is added and never changed
 * afterwards, because a task submitted through it must be polled the same way.
 *
 * The platform's model ids do not depend on the upstream: Seedance 2.0 is one model whether it is
 * reached through Volcengine itself or through a relay, so connections of both join the same
 * traffic split. What an upstream decides is the address, the API format it speaks for each model
 * family, and which of the family's models it offers. A relay's own model names are aliases on the
 * connection, not new models.
 *
 * Adding a relay is one entry here. When it stops matching the official format for some family,
 * give it a format of its own (see `provider-endpoints`) and point `formats` at it.
 */
import { z } from 'zod'

import {
  OPENAI_GPT_IMAGE_2_5_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL,
  OPENAI_GPT_IMAGE_2_6_FLARE_MODEL,
  OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL,
  VOLCENGINE_SEEDREAM_5_PRO_MODEL,
} from '../modules/tasks/image-model-params.schemas'
import {
  VOLCENGINE_SEEDANCE_2_0_MINI_MODEL,
  VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL,
  VOLCENGINE_SEEDANCE_2_5_MODEL,
} from '../modules/tasks/video-model-params.schemas'
import { integratedMediaModels } from '../modules/tasks/model-display-names'
import { API_FORMAT_OFFICIAL_BASE_URLS, type MediaApiFormat } from './provider-endpoints'

/** The model families that run as media tasks; each has one vendor upstream. */
export const MEDIA_MODEL_PROVIDERS = ['google', 'volcengine', 'openai'] as const
export type MediaModelProvider = typeof MEDIA_MODEL_PROVIDERS[number]

export const AI_UPSTREAMS = ['volcengine', 'google', 'openai', 'mogu', 'custom'] as const
export const AiUpstreamSchema = z.enum(AI_UPSTREAMS)
export type AiUpstream = z.infer<typeof AiUpstreamSchema>

export type AiUpstreamKind =
  /** The model vendor itself, always at its official address. */
  | 'official'
  /** A named relay; its address is filled in when known. */
  | 'relay'
  /** Any other relay compatible with the vendor's API, at an address the connection names. */
  | 'custom'

/**
 * One address of a relay that spreads a family's models over several (蘑菇云 serves Seedream and
 * Seedance from different hosts and GPT Image 2.5 under its own API version). A
 * connection only stores an address of its own when someone changes it; otherwise the site's
 * address applies, so a relay that moves is fixed here once for every connection.
 */
export interface UpstreamSite {
  /** Stable within the upstream and family: a connection's own address is stored under it. */
  id: string
  /** The models served here; a model belongs to at most one site of its family. */
  models: readonly string[]
  baseUrl: string
}

/** What one key of an all-in-one relay can open, as the person sees it. */
export const BUNDLE_USES = ['image', 'video', 'llm'] as const
export const BundleUseSchema = z.enum(BUNDLE_USES)
export type BundleUse = z.infer<typeof BundleUseSchema>

/**
 * One connection a use opens: a model family and capability, exactly as a connection of its own
 * (a platform channel, a personal credential). `llm` is the OpenAI-compatible language family.
 */
export interface BundleMember {
  use: BundleUse
  family: MediaModelProvider | 'llm'
  capability: 'image' | 'video' | 'llm'
}

export interface AiUpstreamDefinition {
  id: AiUpstream
  kind: AiUpstreamKind
  /**
   * An all-in-one relay added from its own entry rather than from a family's channel list: one key
   * opens every use, as one group of ordinary connections that share traffic like any other.
   */
  bundle?: { members: readonly BundleMember[] }
  /** The model families it serves, each through one API format. */
  formats: Partial<Record<MediaModelProvider, MediaApiFormat>>
  /** A relay's known address, offered in place of typing one. */
  baseUrl?: string
  /** A relay whose models live at different addresses, per family. Its connections need no address. */
  sites?: Partial<Record<MediaModelProvider, readonly UpstreamSite[]>>
  /** The relay's own names for platform models, per family, filled into a new connection. */
  modelAliases?: Partial<Record<MediaModelProvider, Readonly<Record<string, string>>>>
  /** Where its keys are created. */
  keyUrl?: string
  /** A relay that offers only part of a family lists the models it has; absent offers all of them. */
  models?: readonly string[]
  /** A relay that also serves language models: its OpenAI-compatible address, filled into a language connection. */
  llmBaseUrl?: string
  /**
   * The language model (official id) a bundle's language connection uses when nobody picked one and
   * the catalogue names no default for the relay (docs/design/language-models).
   */
  llmDefaultModel?: string
}

// Seedance 1.5 Pro is not offered on 蘑菇云.
const SEEDANCE = [
  'doubao-seedance-2-0-260128',
  'doubao-seedance-2-0-fast-260128',
  VOLCENGINE_SEEDANCE_2_0_MINI_MODEL,
  VOLCENGINE_SEEDANCE_2_5_MODEL,
  VOLCENGINE_SEEDANCE_2_5_FLASH_MODEL,
] as const
const GPT_IMAGE_2_5 = [OPENAI_GPT_IMAGE_2_5_FLARE_MODEL, OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL] as const
const GPT_IMAGE_2_6 = [OPENAI_GPT_IMAGE_2_6_FLARE_MODEL, OPENAI_GPT_IMAGE_2_6_SUNBURST_MODEL] as const

/**
 * 蘑菇云 (wengaocloud), all on one host: Seedream 5.0 Pro images on Ark's image API, Seedance
 * videos on its own video task API (`/v1/videos/generations`, its own model names), and GPT Image
 * under its own API, which takes a fixed list of sizes and answers with URLs.
 * Both differ from the vendor's, hence formats of their own.
 */
const MOGU: AiUpstreamDefinition = {
  id: 'mogu',
  kind: 'relay',
  bundle: {
    members: [
      { use: 'image', family: 'volcengine', capability: 'image' },
      { use: 'image', family: 'openai', capability: 'image' },
      { use: 'video', family: 'volcengine', capability: 'video' },
      { use: 'llm', family: 'llm', capability: 'llm' },
    ],
  },
  keyUrl: 'https://751855.wengaocloud.com/',
  llmBaseUrl: 'https://751855.wengaocloud.com/v1',
  llmDefaultModel: 'deepseek-flash',
  formats: { volcengine: 'mogu-volcengine', openai: 'mogu-openai' },
  models: [VOLCENGINE_SEEDREAM_5_PRO_MODEL, ...SEEDANCE, ...GPT_IMAGE_2_5, ...GPT_IMAGE_2_6],
  sites: {
    volcengine: [
      { id: 'image', models: [VOLCENGINE_SEEDREAM_5_PRO_MODEL], baseUrl: 'https://751855.wengaocloud.com/volcengine/v3' },
      { id: 'video', models: SEEDANCE, baseUrl: 'https://751855.wengaocloud.com/v1' },
    ],
    openai: [
      { id: 'images-v1', models: [...GPT_IMAGE_2_5, ...GPT_IMAGE_2_6], baseUrl: 'https://751855.wengaocloud.com/v1' },
    ],
  },
  modelAliases: {
    openai: {
      [OPENAI_GPT_IMAGE_2_5_FLARE_MODEL]: 'gpt-image-2.5-flare-economy',
      [OPENAI_GPT_IMAGE_2_5_SUNBURST_MODEL]: 'gpt-image-2.5-sunburst-economy',
    },
  },
}

export const AI_UPSTREAM_DEFINITIONS: Record<AiUpstream, AiUpstreamDefinition> = {
  volcengine: { id: 'volcengine', kind: 'official', formats: { volcengine: 'volcengine-ark' }, keyUrl: 'https://console.volcengine.com/ark/apiKey' },
  google: { id: 'google', kind: 'official', formats: { google: 'google-genai' }, keyUrl: 'https://aistudio.google.com/api-keys' },
  openai: { id: 'openai', kind: 'official', formats: { openai: 'openai-images' }, keyUrl: 'https://platform.openai.com/api-keys' },
  mogu: MOGU,
  custom: { id: 'custom', kind: 'custom', formats: { google: 'google-genai', volcengine: 'volcengine-ark', openai: 'openai-images' } },
}

const KIND_ORDER: Record<AiUpstreamKind, number> = { official: 0, relay: 1, custom: 2 }

export const isMediaModelProvider = (provider: string): provider is MediaModelProvider =>
  (MEDIA_MODEL_PROVIDERS as readonly string[]).includes(provider)

/** The upstreams a model family can be reached through: the vendor first, other relays last. */
export const upstreamsFor = (provider: MediaModelProvider): AiUpstream[] =>
  AI_UPSTREAMS.filter(id => AI_UPSTREAM_DEFINITIONS[id].formats[provider])
    .sort((a, b) => KIND_ORDER[AI_UPSTREAM_DEFINITIONS[a].kind] - KIND_ORDER[AI_UPSTREAM_DEFINITIONS[b].kind])

/**
 * The upstreams a family's channel list offers: the vendor and any compatible relay. An all-in-one
 * relay has its own entry instead (`bundleUpstreams`), though its connections serve the family.
 */
export const pickableUpstreams = (provider: MediaModelProvider): AiUpstream[] =>
  upstreamsFor(provider).filter(id => !AI_UPSTREAM_DEFINITIONS[id].bundle)

/** The all-in-one relays, each a first-level entry where one key opens every use. */
export const bundleUpstreams = (): AiUpstream[] => AI_UPSTREAMS.filter(id => AI_UPSTREAM_DEFINITIONS[id].bundle)
export const isBundleUpstream = (upstream: string): upstream is AiUpstream =>
  AiUpstreamSchema.safeParse(upstream).success && Boolean(AI_UPSTREAM_DEFINITIONS[upstream as AiUpstream].bundle)

/** The connections the chosen uses open, in the relay's order. */
export const bundleMembers = (upstream: AiUpstream, uses: readonly BundleUse[]): BundleMember[] =>
  (AI_UPSTREAM_DEFINITIONS[upstream].bundle?.members ?? []).filter(member => uses.includes(member.use))

/** The member a connection of this family and capability is, when it belongs to the relay's bundle. */
export const bundleMemberOf = (upstream: AiUpstream, family: string, capability: string): BundleMember | undefined =>
  (AI_UPSTREAM_DEFINITIONS[upstream].bundle?.members ?? []).find(member => member.family === family && member.capability === capability)

/** The member a platform channel is, told by the models it serves (a channel has no capability of its own). */
export const bundleMemberServing = (upstream: AiUpstream, family: string, models: readonly string[]): BundleMember | undefined =>
  bundleMemberOf(upstream, family, family === 'llm' ? 'llm' : integratedMediaModels(family).find(item => models.includes(item.model))?.capability ?? 'image')

/** The models a bundle member serves: the relay's models of its family and capability. Empty for language. */
export const bundleMemberModels = (upstream: AiUpstream, member: BundleMember): string[] =>
  member.family === 'llm' ? [] : integratedMediaModels(member.family, member.capability as 'image' | 'video')
    .map(item => item.model).filter(model => upstreamServes(upstream, member.family, model))

/** The sites a bundle member's requests go to. */
export const bundleMemberSites = (upstream: AiUpstream, member: BundleMember): readonly UpstreamSite[] => {
  const models = bundleMemberModels(upstream, member)
  return upstreamSites(upstream, member.family).filter(site => site.models.some(model => models.includes(model)))
}

/** The relay's own names for a member's models, as a new connection is given them. */
export const bundleMemberAliases = (upstream: AiUpstream, member: BundleMember): Record<string, string> => {
  const models = bundleMemberModels(upstream, member)
  return Object.fromEntries(Object.entries(upstreamModelAliases(upstream, member.family)).filter(([model]) => models.includes(model)))
}

/** The vendor's own upstream: the default of every new connection. */
export const officialUpstream = (provider: MediaModelProvider): AiUpstream =>
  upstreamsFor(provider).find(id => AI_UPSTREAM_DEFINITIONS[id].kind === 'official')!

/** The format an upstream speaks for a family, or undefined when it does not serve that family. */
export const apiFormatOf = (upstream: AiUpstream, provider: string): MediaApiFormat | undefined =>
  isMediaModelProvider(provider) ? AI_UPSTREAM_DEFINITIONS[upstream].formats[provider] : undefined

/** Whether connections of this upstream can serve a model of the family. */
export const upstreamServes = (upstream: AiUpstream, provider: string, model?: string): boolean => {
  if (!apiFormatOf(upstream, provider)) return false
  const models = AI_UPSTREAM_DEFINITIONS[upstream].models
  return model === undefined || !models || models.includes(model)
}

/** The sites of a relay family, in display order; empty for an upstream with one address. */
export const upstreamSites = (upstream: AiUpstream, provider: string): readonly UpstreamSite[] =>
  isMediaModelProvider(provider) ? AI_UPSTREAM_DEFINITIONS[upstream].sites?.[provider] ?? [] : []

/** The site that serves a model, when the upstream splits its family over several. */
export const upstreamSiteFor = (upstream: AiUpstream, provider: string, model: string): UpstreamSite | undefined =>
  upstreamSites(upstream, provider).find(site => site.models.includes(model))

/** The relay's own model names for a family, to fill into a new connection. */
export const upstreamModelAliases = (upstream: AiUpstream, provider: string): Readonly<Record<string, string>> =>
  isMediaModelProvider(provider) ? AI_UPSTREAM_DEFINITIONS[upstream].modelAliases?.[provider] ?? {} : {}

/**
 * What the address of a connection is: `fixed` (the vendor's, nothing to fill in), `sites` (a
 * relay's known addresses, one per group of models, each editable), `preset` (a relay's known
 * address, editable) or `required` (the connection must name one).
 */
export const upstreamAddressRule = (upstream: AiUpstream, provider: string): 'fixed' | 'sites' | 'preset' | 'required' => {
  const definition = AI_UPSTREAM_DEFINITIONS[upstream]
  if (definition.kind === 'official') return 'fixed'
  if (upstreamSites(upstream, provider).length) return 'sites'
  return definition.baseUrl ? 'preset' : 'required'
}

/** Why a connection's single address does not fit its upstream, or undefined when it does. */
export const upstreamAddressIssue = (upstream: AiUpstream, provider: string, baseUrl: string | undefined): 'not_allowed' | 'required' | undefined => {
  const rule = upstreamAddressRule(upstream, provider)
  const address = baseUrl?.trim()
  if (rule === 'fixed' || rule === 'sites') return address ? 'not_allowed' : undefined
  return rule === 'required' && !address ? 'required' : undefined
}

/** Site addresses a connection may override: only its upstream's sites for the family. */
export const SiteUrlsSchema = z.record(z.string().trim().min(1).max(64), z.url().max(2_000)).refine(value => Object.keys(value).length <= 16)
export type SiteUrls = z.infer<typeof SiteUrlsSchema>
export const unknownSiteIds = (upstream: AiUpstream, provider: string, siteUrls: SiteUrls | undefined): string[] => {
  const ids = new Set(upstreamSites(upstream, provider).map(site => site.id))
  return Object.keys(siteUrls ?? {}).filter(id => !ids.has(id))
}

/**
 * Only a relay with one address may move a request to another path on it. The vendor's paths
 * are its own, and a relay with known sites already says where each request goes.
 */
export const upstreamAllowsCustomPaths = (upstream: AiUpstream, provider: string): boolean => {
  const rule = upstreamAddressRule(upstream, provider)
  return rule === 'preset' || rule === 'required'
}

/**
 * The address requests of a connection go to: the vendor's, the site serving the model (or the
 * connection's own address for that site), the connection's own, or the relay's known one.
 * Undefined only for a connection missing a required address.
 */
export const upstreamBaseUrl = (upstream: AiUpstream, provider: string, baseUrl?: string, model?: string, siteUrls?: SiteUrls): string | undefined => {
  const format = apiFormatOf(upstream, provider)
  if (!format) return undefined
  const definition = AI_UPSTREAM_DEFINITIONS[upstream]
  if (definition.kind === 'official') return API_FORMAT_OFFICIAL_BASE_URLS[format]
  const site = model ? upstreamSiteFor(upstream, provider, model) : undefined
  if (site) return (siteUrls?.[site.id]?.trim() || site.baseUrl).replace(/\/+$/, '')
  return baseUrl?.trim().replace(/\/+$/, '') || definition.baseUrl
}

/**
 * The upstream a stored connection belongs to. Connections saved before upstreams existed were the
 * vendor's own, or, when they named an address, a compatible relay; the same reading applies to a
 * vendor connection that still carries an address.
 */
export const effectiveUpstream = (provider: string, upstream: string | null | undefined, baseUrl?: string): AiUpstream | undefined => {
  if (!isMediaModelProvider(provider)) return undefined
  const parsed = AiUpstreamSchema.safeParse(upstream)
  const id = parsed.success && apiFormatOf(parsed.data, provider) ? parsed.data : officialUpstream(provider)
  return AI_UPSTREAM_DEFINITIONS[id].kind === 'official' && baseUrl?.trim() ? 'custom' : id
}

/**
 * Language connections speak the OpenAI-compatible API with any address, so a relay's address there
 * is only a convenience: picking it fills the field. These are the relays offering one.
 */
export const llmUpstreams = (): AiUpstream[] => AI_UPSTREAMS.filter(id => AI_UPSTREAM_DEFINITIONS[id].llmBaseUrl)

/** The relay whose language address a connection uses, when it uses one unchanged. */
export const llmUpstreamOf = (baseUrl: string): AiUpstream | undefined => {
  const address = baseUrl.trim().replace(/\/+$/, '')
  return llmUpstreams().find(id => AI_UPSTREAM_DEFINITIONS[id].llmBaseUrl === address)
}

/** The upstream enum a family's credentials accept, for schemas. */
export const upstreamSchemaFor = (provider: MediaModelProvider) =>
  z.enum(upstreamsFor(provider) as [AiUpstream, ...AiUpstream[]])

/** The uses of a bundle, each once. */
export const BundleUsesSchema = z.array(BundleUseSchema).min(1).max(BUNDLE_USES.length)
  .refine(uses => new Set(uses).size === uses.length, { message: 'Each use once.' })

/**
 * What every bundle form shares: the relay, its one key, the uses and the site addresses someone
 * changed. Another key of the same relay is another bundle, with its own share of the traffic.
 */
export const bundleShape = (secret: z.ZodString) => ({
  upstream: AiUpstreamSchema.refine(isBundleUpstream, { message: 'This upstream is not added from its own entry.' }),
  apiKey: secret,
  uses: BundleUsesSchema,
  siteUrls: SiteUrlsSchema.optional(),
})

export const checkBundleSites = (value: { upstream: AiUpstream; siteUrls?: SiteUrls | undefined }, ctx: z.core.$RefinementCtx<unknown>): void => {
  const known = new Set(MEDIA_MODEL_PROVIDERS.flatMap(provider => upstreamSites(value.upstream, provider).map(site => site.id)))
  for (const id of Object.keys(value.siteUrls ?? {})) {
    if (!known.has(id)) ctx.addIssue({ code: 'custom', path: ['siteUrls', id], message: 'This relay has no such address.' })
  }
}
