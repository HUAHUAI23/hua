import type { MediaObject, MediaObjectRetention, MediaObjectStatus } from './media-object'

export interface CreateUploadingMediaObjectInput {
  accountId: string
  bucket: string
  byteSize: number
  expiresAt: string
  id: string
  kind: MediaObject['kind']
  metadata?: Record<string, unknown>
  mimeType: string
  origin: MediaObject['origin']
  purpose: MediaObject['purpose']
  retention: MediaObject['retention']
  storageKey: string
  url: string
}

export interface CompleteUploadingMediaObjectInput {
  accountId: string
  byteSize: number
  checksum?: string
  id: string
  mimeType?: string
  updatedAtIso: string
}

export interface MediaObjectRepository {
  create(mediaObject: MediaObject): Promise<MediaObject>
  createUploading(input: CreateUploadingMediaObjectInput): Promise<MediaObject>
  findById(accountId: string, id: string): Promise<MediaObject | undefined>
  /** Account-agnostic lookup used to authorize collaborator media reads. */
  findByIdAnyAccount(id: string): Promise<MediaObject | undefined>
  getAccountStorageUsage(accountId: string): Promise<number>
  listExpiredUploading(cutoffIso: string): Promise<MediaObject[]>
  /**
   * Tombstones an object whose bytes are already gone: an upload that was
   * abandoned, or one whose owning record failed to commit. It never enters the
   * recycle bin, because there is nothing to restore it to.
   */
  markDiscarded(accountId: string, id: string, timestampIso: string): Promise<void>
  completeUploading(input: CompleteUploadingMediaObjectInput): Promise<MediaObject>
  updateRetention(accountId: string, id: string, retention: MediaObjectRetention, updatedAtIso: string): Promise<MediaObject>
  updateStatus(accountId: string, id: string, status: MediaObjectStatus, updatedAtIso: string): Promise<MediaObject>
}
