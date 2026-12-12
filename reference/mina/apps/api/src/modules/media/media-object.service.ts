import { createHash } from 'node:crypto'
import { createReadStream } from 'node:fs'

import type { MediaObjectKind } from '@mina/contracts/modules/media/media-object'

import type { ObjectStorage, PresignedPutObjectUrl } from '../../lib/storage/object-storage'
import { HttpError } from '../../lib/http/http-error'
import type { OperationGuard } from '../security/operation-guard'
import type {
  MediaObject,
  MediaObjectOrigin,
  MediaObjectPurpose,
  MediaObjectRetention,
} from './media-object'
import type { MediaObjectRepository } from './media-object.repository'
import {
  extensionFromMimeType,
  mediaDerivedObjectName,
  type MediaDerivedObjectNameKind,
  mediaOriginalObjectName,
} from './media-storage-key'
import { mediaObjectKindFromMimeType } from './media-type'
import type { RemoteMediaFetcher } from './remote-media-fetcher'

export interface CreateMediaObjectFromBufferInput {
  signal?: AbortSignal
  accountId: string
  createdByUserId?: string
  body: Uint8Array
  kind: MediaObjectKind
  mimeType?: string
  origin: MediaObjectOrigin
  parentMediaObjectId?: string
  purpose: MediaObjectPurpose
  retention: MediaObjectRetention
  workflowId?: string
  sourceTaskId?: string
  sourceTaskResourceId?: string
  metadata?: Record<string, unknown>
  objectNameKind?: MediaDerivedObjectNameKind | 'original'
}

/**
 * A file the server produced on local disk (a composed video). It is uploaded from disk and never held in
 * memory whole; the producer already knows its dimensions, so no header parsing either.
 */
export interface CreateMediaObjectFromFileInput {
  parentMediaObjectId?: string
  signal?: AbortSignal
  accountId: string
  createdByUserId?: string
  path: string
  byteSize: number
  kind: MediaObjectKind
  mimeType: string
  origin: MediaObjectOrigin
  purpose: MediaObjectPurpose
  retention: MediaObjectRetention
  workflowId?: string
  metadata?: Record<string, unknown>
  width?: number
  height?: number
  durationSeconds?: number
  /** Longest one upload request (the whole file, or one part of it) may take. */
  requestTimeoutMs?: number
}

export interface CreateMediaObjectFromRemoteUrlInput {
  signal?: AbortSignal
  accountId: string
  kind?: MediaObjectKind
  maxBytes?: number
  metadata?: Record<string, unknown>
  origin: MediaObjectOrigin
  parentMediaObjectId?: string
  purpose: MediaObjectPurpose
  retention: MediaObjectRetention
  workflowId?: string
  sourceTaskId?: string
  sourceTaskResourceId?: string
  timeoutMs?: number
  url: string
}

export interface CreatePresignedUploadInput {
  accountId: string
  byteSize: number
  checksumSha256?: string
  kind: MediaObjectKind
  mimeType: string
  purpose: MediaObjectPurpose
  retention: MediaObjectRetention
}

export interface CompletePresignedUploadInput {
  accountId: string
  mediaObjectId: string
  storageKey: string
}

export interface PresignedMediaUpload {
  mediaObject: MediaObject
  upload: PresignedPutObjectUrl
}

export interface CreateMediaReadUrlOptions {
  expiresInSeconds?: number
  responseCacheControl?: string
}

export interface MediaObjectServiceConfig {
  remoteFetchMaxBytes: number
  remoteFetchTimeoutMs: number
  uploadMaxBytes: number
}

const DEFAULT_CONFIG: MediaObjectServiceConfig = {
  remoteFetchMaxBytes: 100 * 1024 * 1024,
  remoteFetchTimeoutMs: 30_000,
  uploadMaxBytes: 100 * 1024 * 1024,
}

const nowIso = (): string => new Date().toISOString()
const createId = (prefix: string): string => `${prefix}_${crypto.randomUUID()}`
const checksum = (body: Uint8Array): string => createHash('sha256').update(body).digest('hex')
const fileChecksum = async (path: string, signal?: AbortSignal): Promise<string> => {
  const hash = createHash('sha256')
  for await (const chunk of createReadStream(path, signal ? { signal } : {})) hash.update(chunk as Buffer)
  return hash.digest('hex')
}

