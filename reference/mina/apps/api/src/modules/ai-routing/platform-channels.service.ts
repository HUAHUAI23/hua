/**
 * The administration side of platform channels: the AI services overview, channel changes, the
 * connection test and per-model splits. Every change drops the router's cached snapshot on all
 * replicas, so the next request already routes by it.
 */
import {
  CreatePlatformBundleSchema,
  DiscoverPlatformUpstreamModelsSchema,
  UpdatePlatformBundleSchema,
  type CreatePlatformBundle,
  type DiscoverPlatformUpstreamModels,
  type UpdatePlatformBundle,
  CreatePlatformChannelSchema,
  SavePlatformModelRouteSchema,
  UpdatePlatformChannelSchema,
  type CreatePlatformChannel,
  type PlatformChannel as PlatformChannelView,
  type PlatformModelRoute,
  type SavePlatformModelRoute,
  type SystemProvider,
  type SystemProviderConfig,
  type SystemSettingsOverview,
  type TestPlatformChannelResponse,
  type UpdatePlatformChannel,
} from '@mina/contracts/modules/admin'
import { integratedMediaModels } from '@mina/contracts/modules/tasks/model-display-names'
import {
  apiFormatOf,
  bundleMemberServing,
  effectiveUpstream,
  isMediaModelProvider,
  officialUpstream,
  upstreamAddressIssue,
  unknownSiteIds,
  upstreamAllowsCustomPaths,
  upstreamSites,
  type AiUpstream,
  type SiteUrls,
} from '@mina/contracts/schemas/ai-upstreams'
import { providerEndpointsSchema, type ProviderEndpoints } from '@mina/contracts/schemas/provider-endpoints'

import type { SecretBox } from '../../lib/crypto/secret-box'
import { HttpError } from '../../lib/http/http-error'
import type { AuthActor } from '../accounts/auth-context'
import { assertAdmin } from '../accounts/authorization'
import { AUTH_UNVERIFIED, listUpstreamModels, mediaProbeAddresses, MODELS_UNLISTED, probeConnection, probeMediaAddresses } from '../ai-credentials/connection-probe'
import { bundleLlmAddress, bundlePlan, type BundleMemberPlan } from '../ai-credentials/bundle-plan'
import type { BundleUse } from '@mina/contracts/schemas/ai-upstreams'
import type { CredentialHttpTransport } from '../ai-credentials/credential-http-transport'
import type { SystemSettingsService } from '../system-settings/system-settings.service'
import type { ChannelHealth } from './channel-health'
import type { ModelCapabilityRegistry } from './model-capabilities'
import {
  channelSecretAad,
  channelServes,
  effectiveSplit,
  type DirectorySnapshot,
  type PlatformChannel,
  type PlatformChannelDirectory,
} from './platform-channel-directory'
import type { PlatformChannelPatch, PlatformChannelsRepository, StoredPlatformChannel } from './platform-channels.repository'
import { healthView, platformRouteId } from './route-ids'
import type { RouteTelemetry } from './route-telemetry'

const PROVIDERS: SystemProvider[] = ['google', 'volcengine', 'openai', 'llm']
const conflict = () => new HttpError(409, 'SYSTEM_SETTINGS_CONFLICT', { fallbackMessage: 'Configuration changed. Reload before saving again.', messageKey: 'api_error_system_settings_conflict' })
const notFound = () => new HttpError(404, 'AI_CHANNEL_NOT_FOUND', { fallbackMessage: 'The connection was not found.', messageKey: 'api_error_ai_channel_not_found' })
const preview = (value: string) => value ? `••••${value.slice(-4)}` : ''

/** The models a provider's split is shown for: what the platform offers, or the language tiers. */
export const routedModels = (provider: SystemProvider, config: SystemProviderConfig): { model: string; capability: PlatformModelRoute['capability'] }[] => {
  if (provider === 'llm') {
    return [...new Set([config.chatModel, config.mainModel, config.fastModel, config.judgeModel,
      ...Object.values(config.accountModelDefaults ?? {})].filter((model): model is string => Boolean(model)))]
      .map(model => ({ model, capability: 'llm' as const }))
  }
  return integratedMediaModels(provider).filter(item => {
    const enabled = item.capability === 'image' ? config.imageModels : config.videoModels
    return !enabled.length || enabled.includes(item.model)
  }).map(item => ({ model: item.model, capability: item.capability }))
}

