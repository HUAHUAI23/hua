import { and, asc, eq } from 'drizzle-orm'
import { LanguageModelSchema, type LanguageModelEntry } from '@mina/contracts/modules/language-models'

import type { MinaDbClient } from '../../db/client'
import { authEvents, languageModels } from '../../db/schema'
import type { LanguageModelsRepository, StoredLanguageModel } from './language-models.repository'

type Row = typeof languageModels.$inferSelect

const toModel = (row: Row): LanguageModelEntry => LanguageModelSchema.parse({
  id: row.id,
  ...(row.displayName ? { displayName: row.displayName } : {}),
  ...(row.vendor ? { vendor: row.vendor } : {}),
  ...(row.pick ? { pick: row.pick } : {}),
  ...(row.vision !== null ? { vision: row.vision } : {}),
  ...(row.video !== null ? { video: row.video } : {}),
  ...(row.audio !== null ? { audio: row.audio } : {}),
  ...(row.price ? { price: row.price } : {}),
  ...(row.note ? { note: row.note } : {}),
  relayNames: row.relayNames,
  defaultFor: row.defaultFor,
  platform: row.platform,
  enabled: row.enabled,
  origin: row.origin,
  position: row.position,
  updatedAt: row.updatedAt.toISOString(),
})

const values = (row: StoredLanguageModel) => ({
  displayName: row.displayName ?? null,
  vendor: row.vendor ?? null,
  pick: row.pick ?? null,
  vision: row.vision ?? null,
  video: row.video ?? null,
  audio: row.audio ?? null,
  price: row.price ?? null,
  note: row.note ?? null,
  relayNames: row.relayNames,
  defaultFor: row.defaultFor,
  platform: row.platform,
  enabled: row.enabled,
  position: row.position,
})

export class DrizzleLanguageModelsRepository implements LanguageModelsRepository {
  constructor(private readonly db: MinaDbClient) {}

  async list(): Promise<LanguageModelEntry[]> {
    const rows = await this.db.select().from(languageModels).orderBy(asc(languageModels.position), asc(languageModels.id))
    return rows.map(toModel)
  }

  async insertMissing(rows: readonly StoredLanguageModel[]): Promise<void> {
    if (!rows.length) return
    await this.db.insert(languageModels).values(rows.map(row => ({ id: row.id, origin: row.origin, ...values(row) }))).onConflictDoNothing()
  }

  async create(row: StoredLanguageModel, actorId: string): Promise<boolean> {
    return this.db.transaction(async tx => {
      const inserted = await tx.insert(languageModels).values({ id: row.id, origin: row.origin, ...values(row), updatedByUserId: actorId })
        .onConflictDoNothing().returning({ id: languageModels.id })
      if (inserted.length) await this.audit(tx, actorId, 'language_models.create', [row.id])
      return inserted.length > 0
    })
  }

  async save(rows: readonly StoredLanguageModel[], actorId: string, action: string): Promise<void> {
    await this.db.transaction(async tx => {
      const now = new Date()
      for (const row of rows) {
        await tx.update(languageModels).set({ ...values(row), updatedByUserId: actorId, updatedAt: now }).where(eq(languageModels.id, row.id))
      }
      await this.audit(tx, actorId, action, rows.map(row => row.id))
    })
  }

  async delete(id: string, actorId: string): Promise<boolean> {
    return this.db.transaction(async tx => {
      const deleted = await tx.delete(languageModels).where(and(eq(languageModels.id, id), eq(languageModels.origin, 'custom'))).returning({ id: languageModels.id })
      if (deleted.length) await this.audit(tx, actorId, 'language_models.delete', [id])
      return deleted.length > 0
    })
  }

  private async audit(tx: Pick<MinaDbClient, 'insert'>, actorId: string, action: string, ids: string[]): Promise<void> {
    await tx.insert(authEvents).values({ id: `auth_event_${crypto.randomUUID()}`, kind: 'admin_moderation', userId: actorId, metadata: { action, models: ids.slice(0, 50) } })
  }
}