export class MediaObjectService {
  constructor(
    private readonly repository: MediaObjectRepository,
    private readonly storage: ObjectStorage,
    private readonly remoteMediaFetcher: RemoteMediaFetcher,
    private readonly config: MediaObjectServiceConfig = DEFAULT_CONFIG,
    private operationGuard?: OperationGuard,
  ) {}

  setOperationGuard(operationGuard: OperationGuard): void {
    this.operationGuard = operationGuard
  }

  async createFromBuffer(input: CreateMediaObjectFromBufferInput): Promise<MediaObject> {
    input.signal?.throwIfAborted()
    const id = createId('media')
    const extension = extensionFromMimeType(input.mimeType, input.kind)
    const objectName =
      input.objectNameKind && input.objectNameKind !== 'original'
        ? mediaDerivedObjectName(id, input.objectNameKind)
        : mediaOriginalObjectName(id, extension)
    const stored = await this.storage.putObject({
      accountId: input.accountId,
      body: input.body,
      ...(input.mimeType ? { contentType: input.mimeType } : {}),
      objectName,
      scope: 'media',
    })
    const { readMediaMetadata } = await import('./media-metadata')
    const mediaMetadata = await readMediaMetadata(input.body, input.kind)
    const timestamp = nowIso()
    return this.repository.create({
      id,
      accountId: input.accountId,
      ...(input.createdByUserId ? { createdByUserId: input.createdByUserId } : {}),
      kind: input.kind,
      status: 'ready',
      bucket: stored.bucket,
      storageKey: stored.key,
      url: stored.url,
      ...(input.mimeType ? { mimeType: input.mimeType } : {}),
      byteSize: input.body.byteLength,
      ...mediaMetadata,
      checksum: checksum(input.body),
      origin: input.origin,
      purpose: input.purpose,
      retention: input.retention,
      ...(input.parentMediaObjectId ? { parentMediaObjectId: input.parentMediaObjectId } : {}),
      ...(input.workflowId ? { workflowId: input.workflowId } : {}),
      ...(input.sourceTaskId ? { sourceTaskId: input.sourceTaskId } : {}),
      ...(input.sourceTaskResourceId ? { sourceTaskResourceId: input.sourceTaskResourceId } : {}),
      ...(input.metadata ? { metadata: input.metadata } : {}),
      createdAt: timestamp,
      updatedAt: timestamp,
    })
  }

  async createFromFile(input: CreateMediaObjectFromFileInput): Promise<MediaObject> {
    input.signal?.throwIfAborted()
    const id = createId('media')
    const stored = await this.storage.putFile({
      accountId: input.accountId, path: input.path, byteSize: input.byteSize, contentType: input.mimeType,
      objectName: mediaOriginalObjectName(id, extensionFromMimeType(input.mimeType, input.kind)), scope: 'media',
      ...(input.signal ? { signal: input.signal } : {}), ...(input.requestTimeoutMs ? { requestTimeoutMs: input.requestTimeoutMs } : {}),
    })
    const timestamp = nowIso()
    return this.repository.create({
      id, accountId: input.accountId, ...(input.createdByUserId ? { createdByUserId: input.createdByUserId } : {}),
      kind: input.kind, status: 'ready', bucket: stored.bucket, storageKey: stored.key, url: stored.url, mimeType: input.mimeType,
      byteSize: input.byteSize, checksum: await fileChecksum(input.path, input.signal),
      ...(input.width ? { width: input.width } : {}), ...(input.height ? { height: input.height } : {}),
      ...(input.durationSeconds !== undefined ? { durationSeconds: input.durationSeconds } : {}),
      origin: input.origin, purpose: input.purpose, retention: input.retention,
      ...(input.parentMediaObjectId ? { parentMediaObjectId: input.parentMediaObjectId } : {}),
      ...(input.workflowId ? { workflowId: input.workflowId } : {}), ...(input.metadata ? { metadata: input.metadata } : {}),
      createdAt: timestamp, updatedAt: timestamp,
    })
  }

