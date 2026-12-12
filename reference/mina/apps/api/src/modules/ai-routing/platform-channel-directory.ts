/**
 * The platform's channels and per-model splits as the router reads them on every request. One
 * snapshot is served from memory and reloaded after a short TTL; a save drops it at once on the
 * saving replica and, with the Redis bridge, on every other one. Keys are decrypted once per load.
 *
 * Until the first channel of a provider is saved, its environment configuration stands in as
 * read-only channels, the same way a stored settings row used to replace the environment.
 */
import type { SystemProvider } from '@mina/contracts/modules/admin'
import type { ModelEndpointLimits } from '@mina/contracts/schemas/model-call'
import type { ProviderEndpoints } from '@mina/contracts/schemas/provider-endpoints'
import { effectiveUpstream, isMediaModelProvider, upstreamServes, type AiUpstream } from '@mina/contracts/schemas/ai-upstreams'

import { appLogger, type AppLogger } from '../../lib/logger/logger'
import type { SecretBox } from '../../lib/crypto/secret-box'
import type { RealtimeBridge } from '../../lib/realtime/realtime-bridge'
import type { PlatformChannelsRepository, StoredPlatformChannel } from './platform-channels.repository'

const CHANGE_CHANNEL = 'ai-route-config'
const DEFAULT_TTL_MS = 10_000

export interface PlatformChannel {
  id: string
  provider: SystemProvider
  /** Media channels: the vendor or relay the key belongs to; a language channel only when a relay bundle opened it. */
  upstream?: AiUpstream
  /** The channels one all-in-one relay key opened together, managed as one. */
  bundleId?: string
  name: string
  /** The channel's own address; empty on the vendor's API and on a relay at its known address. */
  baseUrl: string
  /** A relay with known sites: the addresses this channel changed, by site id. */
  siteUrls: Readonly<Record<string, string>>
  apiKey: string
  models: readonly string[]
  modelAliases: Readonly<Record<string, string>>
  /** Per-operation addresses that replace the provider's paths. */
  endpoints: Readonly<ProviderEndpoints>
  weight: number
  /** Language channels: what the administrator said about the model. */
  limits?: ModelEndpointLimits
  enabled: boolean
  position: number
  origin: 'database' | 'env'
  /** The stored row, for the console; absent on environment channels. */
  stored?: StoredPlatformChannel
}

export interface DirectorySnapshot {
  /** Every live channel of each provider, enabled or not, in display order. */
  channels: ReadonlyMap<SystemProvider, readonly PlatformChannel[]>
  /** `${provider}\n${model}` → channel id → weight. */
  routes: ReadonlyMap<string, ReadonlyMap<string, number>>
}

export interface PlatformCandidate {
  channel: PlatformChannel
  weight: number
}

export const channelSecretAad = (id: string): string => `platform-ai-channel:${id}`
const routeKey = (provider: string, model: string): string => `${provider}\n${model}`

/**
 * Every media channel reads back with its upstream, including one saved before upstreams existed;
 * a language channel keeps the relay that opened it, if any.
 */
const withUpstream = (stored: Pick<StoredPlatformChannel, 'provider' | 'upstream' | 'baseUrl'>): { upstream?: AiUpstream } => {
  const upstream = isMediaModelProvider(stored.provider) ? effectiveUpstream(stored.provider, stored.upstream, stored.baseUrl) : stored.upstream
  return upstream ? { upstream } : {}
}

/**
 * A channel serves a model unless it lists models and this is not one of them, or its upstream
 * does not offer the model.
 */
export const channelServes = (channel: { provider: string; upstream?: AiUpstream; models: readonly string[] }, model: string): boolean =>
  (channel.models.length === 0 || channel.models.includes(model))
  && (!channel.upstream || !isMediaModelProvider(channel.provider) || upstreamServes(channel.upstream, channel.provider, model))

export class PlatformChannelDirectory {
  #snapshot: { value: DirectorySnapshot; loadedAt: number } | undefined
  #loading: Promise<DirectorySnapshot> | undefined
  #generation = 0
  #stop: (() => void) | undefined
  readonly #now: () => number

  constructor(
    private readonly repository: PlatformChannelsRepository,
    private readonly secretBox: SecretBox,
    private readonly environment: () => readonly PlatformChannel[],
    private readonly options: {
      ttlMs?: number
      bridge?: Pick<RealtimeBridge, 'publish' | 'subscribe'>
      now?: () => number
      logger?: Pick<AppLogger, 'warn'>
    } = {},
  ) {
    this.#now = options.now ?? Date.now
  }