const invalidUpstream = () => new HttpError(400, 'AI_CHANNEL_UPSTREAM_INVALID', { fallbackMessage: 'This upstream does not serve the provider\'s models.', messageKey: 'api_error_ai_channel_upstream_invalid' })
const relayAddressRequired = () => new HttpError(400, 'AI_CHANNEL_ENDPOINT_REQUIRED', { fallbackMessage: 'This relay needs its address.', messageKey: 'api_error_ai_channel_relay_address_required' })
const officialAddressFixed = () => new HttpError(400, 'AI_CHANNEL_ADDRESS_FIXED', { fallbackMessage: 'This channel has fixed addresses; choose another relay to use your own.', messageKey: 'api_error_ai_channel_address_fixed' })
const unknownSite = () => new HttpError(400, 'AI_CHANNEL_UPSTREAM_INVALID', { fallbackMessage: 'This channel has no such address.', messageKey: 'api_error_ai_channel_upstream_invalid' })

/** The upstream a new media channel belongs to: the one asked for, or the vendor's own API. */
const newChannelUpstream = (provider: SystemProvider, requested: AiUpstream | undefined): AiUpstream | undefined => {
  if (!isMediaModelProvider(provider)) {
    if (requested) throw invalidUpstream()
    return undefined
  }
  const upstream = requested ?? officialUpstream(provider)
  if (!apiFormatOf(upstream, provider)) throw invalidUpstream()
  return upstream
}

/**
 * A media channel's addresses must fit its upstream: none on the vendor's own API, a changed site
 * address only for the relay's own sites, one address on a relay whose address is not known.
 * Paths are a relay's only, checked against the format it speaks. A site address equal to the
 * relay's own is not kept, so the channel follows the relay if it moves.
 */
const checkedConnection = (provider: SystemProvider, upstream: AiUpstream | undefined, input: { endpoints: ProviderEndpoints; baseUrl: string; siteUrls: SiteUrls }): { endpoints: ProviderEndpoints; siteUrls: SiteUrls } => {
  if (!upstream) return { endpoints: {}, siteUrls: {} }
  const issue = upstreamAddressIssue(upstream, provider, input.baseUrl)
  if (issue === 'required') throw relayAddressRequired()
  if (issue === 'not_allowed') throw officialAddressFixed()
  if (unknownSiteIds(upstream, provider, input.siteUrls).length) throw unknownSite()
  const defaults = new Map(upstreamSites(upstream, provider).map(site => [site.id, site.baseUrl]))
  const siteUrls: SiteUrls = Object.fromEntries(Object.entries(input.siteUrls).map(([id, url]) => [id, url.trim().replace(/\/+$/, '')] as const)
    .filter(([id, url]) => url && url !== defaults.get(id)))
  const format = apiFormatOf(upstream, provider)
  const endpoints = format && upstreamAllowsCustomPaths(upstream, provider) ? providerEndpointsSchema(format).parse(input.endpoints) : {}
  return { endpoints, siteUrls }
}

export class PlatformChannelsService {
  constructor(
    private readonly repository: PlatformChannelsRepository,
    private readonly directory: PlatformChannelDirectory,
    private readonly settings: SystemSettingsService,
    private readonly secretBox: SecretBox,
    private readonly transport: CredentialHttpTransport,
    private readonly health: ChannelHealth,
    private readonly telemetry: RouteTelemetry,
    private readonly capabilities?: ModelCapabilityRegistry,
  ) {}

  async overview(actor: AuthActor): Promise<SystemSettingsOverview> {
    assertAdmin(actor)
    // The console always shows what is committed, not this replica's cached copy.
    this.directory.invalidate(false)
    const [snapshot, views] = await Promise.all([this.directory.snapshot(), Promise.all(PROVIDERS.map(provider => this.settings.providerView(provider)))])
    const ids = [...snapshot.channels.values()].flat().map(channel => platformRouteId(channel.id))
    const [traffic] = await Promise.all([this.telemetry.summary(ids), this.capabilities?.preload(ids)])
    return {
      encryptionAvailable: this.settings.encryptionAvailable,
      traffic: { scope: traffic.scope, windowMinutes: traffic.windowMinutes },
      items: views.map(view => ({
        ...view,
        channels: (snapshot.channels.get(view.provider) ?? []).map(channel => this.channelView(channel, traffic.channels[platformRouteId(channel.id)])),
        routes: this.routes(snapshot, view.provider, view.config),
      })),
    }
  }