  async createPresignedUpload(input: CreatePresignedUploadInput): Promise<PresignedMediaUpload> {
    await this.operationGuard?.assertAllowed({
      accountId: input.accountId,
      action: 'presigned_media_upload',
      billingModes: [],
      byteSize: input.byteSize,
    })
    const id = createId('media')
    const objectName = mediaOriginalObjectName(id, extensionFromMimeType(input.mimeType, input.kind))
    const upload = await this.storage.createPresignedPutUrl({
      accountId: input.accountId,
      contentType: input.mimeType,
      expiresInSeconds: 900,
      objectName,
      scope: 'media',
    })
    const mediaObject = await this.repository.createUploading({
      accountId: input.accountId,
      bucket: upload.key.split('/')[0] ?? 'media',
      byteSize: input.byteSize,
      expiresAt: upload.expiresAt,
      id,
      kind: input.kind,
      mimeType: input.mimeType,
      ...(input.checksumSha256 ? { metadata: { checksumSha256: input.checksumSha256 } } : {}),
      origin: 'user_upload',
      purpose: input.purpose,
      retention: input.retention,
      storageKey: upload.key,
      url: upload.url,
    })
    return { mediaObject, upload }
  }

  async createFromRemoteUrl(input: CreateMediaObjectFromRemoteUrlInput): Promise<MediaObject> {
    const fetched = await this.remoteMediaFetcher.fetch({
      maxBytes: input.maxBytes ?? this.config.remoteFetchMaxBytes,
      timeoutMs: input.timeoutMs ?? this.config.remoteFetchTimeoutMs,
      url: input.url,
      ...(input.signal ? { signal: input.signal } : {}),
    })
    const inferredKind = input.kind ?? mediaObjectKindFromMimeType(fetched.contentType)
    if (!inferredKind) {
      throw new Error('Remote media content type is not supported.')
    }
    return this.createFromBuffer({
      ...(input.signal ? { signal: input.signal } : {}),
      accountId: input.accountId,
      body: fetched.body,
      kind: inferredKind,
      ...(fetched.contentType ? { mimeType: fetched.contentType } : {}),
      origin: input.origin,
      purpose: input.purpose,
      retention: input.retention,
      ...(input.metadata ? { metadata: input.metadata } : {}),
      ...(input.parentMediaObjectId ? { parentMediaObjectId: input.parentMediaObjectId } : {}),
      ...(input.workflowId ? { workflowId: input.workflowId } : {}),
      ...(input.sourceTaskId ? { sourceTaskId: input.sourceTaskId } : {}),
      ...(input.sourceTaskResourceId ? { sourceTaskResourceId: input.sourceTaskResourceId } : {}),
    })
  }

  async getAccountStorageUsage(accountId: string): Promise<{ accountId: string; totalBytes: number }> {
    return {
      accountId,
      totalBytes: await this.repository.getAccountStorageUsage(accountId),
    }
  }

  async getReadyMediaObject(accountId: string, mediaObjectId: string): Promise<MediaObject> {
    const mediaObject = await this.repository.findById(accountId, mediaObjectId)
    if (!mediaObject || mediaObject.deletedAt) {
      throw new HttpError(404, 'MEDIA_OBJECT_NOT_FOUND', {
        fallbackMessage: 'Media object not found.',
        messageKey: 'api_error_media_object_not_found',
      })
    }
    if (mediaObject.status !== 'ready') {
      throw new HttpError(409, 'MEDIA_OBJECT_NOT_READY', {
        fallbackMessage: 'Media object is not ready.',
        messageKey: 'api_error_media_object_not_ready',
      })
    }
    return mediaObject
  }

