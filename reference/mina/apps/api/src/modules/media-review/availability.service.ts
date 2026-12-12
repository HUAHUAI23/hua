/**
 * Whether real-person mode can be turned on for an account (docs/design/media-review): some connection
 * of its video pool must have ready review settings and go through an upstream that can carry
 * registered media for one of the models it serves. Computed on read, never stored.
 */
import type { MediaReviewAvailability, MediaReviewConnection } from '@mina/contracts/modules/media-review'
import type { AiUpstream } from '@mina/contracts/schemas/ai-upstreams'

import type { MediaReviewRepository } from './media-review.repository'
import type { ReviewDriverRegistry } from './review-driver'

/** One connection of a video pool: what it is, where it goes, and the video models it serves. */
export interface VideoPoolConnection {
  connection: MediaReviewConnection
  upstream: AiUpstream | undefined
  provider: string
  models: readonly string[]
}

export interface VideoPoolSource {
  /** The pool new video tasks of the account go to right now. */
  videoPool(accountId: string): Promise<{ source: 'platform' | 'account'; connections: VideoPoolConnection[] }>
}

const keyOf = (connection: MediaReviewConnection): string => `${connection.type}:${connection.id}`

export class RealPersonAvailabilityService {
  constructor(
    private readonly repository: Pick<MediaReviewRepository, 'listBindingsFor'>,
    private readonly drivers: ReviewDriverRegistry,
    private readonly pools: VideoPoolSource,
  ) {}

  async forAccount(accountId: string): Promise<MediaReviewAvailability> {
    const pool = await this.pools.videoPool(accountId)
    const bindings = new Map((await this.repository.listBindingsFor(pool.connections.map(item => item.connection)))
      .map(binding => [keyOf(binding.connection), binding]))
    const models = new Map<string, { provider: string; model: string }>()
    let reviewable = false
    let configuredError: Pick<MediaReviewAvailability, 'errorCode' | 'errorUpstream'> | undefined
    let configured = false
    for (const item of pool.connections) {
      const driver = this.drivers.find(item.upstream)
      const supported = driver ? item.models.filter(model => driver.supports(model)) : []
      if (!supported.length) continue
      reviewable = true
      const binding = bindings.get(keyOf(item.connection))
      if (!binding) continue
      configured = true
      if (binding.status === 'ready') {
        for (const model of supported) models.set(`${item.provider}:${model}`, { provider: item.provider, model })
      } else {
        if (binding.errorCode) configuredError ??= { errorCode: binding.errorCode, errorUpstream: item.upstream }
      }
    }
    if (models.size) return { available: true, source: pool.source, models: [...models.values()] }
    return {
      available: false,
      source: pool.source,
      models: [],
      reason: !reviewable ? 'unsupported' : !configured ? 'not_configured' : 'unavailable',
      ...(configured && configuredError ? configuredError : {}),
    }
  }
}