  async createChannel(actor: AuthActor, provider: SystemProvider, raw: CreatePlatformChannel): Promise<SystemSettingsOverview> {
    assertAdmin(actor)
    const input = CreatePlatformChannelSchema.parse(raw)
    this.assertEncryption()
    if (provider === 'llm' && !input.baseUrl) throw this.endpointRequired()
    const upstream = newChannelUpstream(provider, input.upstream)
    const snapshot = await this.directory.snapshot()
    const id = `ai_channel_${crypto.randomUUID()}`
    const now = new Date().toISOString()
    const position = Math.max(-1, ...(snapshot.channels.get(provider) ?? []).filter(channel => channel.origin === 'database').map(channel => channel.position)) + 1
    await this.repository.create({
      id, provider, ...(upstream ? { upstream } : {}), name: input.name, baseUrl: input.baseUrl, secret: this.seal(id, input.apiKey), keyPreview: preview(input.apiKey),
      models: input.models, modelAliases: input.modelAliases, ...checkedConnection(provider, upstream, input),
      weight: input.weight, limits: provider === 'llm' ? input.limits : {},
      enabled: input.enabled, position, revision: 1, createdAt: now, updatedAt: now,
    }, actor.userId)
    this.directory.invalidate()
    return this.overview(actor)
  }

  async updateChannel(actor: AuthActor, channelId: string, raw: UpdatePlatformChannel): Promise<SystemSettingsOverview> {
    assertAdmin(actor)
    const { expectedRevision, apiKey, resetDetected, ...input } = UpdatePlatformChannelSchema.parse(raw)
    const current = await this.repository.find(channelId)
    if (!current || current.deletedAt) throw notFound()
    if (current.provider === 'llm' && input.baseUrl === '') throw this.endpointRequired()
    if (apiKey) this.assertEncryption()
    const upstream = effectiveUpstream(current.provider, current.upstream, current.baseUrl)
    const patch: PlatformChannelPatch = {
      ...Object.fromEntries(Object.entries(input).filter(([, value]) => value !== undefined)),
      ...(current.provider === 'llm' && current.upstream && current.upstream !== 'custom' && input.modelAliases !== undefined
        ? { modelAliases: {} } : {}),
      ...(input.endpoints || input.baseUrl !== undefined || input.siteUrls
        ? checkedConnection(current.provider, upstream, {
          endpoints: input.endpoints ?? current.endpoints, baseUrl: input.baseUrl ?? current.baseUrl, siteUrls: input.siteUrls ?? current.siteUrls,
        }) : {}),
      ...(apiKey ? { secret: this.seal(channelId, apiKey), keyPreview: preview(apiKey) } : {}),
    }
    // Forgetting what the upstream taught changes no stored field, so it leaves the revision alone.
    if (Object.keys(patch).length && !await this.repository.update(channelId, expectedRevision, patch, actor.userId)) throw conflict()
    this.directory.invalidate()
    // A new key or address is a fresh start: the old one's failures say nothing about it.
    if (apiKey || input.baseUrl !== undefined || input.siteUrls !== undefined || input.endpoints !== undefined || input.enabled) this.health.reportSuccess(platformRouteId(channelId))
    // Another address or model may accept more than the old one did.
    if (resetDetected || (input.baseUrl !== undefined && input.baseUrl !== current.baseUrl) || input.modelAliases !== undefined) {
      await this.capabilities?.forget(platformRouteId(channelId))
    }
    return this.overview(actor)
  }

  async deleteChannel(actor: AuthActor, channelId: string, expectedRevision: number): Promise<SystemSettingsOverview> {
    assertAdmin(actor)
    if (!await this.repository.softDelete(channelId, expectedRevision, actor.userId)) {
      if (!await this.repository.find(channelId)) throw notFound()
      throw conflict()
    }
    this.directory.invalidate()
    return this.overview(actor)
  }