  /**
   * Metadata read that may cross into a collaborator's owner account. Own media
   * is the fast path; cross-account reads are allowed only when this specific
   * media object is attached to a workflow the actor may read.
   */
  async getMediaObjectForViewer(
    input: { actorAccountId: string; mediaObjectId: string },
    resolveCrossAccountReadAccount: (mediaObject: MediaObject) => Promise<string | undefined>,
  ): Promise<MediaObject> {
    const mediaObject = await this.repository.findByIdAnyAccount(input.mediaObjectId)
    if (!mediaObject || mediaObject.deletedAt) {
      throw new HttpError(404, 'MEDIA_OBJECT_NOT_FOUND', {
        fallbackMessage: 'Media object not found.',
        messageKey: 'api_error_media_object_not_found',
      })
    }
    if (
      mediaObject.accountId !== input.actorAccountId &&
      (await resolveCrossAccountReadAccount(mediaObject)) !== mediaObject.accountId
    ) {
      throw new HttpError(404, 'MEDIA_OBJECT_NOT_FOUND', {
        fallbackMessage: 'Media object not found.',
        messageKey: 'api_error_media_object_not_found',
      })
    }
    return mediaObject
  }

  async getMediaObject(accountId: string, mediaObjectId: string): Promise<MediaObject> {
    const mediaObject = await this.repository.findById(accountId, mediaObjectId)
    if (!mediaObject || mediaObject.deletedAt) {
      throw new HttpError(404, 'MEDIA_OBJECT_NOT_FOUND', {
        fallbackMessage: 'Media object not found.',
        messageKey: 'api_error_media_object_not_found',
      })
    }
    return mediaObject
  }

  async readObject(accountId: string, mediaObjectId: string): Promise<Uint8Array> {
    const media = await this.getReadyMediaObject(accountId, mediaObjectId)
    return (await this.storage.getObject({ accountId, key: media.storageKey, maxBytes: 2 * 1024 * 1024 * 1024 })).body
  }

  async readObjectStream(
    accountId: string,
    mediaObjectId: string,
    maxBytes: number,
    signal?: AbortSignal,
  ): Promise<ReadableStream<Uint8Array>> {
    const media = await this.getReadyMediaObject(accountId, mediaObjectId)
    return (await this.storage.getObjectStream({ accountId, key: media.storageKey, maxBytes, ...(signal ? { signal } : {}) })).body
  }

  async createReadUrl(
    accountId: string,
    mediaObjectId: string,
    options: CreateMediaReadUrlOptions = {},
  ): Promise<string> {
    const mediaObject = await this.getReadyMediaObject(accountId, mediaObjectId)
    return this.storage.createPresignedGetUrl({
      accountId,
      expiresInSeconds: options.expiresInSeconds ?? 300,
      key: mediaObject.storageKey,
      ...(options.responseCacheControl ? { responseCacheControl: options.responseCacheControl } : {}),
    })
  }

  /**
   * Read URL for a media object that may belong to a collaborator's owner
   * account. The fast path is the actor's own media; otherwise the object is
   * read under its owner account only when this specific object is attached to a
   * workflow the actor may read. The presigned URL is always built under the
   * object's real owning account, where its storage key lives.
   */
  async createReadUrlForViewer(
    input: { actorAccountId: string; mediaObjectId: string; options?: CreateMediaReadUrlOptions },
    resolveCrossAccountReadAccount: (mediaObject: MediaObject) => Promise<string | undefined>,
  ): Promise<string> {
    const mediaObject = await this.repository.findByIdAnyAccount(input.mediaObjectId)
    if (!mediaObject || mediaObject.deletedAt) {
      throw new HttpError(404, 'MEDIA_OBJECT_NOT_FOUND', {
        fallbackMessage: 'Media object not found.',
        messageKey: 'api_error_media_object_not_found',
      })
    }
    if (
      mediaObject.accountId !== input.actorAccountId &&
      (await resolveCrossAccountReadAccount(mediaObject)) !== mediaObject.accountId
    ) {
      // Report as not found so private media is not enumerable across accounts.
      throw new HttpError(404, 'MEDIA_OBJECT_NOT_FOUND', {
        fallbackMessage: 'Media object not found.',
        messageKey: 'api_error_media_object_not_found',
      })
    }
    if (mediaObject.status !== 'ready') {
      throw new HttpError(409, 'MEDIA_OBJECT_NOT_READY', {
        fallbackMessage: 'Media object is not ready.',
        messageKey: 'api_error_media_object_not_ready',
      })
    }
    const options = input.options ?? {}
    return this.storage.createPresignedGetUrl({
      accountId: mediaObject.accountId,
      expiresInSeconds: options.expiresInSeconds ?? 300,
      key: mediaObject.storageKey,
      ...(options.responseCacheControl ? { responseCacheControl: options.responseCacheControl } : {}),
    })
  }