  start(): void {
    if (this.#stop || !this.options.bridge) return
    this.#stop = this.options.bridge.subscribe(CHANGE_CHANNEL, () => this.invalidate(false))
  }

  stop(): void {
    this.#stop?.()
    this.#stop = undefined
  }

  /** Drops the cached snapshot; `broadcast` tells the other replicas to do the same. */
  invalidate(broadcast = true): void {
    this.#generation += 1
    this.#snapshot = undefined
    if (broadcast) this.options.bridge?.publish(CHANGE_CHANNEL, { at: this.#now() })
  }

  async snapshot(): Promise<DirectorySnapshot> {
    const cached = this.#snapshot
    if (cached && this.#now() - cached.loadedAt < (this.options.ttlMs ?? DEFAULT_TTL_MS)) return cached.value
    // One read at a time; a save during the read starts a fresh one rather than caching stale rows.
    if (!this.#loading) {
      const generation = this.#generation
      this.#loading = this.#load().then(value => {
        if (generation === this.#generation) this.#snapshot = { value, loadedAt: this.#now() }
        return value
      }).finally(() => { this.#loading = undefined })
    }
    return this.#loading
  }

  /** Enabled channels that serve the model, with the weight this model gives each. */
  async candidates(provider: SystemProvider, model: string): Promise<PlatformCandidate[]> {
    const snapshot = await this.snapshot()
    return candidatesFrom(snapshot, provider, model)
  }

  /**
   * A channel a task already submitted to, including one paused or deleted since: the provider's
   * task id only exists there.
   */
  async channel(id: string): Promise<PlatformChannel | undefined> {
    const snapshot = await this.snapshot()
    for (const channels of snapshot.channels.values()) {
      const found = channels.find(channel => channel.id === id)
      if (found) return found
    }
    const environment = this.environment().find(channel => channel.id === id)
    if (environment) return environment
    const stored = await this.repository.find(id)
    return stored ? this.#resolve(stored) : undefined
  }

  async #load(): Promise<DirectorySnapshot> {
    const { channels, routes } = await this.repository.load()
    const byProvider = new Map<SystemProvider, PlatformChannel[]>()
    for (const stored of channels) {
      const list = byProvider.get(stored.provider) ?? []
      list.push(this.#resolve(stored))
      byProvider.set(stored.provider, list)
    }
    for (const channel of this.environment()) {
      if (byProvider.has(channel.provider) && byProvider.get(channel.provider)!.some(item => item.origin === 'database')) continue
      const list = byProvider.get(channel.provider) ?? []
      list.push(channel)
      byProvider.set(channel.provider, list)
    }
    const routeMap = new Map<string, Map<string, number>>()
    for (const route of routes) {
      const key = routeKey(route.provider, route.model)
      const weights = routeMap.get(key) ?? new Map<string, number>()
      weights.set(route.channelId, route.weight)
      routeMap.set(key, weights)
    }
    return { channels: byProvider, routes: routeMap }
  }

  #resolve(stored: StoredPlatformChannel): PlatformChannel {
    let apiKey = ''
    try {
      apiKey = JSON.parse(this.secretBox.open(stored.secret, channelSecretAad(stored.id))).apiKey ?? ''
    } catch (error) {
      // One unreadable key (a retired encryption key, say) takes that channel out, not the pool.
      (this.options.logger ?? appLogger).warn({ error, channelId: stored.id }, 'Platform AI channel key could not be decrypted.')
    }
    return {
      id: stored.id,
      provider: stored.provider,
      ...withUpstream(stored),
      ...(stored.bundleId ? { bundleId: stored.bundleId } : {}),
      name: stored.name,
      baseUrl: stored.baseUrl,
      siteUrls: stored.siteUrls ?? {},
      apiKey,
      models: stored.models,
      modelAliases: stored.modelAliases,
      endpoints: stored.endpoints,
      weight: stored.weight,
      ...(stored.limits ? { limits: stored.limits } : {}),
      enabled: stored.enabled && !stored.deletedAt,
      position: stored.position,
      origin: 'database',
      stored,
    }
  }
}

/** A model's own split, when it has one. */
export const splitFor = (snapshot: DirectorySnapshot, provider: SystemProvider, model: string): ReadonlyMap<string, number> | undefined =>
  snapshot.routes.get(routeKey(provider, model))

export const candidatesFrom = (snapshot: DirectorySnapshot, provider: SystemProvider, model: string): PlatformCandidate[] => {
  const override = splitFor(snapshot, provider, model)
  return (snapshot.channels.get(provider) ?? [])
    .filter(channel => channel.enabled && channel.apiKey && channelServes(channel, model))
    // A model with its own split gives a channel it does not list nothing: it is standby there.
    .map(channel => ({ channel, weight: override ? override.get(channel.id) ?? 0 : channel.weight }))
}

/** Whether a model has its own split, and the split it actually runs with. */
export const effectiveSplit = (snapshot: DirectorySnapshot, provider: SystemProvider, model: string): { custom: boolean; weights: Record<string, number> } => {
  const override = splitFor(snapshot, provider, model)
  const weights: Record<string, number> = {}
  for (const channel of snapshot.channels.get(provider) ?? []) {
    if (!channelServes(channel, model)) continue
    weights[channel.id] = override ? override.get(channel.id) ?? 0 : channel.weight
  }
  return { custom: Boolean(override), weights }
}
