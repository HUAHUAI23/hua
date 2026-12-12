import { and, eq, isNull, lte, sum } from 'drizzle-orm'

import type { MinaDbClient } from '../../db/client'
import { mediaObjects } from '../../db/schema'
import { MediaObjectSchema, type MediaObject, type MediaObjectRetention, type MediaObjectStatus } from './media-object'
import type {
  CompleteUploadingMediaObjectInput,
  CreateUploadingMediaObjectInput,
  MediaObjectRepository,
} from './media-object.repository'

type MediaObjectRow = typeof mediaObjects.$inferSelect
type MediaObjectInsert = typeof mediaObjects.$inferInsert

const toIso = (value: Date): string => value.toISOString()
const toDate = (value: string | undefined): Date | null => (value ? new Date(value) : null)

const mediaObjectFromRow = (row: MediaObjectRow): MediaObject =>
  MediaObjectSchema.parse({
    id: row.id,
    accountId: row.accountId,
    ...(row.createdByUserId ? { createdByUserId: row.createdByUserId } : {}),
    kind: row.kind,
    status: row.status,
    bucket: row.bucket,
    storageKey: row.storageKey,
    url: row.url,
    ...(row.mimeType ? { mimeType: row.mimeType } : {}),
    byteSize: row.byteSize,
    ...(row.checksum ? { checksum: row.checksum } : {}),
    ...(row.width !== null ? { width: row.width } : {}),
    ...(row.height !== null ? { height: row.height } : {}),
    ...(row.durationSeconds !== null ? { durationSeconds: Number(row.durationSeconds) } : {}),
    origin: row.origin,
    purpose: row.purpose,
    retention: row.retention,
    ...(row.parentMediaObjectId ? { parentMediaObjectId: row.parentMediaObjectId } : {}),
    ...(row.workflowId ? { workflowId: row.workflowId } : {}),
    ...(row.sourceTaskId ? { sourceTaskId: row.sourceTaskId } : {}),
    ...(row.sourceTaskResourceId ? { sourceTaskResourceId: row.sourceTaskResourceId } : {}),
    ...(row.metadata ? { metadata: row.metadata } : {}),
    ...(row.expiresAt ? { expiresAt: toIso(row.expiresAt) } : {}),
    ...(row.deletedAt ? { deletedAt: toIso(row.deletedAt) } : {}),
    ...(row.restorableUntil ? { restorableUntil: toIso(row.restorableUntil) } : {}),
    ...(row.purgedAt ? { purgedAt: toIso(row.purgedAt) } : {}),
    ...(row.deletedByUserId ? { deletedByUserId: row.deletedByUserId } : {}),
    ...(row.deleteOrigin ? { deleteOrigin: row.deleteOrigin } : {}),
    createdAt: toIso(row.createdAt),
    updatedAt: toIso(row.updatedAt),
  })

const mediaObjectInsertFromMediaObject = (mediaObject: MediaObject): MediaObjectInsert => ({
  id: mediaObject.id,
  accountId: mediaObject.accountId,
  createdByUserId: mediaObject.createdByUserId ?? null,
  kind: mediaObject.kind,
  status: mediaObject.status,
  bucket: mediaObject.bucket,
  storageKey: mediaObject.storageKey,
  url: mediaObject.url,
  mimeType: mediaObject.mimeType ?? null,
  byteSize: mediaObject.byteSize,
  checksum: mediaObject.checksum ?? null,
  width: mediaObject.width ?? null,
  height: mediaObject.height ?? null,
  durationSeconds: mediaObject.durationSeconds === undefined ? null : String(mediaObject.durationSeconds),
  origin: mediaObject.origin,
  purpose: mediaObject.purpose,
  retention: mediaObject.retention,
  parentMediaObjectId: mediaObject.parentMediaObjectId ?? null,
  workflowId: mediaObject.workflowId ?? null,
  sourceTaskId: mediaObject.sourceTaskId ?? null,
  sourceTaskResourceId: mediaObject.sourceTaskResourceId ?? null,
  metadata: mediaObject.metadata ?? null,
  expiresAt: toDate(mediaObject.expiresAt),
  deletedAt: toDate(mediaObject.deletedAt),
  restorableUntil: toDate(mediaObject.restorableUntil),
  purgedAt: toDate(mediaObject.purgedAt),
  deletedByUserId: mediaObject.deletedByUserId ?? null,
  deleteOrigin: mediaObject.deleteOrigin ?? null,
  createdAt: new Date(mediaObject.createdAt),
  updatedAt: new Date(mediaObject.updatedAt),
})

export class DrizzleMediaObjectRepository implements MediaObjectRepository {
  constructor(private readonly db: MinaDbClient) {}

