/** Persistence boundary for the platform's AI channels and per-model traffic splits. */
import type { SystemProvider } from '@mina/contracts/modules/admin'

import type { ModelEndpointLimits } from '@mina/contracts/schemas/model-call'
import type { ProviderEndpoints } from '@mina/contracts/schemas/provider-endpoints'
import type { AiUpstream } from '@mina/contracts/schemas/ai-upstreams'

import type { SealedSecret } from '../../lib/crypto/secret-box'

export interface StoredPlatformChannel {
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
  siteUrls: Record<string, string>
  secret: SealedSecret
  keyPreview: string
  models: string[]
  modelAliases: Record<string, string>
  /** Per-operation addresses that replace the provider's paths. */
  endpoints: ProviderEndpoints
  weight: number
  /** Language channels: the model's capacity as configured; empty learns it from the upstream. */
  limits?: ModelEndpointLimits
  enabled: boolean
  position: number
  revision: number
  lastErrorCode?: string
  lastErrorAt?: string
  lastSuccessAt?: string
  deletedAt?: string
  createdAt: string
  updatedAt: string
}

export interface StoredModelRoute {
  provider: SystemProvider
  model: string
  channelId: string
  weight: number
}

export type PlatformChannelPatch = Partial<Pick<StoredPlatformChannel,
  'name' | 'baseUrl' | 'siteUrls' | 'secret' | 'keyPreview' | 'models' | 'modelAliases' | 'endpoints' | 'weight' | 'limits' | 'enabled' | 'position'>>

export interface PlatformChannelsRepository {
  /** Every live channel and every per-model override, in one read. */
  load(): Promise<{ channels: StoredPlatformChannel[]; routes: StoredModelRoute[] }>
  /** A channel by id, deleted ones included: a submitted task still polls the channel it used. */
  find(id: string): Promise<StoredPlatformChannel | undefined>
  create(channel: StoredPlatformChannel, actorId: string): Promise<void>
  /** Several channels at once, all or none: one all-in-one relay key opening every use. */
  createMany(channels: readonly StoredPlatformChannel[], actorId: string): Promise<void>
  /** `undefined` when the channel is gone or its revision moved on. */
  update(id: string, expectedRevision: number, patch: PlatformChannelPatch, actorId: string): Promise<StoredPlatformChannel | undefined>
  softDelete(id: string, expectedRevision: number, actorId: string): Promise<boolean>
  /** Replaces a model's split; `null` removes it so the model follows the channels' weights. */
  saveModelRoute(provider: SystemProvider, model: string, weights: Record<string, number> | null, actorId: string): Promise<void>
  /** Durable status for the console; callers throttle it. */
  recordStatus(id: string, status: { kind: 'success'; at: string } | { kind: 'failure'; at: string; errorCode: string }): Promise<void>
}
