import type { SystemProvider } from '@mina/contracts/modules/admin'

import type {
  PlatformChannelPatch,
  PlatformChannelsRepository,
  StoredModelRoute,
  StoredPlatformChannel,
} from '../../../modules/ai-routing/platform-channels.repository'

const clone = <T>(value: T): T => structuredClone(value)

export class FakePlatformChannelsRepository implements PlatformChannelsRepository {
  readonly channels = new Map<string, StoredPlatformChannel>()
  routes: StoredModelRoute[] = []
  loads = 0

  async load(): Promise<{ channels: StoredPlatformChannel[]; routes: StoredModelRoute[] }> {
    this.loads += 1
    return {
      channels: [...this.channels.values()].filter(channel => !channel.deletedAt)
        .sort((a, b) => a.provider.localeCompare(b.provider) || a.position - b.position || a.createdAt.localeCompare(b.createdAt))
        .map(clone),
      routes: clone(this.routes),
    }
  }

  async find(id: string): Promise<StoredPlatformChannel | undefined> {
    const channel = this.channels.get(id)
    return channel ? clone(channel) : undefined
  }

  async create(channel: StoredPlatformChannel): Promise<void> {
    this.channels.set(channel.id, clone(channel))
  }

  async createMany(channels: readonly StoredPlatformChannel[]): Promise<void> {
    for (const channel of channels) this.channels.set(channel.id, clone(channel))
  }

  async update(id: string, expectedRevision: number, patch: PlatformChannelPatch): Promise<StoredPlatformChannel | undefined> {
    const channel = this.channels.get(id)
    if (!channel || channel.deletedAt || channel.revision !== expectedRevision) return undefined
    const updated = { ...channel, ...clone(patch), revision: channel.revision + 1, updatedAt: new Date().toISOString() }
    this.channels.set(id, updated)
    return clone(updated)
  }

  async softDelete(id: string, expectedRevision: number): Promise<boolean> {
    const channel = this.channels.get(id)
    if (!channel || channel.deletedAt || channel.revision !== expectedRevision) return false
    this.channels.set(id, { ...channel, deletedAt: new Date().toISOString(), enabled: false, revision: channel.revision + 1 })
    this.routes = this.routes.filter(route => route.channelId !== id)
    const live = new Set(this.routes.filter(route => route.weight > 0).map(route => `${route.provider}\n${route.model}`))
    this.routes = this.routes.filter(route => live.has(`${route.provider}\n${route.model}`))
    return true
  }

  async saveModelRoute(provider: SystemProvider, model: string, weights: Record<string, number> | null): Promise<void> {
    this.routes = this.routes.filter(route => route.provider !== provider || route.model !== model)
    for (const [channelId, weight] of Object.entries(weights ?? {})) this.routes.push({ provider, model, channelId, weight })
  }

  async recordStatus(id: string, status: { kind: 'success'; at: string } | { kind: 'failure'; at: string; errorCode: string }): Promise<void> {
    const channel = this.channels.get(id)
    if (!channel) return
    this.channels.set(id, status.kind === 'success'
      ? { ...channel, lastSuccessAt: status.at }
      : { ...channel, lastErrorAt: status.at, lastErrorCode: status.errorCode })
  }
}