  async testChannel(actor: AuthActor, channelId: string): Promise<TestPlatformChannelResponse> {
    assertAdmin(actor)
    const channel = await this.directory.channel(channelId)
    if (!channel) throw notFound()
    if (!channel.apiKey) return { ok: false, errorCode: 'AI_CREDENTIAL_MISSING', discoveredModels: [] }
    const upstream = effectiveUpstream(channel.provider, channel.upstream, channel.baseUrl)
    const format = upstream ? apiFormatOf(upstream, channel.provider) : undefined
    if (channel.provider !== 'llm' && (!upstream || !format)) return { ok: false, errorCode: 'AI_CHANNEL_UPSTREAM_INVALID', discoveredModels: [] }
    // The vendor's own API is asked at its own address; a relay at each address it uses, known or entered.
    const result = upstream && format
      ? await probeMediaAddresses(this.transport, {
          format, apiKey: channel.apiKey, endpoints: channel.endpoints,
          addresses: mediaProbeAddresses(upstream, channel.provider, { baseUrl: channel.baseUrl, siteUrls: channel.siteUrls, models: channel.models }),
        })
      : await probeConnection(this.transport, {
          format: 'openai_compatible', apiKey: channel.apiKey,
          ...(channel.baseUrl ? { baseUrl: channel.baseUrl } : {}),
        })
    const at = new Date().toISOString()
    // An inconclusive probe is a notice, not evidence of a channel failure.
    if (channel.origin === 'database' && result.errorCode !== MODELS_UNLISTED && result.errorCode !== AUTH_UNVERIFIED) {
      await this.repository.recordStatus(channelId, result.ok ? { kind: 'success', at } : { kind: 'failure', at, errorCode: result.errorCode ?? 'AI_PROVIDER_UNAVAILABLE' })
    }
    if (result.ok) this.health.reportSuccess(platformRouteId(channelId))
    return { ok: result.ok, ...(result.errorCode ? { errorCode: result.errorCode } : {}), discoveredModels: result.discoveredModels, latencyMs: result.latencyMs }
  }

  /**
   * One all-in-one relay key (蘑菇云) opening a platform channel per chosen use and model family,
   * all at once. They share a bundle id, show up as one entry and split traffic like any channel.
   */
  async createBundle(actor: AuthActor, raw: CreatePlatformBundle): Promise<SystemSettingsOverview> {
    assertAdmin(actor)
    const input = CreatePlatformBundleSchema.parse(raw)
    this.assertEncryption()
    const bundleId = `ai_bundle_${crypto.randomUUID()}`
    const snapshot = await this.directory.snapshot()
    const now = new Date().toISOString()
    const name = input.name ?? input.upstream
    const channels = bundlePlan(input.upstream, input.uses, input.siteUrls, input.llm?.baseUrl).map((plan): StoredPlatformChannel => {
      const id = `ai_channel_${crypto.randomUUID()}`
      const provider = plan.member.family === 'llm' ? 'llm' : plan.member.family
      const key = input.apiKey
      return {
        id, provider, upstream: input.upstream, bundleId, name, ...this.bundleChannelFields(input.upstream, plan, input.llm),
        secret: this.seal(id, key), keyPreview: preview(key), endpoints: {}, weight: input.weight, limits: {}, enabled: true,
        position: Math.max(-1, ...(snapshot.channels.get(provider) ?? []).filter(channel => channel.origin === 'database').map(channel => channel.position)) + 1,
        revision: 1, createdAt: now, updatedAt: now,
      }
    })
    await this.repository.createMany(channels, actor.userId)
    this.directory.invalidate()
    return this.overview(actor)
  }