  async readBody(accountId: string, mediaObjectId: string, maxBytes?: number): Promise<Uint8Array> {
    const mediaObject = await this.getReadyMediaObject(accountId, mediaObjectId)
    const stored = await this.storage.getObject({
      accountId,
      key: mediaObject.storageKey,
      ...(maxBytes !== undefined ? { maxBytes } : {}),
    })
    return stored.body
  }

  async completePresignedUpload(input: CompletePresignedUploadInput): Promise<MediaObject> {
    const mediaObject = await this.getMediaObject(input.accountId, input.mediaObjectId)
    if (mediaObject.status !== 'uploading') {
      throw new HttpError(409, 'MEDIA_OBJECT_NOT_UPLOADING', {
        fallbackMessage: 'Media object is not waiting for upload completion.',
        messageKey: 'api_error_media_object_not_uploading',
      })
    }
    if (mediaObject.storageKey !== input.storageKey) {
      throw new HttpError(422, 'MEDIA_UPLOAD_KEY_MISMATCH', {
        fallbackMessage: 'Upload storage key does not match the media object.',
        messageKey: 'api_error_media_upload_key_mismatch',
      })
    }
    if (mediaObject.expiresAt && Date.parse(mediaObject.expiresAt) <= Date.now()) {
      await this.failPresignedUpload(mediaObject)
      throw new HttpError(410, 'MEDIA_UPLOAD_EXPIRED', {
        fallbackMessage: 'Upload URL has expired.',
        messageKey: 'api_error_validation_failed',
      })
    }
    await this.assertPresignedCompletionAllowed(mediaObject)
    const metadata = await this.storage.headObject({
      accountId: input.accountId,
      key: input.storageKey,
    }).catch(async (error) => {
      await this.failPresignedUpload(mediaObject)
      throw error
    })
    if (metadata.byteSize <= 0 || metadata.byteSize > this.config.uploadMaxBytes) {
      await this.failPresignedUpload(mediaObject)
      throw new HttpError(413, 'MEDIA_UPLOAD_TOO_LARGE', {
        fallbackMessage: 'Media upload is too large.',
        messageKey: 'api_error_media_upload_too_large',
      })
    }
    if (metadata.byteSize !== mediaObject.byteSize) {
      await this.failPresignedUpload(mediaObject)
      throw new HttpError(422, 'MEDIA_UPLOAD_SIZE_MISMATCH', {
        fallbackMessage: 'Uploaded media size does not match the requested upload.',
        messageKey: 'api_error_validation_failed',
      })
    }
    if (metadata.contentType && metadata.contentType.toLowerCase() !== mediaObject.mimeType?.toLowerCase()) {
      await this.failPresignedUpload(mediaObject)
      throw new HttpError(415, 'MEDIA_TYPE_UNSUPPORTED', {
        fallbackMessage: 'Media MIME type is not supported.',
        messageKey: 'api_error_media_type_unsupported',
      })
    }
    const expectedChecksum = typeof mediaObject.metadata?.checksumSha256 === 'string'
      ? mediaObject.metadata.checksumSha256
      : undefined
    if (expectedChecksum && metadata.checksum && metadata.checksum !== expectedChecksum) {
      await this.failPresignedUpload(mediaObject)
      throw new HttpError(422, 'MEDIA_UPLOAD_CHECKSUM_MISMATCH', {
        fallbackMessage: 'Uploaded media checksum does not match the requested upload.',
        messageKey: 'api_error_validation_failed',
      })
    }
    await this.assertPresignedCompletionAllowed(mediaObject, metadata.byteSize)
    const contentType = metadata.contentType ?? mediaObject.mimeType
    return this.repository.completeUploading({
      accountId: input.accountId,
      byteSize: metadata.byteSize,
      ...(metadata.checksum ? { checksum: metadata.checksum } : {}),
      id: input.mediaObjectId,
      ...(contentType ? { mimeType: contentType } : {}),
      updatedAtIso: nowIso(),
    })
  }