  async create(mediaObject: MediaObject): Promise<MediaObject> {
    await this.db.insert(mediaObjects).values(mediaObjectInsertFromMediaObject(mediaObject))
    return mediaObject
  }

  async createUploading(input: CreateUploadingMediaObjectInput): Promise<MediaObject> {
    const timestamp = new Date().toISOString()
    const mediaObject: MediaObject = MediaObjectSchema.parse({
      id: input.id,
      accountId: input.accountId,
      kind: input.kind,
      status: 'uploading',
      bucket: input.bucket,
      storageKey: input.storageKey,
      url: input.url,
      mimeType: input.mimeType,
      byteSize: input.byteSize,
      ...(input.metadata ? { metadata: input.metadata } : {}),
      origin: input.origin,
      purpose: input.purpose,
      retention: input.retention,
      expiresAt: input.expiresAt,
      createdAt: timestamp,
      updatedAt: timestamp,
    })
    await this.db.insert(mediaObjects).values(mediaObjectInsertFromMediaObject(mediaObject))
    return mediaObject
  }

  async findById(accountId: string, id: string): Promise<MediaObject | undefined> {
    const [row] = await this.db
      .select()
      .from(mediaObjects)
      .where(and(eq(mediaObjects.accountId, accountId), eq(mediaObjects.id, id)))
      .limit(1)
    return row ? mediaObjectFromRow(row) : undefined
  }

  async findByIdAnyAccount(id: string): Promise<MediaObject | undefined> {
    const [row] = await this.db.select().from(mediaObjects).where(eq(mediaObjects.id, id)).limit(1)
    return row ? mediaObjectFromRow(row) : undefined
  }

  async getAccountStorageUsage(accountId: string): Promise<number> {
    const [row] = await this.db
      .select({ total: sum(mediaObjects.byteSize) })
      .from(mediaObjects)
      .where(
        and(eq(mediaObjects.accountId, accountId), eq(mediaObjects.status, 'ready'), isNull(mediaObjects.deletedAt)),
      )
    return Number(row?.total ?? 0)
  }

  async listExpiredUploading(cutoffIso: string): Promise<MediaObject[]> {
    const cutoff = new Date(cutoffIso)
    const rows = await this.db
      .select()
      .from(mediaObjects)
      .where(
        and(
          eq(mediaObjects.status, 'uploading'),
          lte(mediaObjects.expiresAt, cutoff),
        ),
      )
    return rows.map(mediaObjectFromRow)
  }

  async markDiscarded(accountId: string, id: string, timestampIso: string): Promise<void> {
    const timestamp = new Date(timestampIso)
    await this.db
      .update(mediaObjects)
      .set({
        deleteOrigin: 'system',
        deletedAt: timestamp,
        purgedAt: timestamp,
        restorableUntil: timestamp,
        status: 'deleted',
        updatedAt: timestamp,
      })
      .where(and(eq(mediaObjects.accountId, accountId), eq(mediaObjects.id, id)))
  }

  async updateStatus(
    accountId: string,
    id: string,
    status: MediaObjectStatus,
    updatedAtIso: string,
  ): Promise<MediaObject> {
    const [row] = await this.db
      .update(mediaObjects)
      .set({
        status,
        ...(status === 'deleted' ? { deletedAt: new Date(updatedAtIso) } : {}),
        updatedAt: new Date(updatedAtIso),
      })
      .where(and(eq(mediaObjects.accountId, accountId), eq(mediaObjects.id, id)))
      .returning()
    if (!row) {
      throw new Error('Media object not found.')
    }
    return mediaObjectFromRow(row)
  }

  async completeUploading(input: CompleteUploadingMediaObjectInput): Promise<MediaObject> {
    const [row] = await this.db
      .update(mediaObjects)
      .set({
        byteSize: input.byteSize,
        checksum: input.checksum ?? null,
        mimeType: input.mimeType ?? null,
        status: 'ready',
        updatedAt: new Date(input.updatedAtIso),
      })
      .where(and(eq(mediaObjects.accountId, input.accountId), eq(mediaObjects.id, input.id)))
      .returning()
    if (!row) {
      throw new Error('Media object not found.')
    }
    return mediaObjectFromRow(row)
  }

  async updateRetention(
    accountId: string,
    id: string,
    retention: MediaObjectRetention,
    updatedAtIso: string,
  ): Promise<MediaObject> {
    const [row] = await this.db
      .update(mediaObjects)
      .set({ retention, updatedAt: new Date(updatedAtIso) })
      .where(and(eq(mediaObjects.accountId, accountId), eq(mediaObjects.id, id)))
      .returning()
    if (!row) {
      throw new Error('Media object not found.')
    }
    return mediaObjectFromRow(row)
  }
}