  /**
   * Changes a platform bundle. An omitted key keeps the saved one, which a new use takes too; a use
   * left out is removed (its channel stays for tasks it holds).
   */
  async updateBundle(actor: AuthActor, bundleId: string, raw: UpdatePlatformBundle): Promise<SystemSettingsOverview> {
    assertAdmin(actor)
    const input = UpdatePlatformBundleSchema.parse(raw)
    if (input.apiKey) this.assertEncryption()
    const current = await this.bundleChannels(bundleId)
    const upstream = current[0]?.upstream
    if (!upstream) throw notFound()
    const memberOf = (channel: PlatformChannel) => bundleMemberServing(upstream, channel.provider, channel.models)
    const uses = input.uses ?? [...new Set(current.map(channel => memberOf(channel)?.use).filter((use): use is BundleUse => Boolean(use)))]
    const llmChannel = current.find(channel => channel.provider === 'llm')
    const siteUrls = input.siteUrls ?? Object.assign({}, ...current.map(channel => channel.siteUrls))
    const llmBaseUrl = input.llm?.baseUrl ?? llmChannel?.baseUrl
    const llm = llmBaseUrl ? { baseUrl: llmBaseUrl } : undefined
    const snapshot = await this.directory.snapshot()
    const now = new Date().toISOString()
    const name = input.name ?? current[0]!.name
    const created: StoredPlatformChannel[] = []
    for (const plan of bundlePlan(upstream, uses, siteUrls, llmBaseUrl)) {
      const provider = plan.member.family === 'llm' ? 'llm' : plan.member.family
      const existing = current.find(channel => {
        const member = memberOf(channel)
        return member?.family === plan.member.family && member.capability === plan.member.capability
      })
      const given = input.apiKey
      const fields = this.bundleChannelFields(upstream, plan, llm)
      if (existing) {
        const patch: PlatformChannelPatch = {
          name, ...fields,
          ...(input.enabled !== undefined ? { enabled: input.enabled } : {}),
          ...(given ? { secret: this.seal(existing.id, given), keyPreview: preview(given) } : {}),
        }
        if (!await this.repository.update(existing.id, existing.stored!.revision, patch, actor.userId)) throw conflict()
        if (given || input.siteUrls || input.llm?.baseUrl !== undefined) this.health.reportSuccess(platformRouteId(existing.id))
        continue
      }
      // A new use takes the bundle's key: the one given, else the saved one.
      const key = given ?? current.find(channel => channel.apiKey)?.apiKey
      if (!key) throw notFound()
      const id = `ai_channel_${crypto.randomUUID()}`
      created.push({
        id, provider, upstream, bundleId, name, ...fields, secret: this.seal(id, key), keyPreview: preview(key), endpoints: {},
        weight: current[0]?.weight ?? 100, limits: {}, enabled: input.enabled ?? current.some(channel => channel.enabled),
        position: Math.max(-1, ...(snapshot.channels.get(provider) ?? []).filter(channel => channel.origin === 'database').map(channel => channel.position)) + 1,
        revision: 1, createdAt: now, updatedAt: now,
      })
    }
    if (created.length) await this.repository.createMany(created, actor.userId)
    for (const channel of current) {
      const member = memberOf(channel)
      if (member && !uses.includes(member.use)) await this.repository.softDelete(channel.id, channel.stored!.revision, actor.userId)
    }
    this.directory.invalidate()
    return this.overview(actor)
  }

  /** Removes every channel of a bundle; each stays readable for the tasks it already holds. */
  async deleteBundle(actor: AuthActor, bundleId: string): Promise<SystemSettingsOverview> {
    assertAdmin(actor)
    const current = await this.bundleChannels(bundleId)
    if (!current.length) throw notFound()
    for (const channel of current) {
      if (!await this.repository.softDelete(channel.id, channel.stored!.revision, actor.userId)) throw conflict()
    }
    this.directory.invalidate()
    return this.overview(actor)
  }

  /** The models a relay lists for a key, to map the platform's language models onto. */
  async discoverModels(actor: AuthActor, raw: DiscoverPlatformUpstreamModels): Promise<{ models: string[]; errorCode?: string }> {
    assertAdmin(actor)
    const input = DiscoverPlatformUpstreamModelsSchema.parse(raw)
    const address = bundleLlmAddress(input.upstream, input.baseUrl)
    if (!address.baseUrl) return { models: [], errorCode: MODELS_UNLISTED }
    let apiKey = input.apiKey
    if (!apiKey && input.bundleId) {
      const current = await this.bundleChannels(input.bundleId)
      apiKey = (current.find(channel => channel.provider === 'llm') ?? current[0])?.apiKey
    }
    if (!apiKey) return { models: [], errorCode: 'AI_CREDENTIAL_MISSING' }
    return listUpstreamModels(this.transport, address.baseUrl, apiKey)
  }

  /** What a bundle channel carries for its use: models, the relay's names for them, its addresses. */
  private bundleChannelFields(upstream: Parameters<typeof bundleLlmAddress>[0], plan: BundleMemberPlan, llm: { baseUrl?: string | undefined } | undefined) {
    if (plan.member.family === 'llm') {
      return { baseUrl: bundleLlmAddress(upstream, llm?.baseUrl).baseUrl, siteUrls: {}, models: [], modelAliases: {} }
    }
    return { baseUrl: '', siteUrls: plan.siteUrls, models: plan.models, modelAliases: plan.modelAliases }
  }

  private async bundleChannels(bundleId: string): Promise<PlatformChannel[]> {
    this.directory.invalidate(false)
    const snapshot = await this.directory.snapshot()
    return [...snapshot.channels.values()].flat().filter(channel => channel.bundleId === bundleId && channel.origin === 'database')
  }

