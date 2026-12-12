import type { PlatformPackKind } from '@mina/contracts/modules/admin'
import { and, eq, isNull, sql } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import { platformDefaultPacks } from '../../db/schema'
import type { PlatformDefaultPackRecord, PlatformPacksRepository } from './platform-packs.repository'

type Row = typeof platformDefaultPacks.$inferSelect

const fromRow = (row: Row): PlatformDefaultPackRecord => ({
  content: row.content,
  id: row.id,
  kind: row.kind,
  moduleCount: row.moduleCount,
  ...(row.promotedByUserId ? { promotedByUserId: row.promotedByUserId } : {}),
  ...(row.sourceName ? { sourceName: row.sourceName } : {}),
  ...(row.sourcePackageId ? { sourcePackageId: row.sourcePackageId } : {}),
  updatedAt: row.updatedAt.toISOString(),
})

const live = (kind?: PlatformPackKind) =>
  kind
    ? and(eq(platformDefaultPacks.kind, kind), isNull(platformDefaultPacks.deletedAt))
    : isNull(platformDefaultPacks.deletedAt)

export class DrizzlePlatformPacksRepository implements PlatformPacksRepository {
  constructor(private readonly db: MinaDbClient) {}

  async list(): Promise<PlatformDefaultPackRecord[]> {
    return (await this.db.select().from(platformDefaultPacks).where(live())).map(fromRow)
  }

  async find(kind: PlatformPackKind): Promise<PlatformDefaultPackRecord | undefined> {
    const [row] = await this.db.select().from(platformDefaultPacks).where(live(kind)).limit(1)
    return row ? fromRow(row) : undefined
  }

  async version(kind: PlatformPackKind): Promise<string | undefined> {
    const [row] = await this.db.select({ id: platformDefaultPacks.id }).from(platformDefaultPacks).where(live(kind)).limit(1)
    return row?.id
  }

  async upsert(input: {
    content: Record<string, unknown>
    id: string
    kind: PlatformPackKind
    moduleCount: number
    promotedByUserId?: string
    sourceName?: string
    sourcePackageId?: string
    timestamp: string
  }): Promise<PlatformDefaultPackRecord> {
    const timestamp = new Date(input.timestamp)
    return this.db.transaction(async tx => {
      // Serialize publications of one kind and expose only complete committed snapshots.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtext(${'platform-default:' + input.kind}))`)
      await tx.update(platformDefaultPacks).set({ deletedAt: timestamp, updatedAt: timestamp }).where(live(input.kind))
      const [row] = await tx.insert(platformDefaultPacks).values({
        content: input.content, createdAt: timestamp, deletedAt: null, id: input.id, kind: input.kind,
        moduleCount: input.moduleCount, promotedByUserId: input.promotedByUserId ?? null,
        sourceName: input.sourceName ?? null, sourcePackageId: input.sourcePackageId ?? null, updatedAt: timestamp,
      }).returning()
      if (!row) throw new Error('The platform default pack was not written.')
      return fromRow(row)
    })
  }

  async clear(kind: PlatformPackKind, timestamp: string): Promise<boolean> {
    const rows = await this.db.update(platformDefaultPacks)
      .set({ deletedAt: new Date(timestamp), updatedAt: new Date(timestamp) })
      .where(live(kind))
      .returning({ id: platformDefaultPacks.id })
    return rows.length > 0
  }
}
