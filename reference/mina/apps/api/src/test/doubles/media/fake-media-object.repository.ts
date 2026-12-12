
import type { MediaObject, MediaObjectRetention, MediaObjectStatus } from '../../../modules/media/media-object'
import type {
  CompleteUploadingMediaObjectInput,
  CreateUploadingMediaObjectInput,
  MediaObjectRepository,
} from '../../../modules/media/media-object.repository'
import { clone } from '../shared/clone'

export class FakeMediaObjectRepository implements MediaObjectRepository {
  readonly #mediaObjects = new Map<string, MediaObject>()

  async create(mediaObject: MediaObject): Promise<MediaObject> {
    this.#mediaObjects.set(mediaObject.id, clone(mediaObject))
    return clone(mediaObject)
  }

  async createUploading(input: CreateUploadingMediaObjectInput): Promise<MediaObject> {
    const timestamp = new Date().toISOString()
    const mediaObject: MediaObject = {
      accountId: input.accountId,
      bucket: input.bucket,
      byteSize: input.byteSize,
      createdAt: timestamp,
      expiresAt: input.expiresAt,
      id: input.id,
      kind: input.kind,
      ...(input.metadata ? { metadata: input.metadata } : {}),
      mimeType: input.mimeType,
      origin: input.origin,
      purpose: input.purpose,
      retention: input.retention,
      status: 'uploading',
      storageKey: input.storageKey,
      updatedAt: timestamp,
      url: input.url,
    }
    this.#mediaObjects.set(mediaObject.id, clone(mediaObject))
    return clone(mediaObject)
  }

  async findById(accountId: string, id: string): Promise<MediaObject | undefined> {
    const mediaObject = this.#mediaObjects.get(id)
    return mediaObject?.accountId === accountId ? clone(mediaObject) : undefined
  }

  async findByIdAnyAccount(id: string): Promise<MediaObject | undefined> {
    const mediaObject = this.#mediaObjects.get(id)
    return mediaObject ? clone(mediaObject) : undefined
  }

  async getAccountStorageUsage(accountId: string): Promise<number> {
    return [...this.#mediaObjects.values()]
      .filter((mediaObject) => mediaObject.accountId === accountId && mediaObject.status === 'ready' && !mediaObject.deletedAt)
      .reduce((total, mediaObject) => total + mediaObject.byteSize, 0)
  }

  /** Every account's objects, for the doubles that read across accounts. */
  listAllForTest(): MediaObject[] {
    return [...this.#mediaObjects.values()].map(clone)
  }

  /** Lets the storage double drive lifecycle columns this repository does not own. */
  writeForTest(mediaObject: MediaObject): void {
    this.#mediaObjects.set(mediaObject.id, clone(mediaObject))
  }

  async listExpiredUploading(cutoffIso: string): Promise<MediaObject[]> {
    return [...this.#mediaObjects.values()]
      .filter(
        (mediaObject) =>
          mediaObject.status === 'uploading' &&
          (mediaObject.expiresAt ? mediaObject.expiresAt <= cutoffIso : mediaObject.updatedAt <= cutoffIso),
      )
      .map(clone)
  }

  async markDiscarded(accountId: string, id: string, timestampIso: string): Promise<void> {
    const mediaObject = this.#mediaObjects.get(id)
    if (!mediaObject || mediaObject.accountId !== accountId) {
      return
    }
    this.#mediaObjects.set(id, {
      ...mediaObject,
      status: 'deleted',
      deleteOrigin: 'system',
      deletedAt: timestampIso,
      purgedAt: timestampIso,
      restorableUntil: timestampIso,
      updatedAt: timestampIso,
    })
  }

  async updateStatus(
    accountId: string,
    id: string,
    status: MediaObjectStatus,
    updatedAtIso: string,
  ): Promise<MediaObject> {
    const mediaObject = this.#mediaObjects.get(id)
    if (!mediaObject || mediaObject.accountId !== accountId) {
      throw new Error('Media object not found.')
    }
    const updated: MediaObject = {
      ...mediaObject,
      status,
      ...(status === 'deleted' ? { deletedAt: updatedAtIso } : {}),
      updatedAt: updatedAtIso,
    }
    this.#mediaObjects.set(id, clone(updated))
    return clone(updated)
  }

  async completeUploading(input: CompleteUploadingMediaObjectInput): Promise<MediaObject> {
    const mediaObject = this.#mediaObjects.get(input.id)
    if (!mediaObject || mediaObject.accountId !== input.accountId) {
      throw new Error('Media object not found.')
    }
    const updated: MediaObject = {
      ...mediaObject,
      byteSize: input.byteSize,
      ...(input.checksum ? { checksum: input.checksum } : {}),
      ...(input.mimeType ? { mimeType: input.mimeType } : {}),
      status: 'ready',
      updatedAt: input.updatedAtIso,
    }
    this.#mediaObjects.set(input.id, clone(updated))
    return clone(updated)
  }

  async updateRetention(
    accountId: string,
    id: string,
    retention: MediaObjectRetention,
    updatedAtIso: string,
  ): Promise<MediaObject> {
    const mediaObject = this.#mediaObjects.get(id)
    if (!mediaObject || mediaObject.accountId !== accountId) {
      throw new Error('Media object not found.')
    }
    const updated: MediaObject = {
      ...mediaObject,
      retention,
      updatedAt: updatedAtIso,
    }
    this.#mediaObjects.set(id, clone(updated))
    return clone(updated)
  }
}