  /** A bundle channel's capability, from the models it serves. */
  async saveModelRoute(actor: AuthActor, provider: SystemProvider, raw: SavePlatformModelRoute): Promise<SystemSettingsOverview> {
    assertAdmin(actor)
    const input = SavePlatformModelRouteSchema.parse(raw)
    if (input.weights) {
      const snapshot = await this.directory.snapshot()
      const serving = new Set((snapshot.channels.get(provider) ?? [])
        .filter(channel => channel.origin === 'database' && channelServes(channel, input.model)).map(channel => channel.id))
      if (Object.keys(input.weights).some(id => !serving.has(id))) throw notFound()
    }
    await this.repository.saveModelRoute(provider, input.model, input.weights, actor.userId)
    this.directory.invalidate()
    return this.overview(actor)
  }

  private routes(snapshot: DirectorySnapshot, provider: SystemProvider, config: SystemProviderConfig): PlatformModelRoute[] {
    return routedModels(provider, config).map(({ model, capability }) => ({ model, capability, ...effectiveSplit(snapshot, provider, model) }))
  }

  private channelView(channel: PlatformChannel, traffic: { success: number; failure: number } | undefined): PlatformChannelView {
    const stored = channel.stored
    return {
      id: channel.id,
      provider: channel.provider,
      ...(channel.upstream ? { upstream: channel.upstream } : {}),
      ...(channel.bundleId ? { bundleId: channel.bundleId } : {}),
      name: channel.name,
      baseUrl: channel.baseUrl,
      siteUrls: { ...channel.siteUrls },
      keyPreview: stored?.keyPreview ?? preview(channel.apiKey),
      models: [...channel.models],
      modelAliases: { ...channel.modelAliases },
      endpoints: { ...channel.endpoints },
      weight: channel.weight,
      enabled: channel.enabled,
      position: channel.position,
      origin: channel.origin,
      limits: channel.limits ?? {},
      detected: this.capabilities?.list(platformRouteId(channel.id)).slice(0, 64) ?? [],
      revision: stored?.revision ?? 0,
      health: healthView(this.health.snapshot(platformRouteId(channel.id))),
      traffic: traffic ?? { success: 0, failure: 0 },
      ...(stored?.lastErrorCode ? { lastErrorCode: stored.lastErrorCode } : {}),
      ...(stored?.lastErrorAt ? { lastErrorAt: stored.lastErrorAt } : {}),
      ...(stored?.lastSuccessAt ? { lastSuccessAt: stored.lastSuccessAt } : {}),
      ...(stored ? { updatedAt: stored.updatedAt } : {}),
    }
  }

  private seal(id: string, apiKey: string) {
    return this.secretBox.seal(JSON.stringify({ apiKey }), channelSecretAad(id))
  }

  private assertEncryption(): void {
    if (!this.settings.encryptionAvailable) throw new HttpError(503, 'SYSTEM_SETTINGS_ENCRYPTION_UNAVAILABLE', { fallbackMessage: 'Secret encryption is not configured.', messageKey: 'api_error_system_settings_encryption_unavailable' })
  }

  private endpointRequired(): HttpError {
    return new HttpError(400, 'AI_CHANNEL_ENDPOINT_REQUIRED', { fallbackMessage: 'A language model connection needs an API base URL.', messageKey: 'api_error_ai_channel_endpoint_required' })
  }
}

const STATUS_INTERVAL_MS = 60_000

/**
 * Writes a channel's last success / last error for the console, at most once a minute per channel
 * and outcome on each replica: the router reports every request, the database hears a summary.
 */
export class PlatformChannelStatusRecorder {
  readonly #written = new Map<string, number>()

  constructor(private readonly repository: Pick<PlatformChannelsRepository, 'recordStatus'>, private readonly now: () => number = Date.now) {}

  success(channelId: string): void {
    this.#write(channelId, 'success', () => this.repository.recordStatus(channelId, { kind: 'success', at: new Date(this.now()).toISOString() }))
  }

  failure(channelId: string, errorCode: string): void {
    this.#write(channelId, 'failure', () => this.repository.recordStatus(channelId, { kind: 'failure', at: new Date(this.now()).toISOString(), errorCode }))
  }

  #write(channelId: string, kind: string, write: () => Promise<void>): void {
    // Environment channels have no row to write to.
    if (channelId.startsWith('env:')) return
    const key = `${kind}:${channelId}`, now = this.now()
    if (now - (this.#written.get(key) ?? Number.NEGATIVE_INFINITY) < STATUS_INTERVAL_MS) return
    if (this.#written.size > 10_000) this.#written.clear()
    this.#written.set(key, now)
    void write().catch(() => this.#written.delete(key))
  }
}
