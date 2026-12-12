export type ObjectStorageBody = Blob | ReadableStream | string | Uint8Array

export type StorageObjectScope = 'assets' | 'media' | 'task-inputs' | 'task-outputs' | 'temporary' | 'uploads'

export interface StoredObject {
  bucket: string
  key: string
  url: string
}

export interface StoredObjectData {
  body: Uint8Array
  byteSize: number
  contentType?: string
}

export interface StoredObjectStream {
  body: ReadableStream<Uint8Array>
  byteSize: number
  contentType?: string
}

export interface StoredObjectMetadata {
  byteSize: number
  checksum?: string
  contentType?: string
}

export interface PutAccountObjectInput {
  accountId: string
  body: ObjectStorageBody
  contentType?: string
  metadata?: Record<string, string>
  objectName: string
  scope: StorageObjectScope
  signal?: AbortSignal
}

/** A file on local disk, sent without holding it in memory: large files go up in parts. */
export interface PutAccountFileInput {
  accountId: string
  path: string
  byteSize: number
  contentType?: string
  objectName: string
  scope: StorageObjectScope
  signal?: AbortSignal
  /** Longest one request (the whole object, or one part) may take before it is retried once. */
  requestTimeoutMs?: number
}

export interface GetAccountObjectInput {
  accountId: string
  key: string
  maxBytes?: number
  signal?: AbortSignal
}

export interface HeadAccountObjectInput {
  accountId: string
  key: string
}

export interface DeleteAccountObjectInput {
  accountId: string
  key: string
}

export interface ListAccountObjectsInput {
  accountId: string
  /** Continuation token from a previous page; absent starts at the beginning. */
  cursor?: string
  /** Relative to the account root, e.g. `media/`. */
  prefix?: string
}

export interface ListedStorageObject {
  byteSize: number
  key: string
  lastModified?: string
}

export interface ListedStorageObjects {
  items: ListedStorageObject[]
  /** Present when the bucket has more to give. */
  nextCursor?: string
}

export interface CreatePresignedGetUrlInput {
  accountId: string
  expiresInSeconds: number
  key: string
  responseCacheControl?: string
}

export interface CreatePresignedPutUrlInput {
  accountId: string
  contentType?: string
  expiresInSeconds: number
  objectName: string
  scope: StorageObjectScope
}

export interface PresignedPutObjectUrl {
  expiresAt: string
  key: string
  url: string
}

export interface ObjectStorage {
  createPresignedGetUrl(input: CreatePresignedGetUrlInput): Promise<string>
  createPresignedPutUrl(input: CreatePresignedPutUrlInput): Promise<PresignedPutObjectUrl>
  deleteObject(input: DeleteAccountObjectInput): Promise<void>
  getObject(input: GetAccountObjectInput): Promise<StoredObjectData>
  getObjectStream(input: GetAccountObjectInput): Promise<StoredObjectStream>
  headObject(input: HeadAccountObjectInput): Promise<StoredObjectMetadata>
  /** Walks what the bucket actually holds under one account, one page at a time. */
  listObjects(input: ListAccountObjectsInput): Promise<ListedStorageObjects>
  putObject(input: PutAccountObjectInput): Promise<StoredObject>
  putFile(input: PutAccountFileInput): Promise<StoredObject>
}

export class ObjectStorageReadLimitError extends Error {
  constructor() {
    super('Stored object exceeds the configured read limit.')
    this.name = 'ObjectStorageReadLimitError'
  }
}