  private async failPresignedUpload(mediaObject: MediaObject): Promise<void> {
    await this.storage.deleteObject({
      accountId: mediaObject.accountId,
      key: mediaObject.storageKey,
    }).catch(() => undefined)
    await this.repository.updateStatus(mediaObject.accountId, mediaObject.id, 'failed', nowIso()).catch(() => undefined)
  }

  private async assertPresignedCompletionAllowed(mediaObject: MediaObject, byteSize?: number): Promise<void> {
    try {
      await this.operationGuard?.assertAllowed({
        accountId: mediaObject.accountId,
        action: 'presigned_media_upload',
        billingModes: [],
        ...(byteSize !== undefined ? { byteSize } : {}),
      })
    } catch (error) {
      await this.failPresignedUpload(mediaObject)
      throw error
    }
  }

  async promoteToLibrary(accountId: string, mediaObjectId: string): Promise<MediaObject> {
    const mediaObject = await this.getReadyMediaObject(accountId, mediaObjectId)
    if (mediaObject.retention === 'library') {
      return mediaObject
    }
    return this.repository.updateRetention(accountId, mediaObjectId, 'library', nowIso())
  }

  async findReadyByMediaUrl(accountId: string, url: string): Promise<MediaObject | undefined> {
    const match = /^mina:\/\/media\/([^/?#]+)$/.exec(url)
    if (!match?.[1]) {
      return undefined
    }
    return this.getReadyMediaObject(accountId, match[1])
  }

  /**
   * Throws away an object that never became anything: an upload nobody
   * completed, or one whose owning record failed to commit. Marking the row and
   * leaving the bytes is what made abandoned uploads accumulate forever, so the
   * bytes go first and the row is tombstoned rather than put in the bin.
   */
  async discard(accountId: string, mediaObjectId: string): Promise<void> {
    const mediaObject = await this.repository.findById(accountId, mediaObjectId)
    if (!mediaObject) {
      return
    }
    await this.storage.deleteObject({ accountId, key: mediaObject.storageKey }).catch(() => undefined)
    await this.repository.markDiscarded(accountId, mediaObjectId, nowIso())
  }

  /** Permanently removes a public-library image nothing uses any more (style previews, community codes); storage errors remain visible. */
  async discardPublicLibraryImage(accountId: string, mediaObjectId: string): Promise<void> {
    const mediaObject = await this.repository.findById(accountId, mediaObjectId)
    if (!mediaObject || mediaObject.purgedAt) return
    if (mediaObject.purpose !== 'public_library' || mediaObject.retention !== 'library' || mediaObject.kind !== 'image') {
      throw new HttpError(409, 'STYLE_LIBRARY_MEDIA_DELETE_INVALID', { fallbackMessage: 'Only public-library images can be permanently removed this way.' })
    }
    await this.storage.deleteObject({ accountId, key: mediaObject.storageKey })
    await this.repository.markDiscarded(accountId, mediaObjectId, nowIso())
  }

  /** Permanently removes a market cover no listing shows any more; storage errors remain visible. */
  async discardMarketCover(accountId: string, mediaObjectId: string): Promise<void> {
    const mediaObject = await this.repository.findById(accountId, mediaObjectId)
    if (!mediaObject || mediaObject.purgedAt) return
    if (mediaObject.purpose !== 'market_cover' || mediaObject.kind !== 'image') {
      throw new HttpError(409, 'MARKET_COVER_DELETE_INVALID', { fallbackMessage: 'Only market cover images can be permanently removed this way.' })
    }
    await this.storage.deleteObject({ accountId, key: mediaObject.storageKey })
    await this.repository.markDiscarded(accountId, mediaObjectId, nowIso())
  }

  async cleanupExpiredUploading(cutoffIso: string): Promise<MediaObject[]> {
    const expired = await this.repository.listExpiredUploading(cutoffIso)
    for (const mediaObject of expired) {
      await this.discard(mediaObject.accountId, mediaObject.id)
    }
    return expired
  }
}
