/** Stores platform channels and per-model splits in PostgreSQL; every change is an audited admin action. */
import type { SystemProvider } from '@mina/contracts/modules/admin'
import { and, asc, eq, isNull, sql } from 'drizzle-orm'

import type { MinaDbClient, MinaDbTransaction } from '../../db/client'
import { authEvents, platformAiChannels, platformAiModelRoutes } from '../../db/schema'
import type {
  PlatformChannelPatch,
  PlatformChannelsRepository,
  StoredModelRoute,
  StoredPlatformChannel,
} from './platform-channels.repository'

type ChannelRow = typeof platformAiChannels.$inferSelect

const channelFromRow = (row: ChannelRow): StoredPlatformChannel => ({
  id: row.id,
  provider: row.provider,
  ...(row.upstream ? { upstream: row.upstream } : {}),
  ...(row.bundleId ? { bundleId: row.bundleId } : {}),
  name: row.name,
  baseUrl: row.baseUrl,
  siteUrls: row.siteUrls ?? {},
  secret: row.secret,
  keyPreview: row.keyPreview,
  models: row.models,
  modelAliases: row.modelAliases,
  endpoints: row.endpoints,
  weight: row.weight,
  limits: row.limits ?? {},
  enabled: row.enabled,
  position: row.position,
  revision: row.revision,
  ...(row.lastErrorCode ? { lastErrorCode: row.lastErrorCode } : {}),
  ...(row.lastErrorAt ? { lastErrorAt: row.lastErrorAt.toISOString() } : {}),
  ...(row.lastSuccessAt ? { lastSuccessAt: row.lastSuccessAt.toISOString() } : {}),
  ...(row.deletedAt ? { deletedAt: row.deletedAt.toISOString() } : {}),
  createdAt: row.createdAt.toISOString(),
  updatedAt: row.updatedAt.toISOString(),
})

const audit = (actorId: string, metadata: Record<string, unknown>) => ({
  id: `auth_event_${crypto.randomUUID()}`, kind: 'admin_moderation' as const, userId: actorId, metadata,
})

export class DrizzlePlatformChannelsRepository implements PlatformChannelsRepository {
  constructor(private readonly db: MinaDbClient) {}

  async load(): Promise<{ channels: StoredPlatformChannel[]; routes: StoredModelRoute[] }> {
    const [channels, routes] = await Promise.all([
      this.db.select().from(platformAiChannels).where(isNull(platformAiChannels.deletedAt))
        .orderBy(asc(platformAiChannels.provider), asc(platformAiChannels.position), asc(platformAiChannels.createdAt)),
      this.db.select().from(platformAiModelRoutes),
    ])
    return { channels: channels.map(channelFromRow), routes }
  }

  async find(id: string): Promise<StoredPlatformChannel | undefined> {
    const [row] = await this.db.select().from(platformAiChannels).where(eq(platformAiChannels.id, id)).limit(1)
    return row ? channelFromRow(row) : undefined
  }

  async create(channel: StoredPlatformChannel, actorId: string): Promise<void> {
    await this.createMany([channel], actorId)
  }

  async createMany(channels: readonly StoredPlatformChannel[], actorId: string): Promise<void> {
    await this.db.transaction(async tx => {
      for (const channel of channels) await this.#insert(tx, channel, actorId)
    })
  }

  async #insert(tx: MinaDbTransaction, channel: StoredPlatformChannel, actorId: string): Promise<void> {
    {
      await tx.insert(platformAiChannels).values({
        id: channel.id, provider: channel.provider, upstream: channel.upstream ?? null, bundleId: channel.bundleId ?? null, name: channel.name, baseUrl: channel.baseUrl, siteUrls: channel.siteUrls,
        secret: channel.secret, keyPreview: channel.keyPreview, models: channel.models, modelAliases: channel.modelAliases,
        endpoints: channel.endpoints, weight: channel.weight, limits: channel.limits, enabled: channel.enabled, position: channel.position, revision: channel.revision,
        updatedByUserId: actorId, createdAt: new Date(channel.createdAt), updatedAt: new Date(channel.updatedAt),
      })
      await tx.insert(authEvents).values(audit(actorId, { action: 'ai_channel.create', provider: channel.provider, upstream: channel.upstream, bundleId: channel.bundleId, channelId: channel.id }))
    }
  }

  async update(id: string, expectedRevision: number, patch: PlatformChannelPatch, actorId: string): Promise<StoredPlatformChannel | undefined> {
    return this.db.transaction(async tx => {
      const [row] = await tx.update(platformAiChannels).set({
        ...patch,
        revision: sql`${platformAiChannels.revision} + 1`,
        updatedByUserId: actorId,
        updatedAt: new Date(),
      }).where(and(eq(platformAiChannels.id, id), eq(platformAiChannels.revision, expectedRevision), isNull(platformAiChannels.deletedAt)))
        .returning()
      if (!row) return undefined
      await tx.insert(authEvents).values(audit(actorId, {
        action: 'ai_channel.update', provider: row.provider, channelId: id,
        fields: Object.keys(patch).filter(key => key !== 'secret' && key !== 'keyPreview'), keyRotated: patch.secret !== undefined,
      }))
      return channelFromRow(row)
    })
  }

  async softDelete(id: string, expectedRevision: number, actorId: string): Promise<boolean> {
    return this.db.transaction(async tx => {
      const [row] = await tx.update(platformAiChannels).set({
        deletedAt: new Date(), enabled: false, revision: sql`${platformAiChannels.revision} + 1`, updatedByUserId: actorId, updatedAt: new Date(),
      }).where(and(eq(platformAiChannels.id, id), eq(platformAiChannels.revision, expectedRevision), isNull(platformAiChannels.deletedAt)))
        .returning({ provider: platformAiChannels.provider })
      if (!row) return false
      // The channel's place in every model split goes with it; the row itself stays for polling.
      await tx.delete(platformAiModelRoutes).where(eq(platformAiModelRoutes.channelId, id))
      // A split with nothing weighted left would only keep the model on standby: let it follow the channels again.
      await tx.execute(sql`delete from ${platformAiModelRoutes} r using (
        select provider, model from ${platformAiModelRoutes} group by provider, model having sum(weight) = 0
      ) dead where r.provider = dead.provider and r.model = dead.model`)
      await tx.insert(authEvents).values(audit(actorId, { action: 'ai_channel.delete', provider: row.provider, channelId: id }))
      return true
    })
  }

  async saveModelRoute(provider: SystemProvider, model: string, weights: Record<string, number> | null, actorId: string): Promise<void> {
    await this.db.transaction(async tx => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`ai-route:${provider}:${model}`}, 0))`)
      await tx.delete(platformAiModelRoutes).where(and(eq(platformAiModelRoutes.provider, provider), eq(platformAiModelRoutes.model, model)))
      const rows = Object.entries(weights ?? {}).map(([channelId, weight]) => ({ provider, model, channelId, weight }))
      if (rows.length) await tx.insert(platformAiModelRoutes).values(rows)
      await tx.insert(authEvents).values(audit(actorId, { action: weights ? 'ai_route.update' : 'ai_route.reset', provider, model, weights }))
    })
  }

  async recordStatus(id: string, status: { kind: 'success'; at: string } | { kind: 'failure'; at: string; errorCode: string }): Promise<void> {
    await this.db.update(platformAiChannels).set(status.kind === 'success'
      ? { lastSuccessAt: new Date(status.at) }
      : { lastErrorAt: new Date(status.at), lastErrorCode: status.errorCode })
      .where(eq(platformAiChannels.id, id))
  }
}
