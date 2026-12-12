import { open } from 'node:fs/promises'
import {
  AbortMultipartUploadCommand,
  CompleteMultipartUploadCommand,
  CreateMultipartUploadCommand,
  DeleteObjectCommand,
  GetObjectCommand,
  HeadObjectCommand,
  ListObjectsV2Command,
  PutObjectCommand,
  S3Client,
  UploadPartCommand,
  type S3ClientConfig,
} from '@aws-sdk/client-s3'
import { getSignedUrl } from '@aws-sdk/s3-request-presigner'

import { requestDeadline } from '../http/abortable-response'
import { outboundBodyBytes, trafficMeter } from '../http/traffic-meter'
import { ObjectStorageReadLimitError } from './object-storage'
import type {
  CreatePresignedGetUrlInput,
  CreatePresignedPutUrlInput,
  DeleteAccountObjectInput,
  GetAccountObjectInput,
  HeadAccountObjectInput,
  ListAccountObjectsInput,
  ListedStorageObjects,
  ObjectStorage,
  PresignedPutObjectUrl,
  PutAccountFileInput,
  PutAccountObjectInput,
  StoredObjectData,
  StoredObjectStream,
  StoredObjectMetadata,
  StoredObject,
} from './object-storage'
import { assertAccountStorageKey, buildAccountStorageKey, buildAccountStorageRoot } from './storage-key'

export interface S3ObjectStorageConfig {
  accessKeyId?: string
  bucket: string
  endpoint?: string
  forcePathStyle?: boolean
  /**
   * Private-network endpoint for the server's own reads and writes. Presigned
   * URLs are opened by browsers, so they keep `endpoint`; everything the server
   * sends itself (generated media, frames, knowledge files) stays off public egress.
   */
  internalEndpoint?: string
  publicBaseUrl?: string
  region: string
  rootPrefix?: string
  secretAccessKey?: string
}

const DEFAULT_PRESIGNED_GET_CACHE_CONTROL = 'private, no-store, max-age=0'

const safeHost = (endpoint: string): string => {
  try { return new URL(endpoint).host } catch { return endpoint }
}

const trimTrailingSlash = (value: string): string => value.replace(/\/+$/, '')

/**
 * A connection that never opens, or a response that stops arriving before its headers, fails instead of
 * waiting forever. Bodies are bounded by their callers (they know how much they read and how fast).
 */
export const S3_CONNECTION_TIMEOUT_MS = 10_000
export const S3_SOCKET_IDLE_TIMEOUT_MS = 120_000

/** Files above this go up in parts, so neither the file nor a failed request is ever held or repeated whole. */
export const MULTIPART_THRESHOLD_BYTES = 16 * 1024 ** 2
export const MULTIPART_PART_BYTES = 8 * 1024 ** 2
const DEFAULT_PART_TIMEOUT_MS = 120_000

const createS3ClientConfig = (config: S3ObjectStorageConfig, endpoint = config.endpoint): S3ClientConfig => ({
  region: config.region,
  requestHandler: { connectionTimeout: S3_CONNECTION_TIMEOUT_MS, socketTimeout: S3_SOCKET_IDLE_TIMEOUT_MS },
  ...(endpoint ? { endpoint } : {}),
  ...(config.forcePathStyle !== undefined ? { forcePathStyle: config.forcePathStyle } : {}),
  ...(config.accessKeyId && config.secretAccessKey
    ? {
        credentials: {
          accessKeyId: config.accessKeyId,
          secretAccessKey: config.secretAccessKey,
        },
      }
    : {}),
})

/** The data-plane client dials the private endpoint when one is set; presigning keeps the public one. */
export const s3ClientConfigs = (config: S3ObjectStorageConfig): { data: S3ClientConfig; presign?: S3ClientConfig } => ({
  data: createS3ClientConfig(config, config.internalEndpoint ?? config.endpoint),
  ...(config.internalEndpoint ? { presign: createS3ClientConfig(config) } : {}),
})

export class S3ObjectStorage implements ObjectStorage {
  readonly #bucket: string
  readonly #client: S3Client
  readonly #presignClient: S3Client
  readonly #multipartClient: S3Client
  readonly #meterKey: string
  readonly #publicBaseUrl: string | undefined
  readonly #rootPrefix: string

  constructor(
    config: S3ObjectStorageConfig,
    client?: S3Client,
    presignClient?: S3Client,
  ) {
    const data = client ?? new S3Client(s3ClientConfigs(config).data)
    this.#bucket = config.bucket
    this.#client = data
    // Classic multipart: parts without the SDK's default checksums, which an upload created without a checksum
    // algorithm refuses on S3 and some compatible stores do not support at all.
    this.#multipartClient = client ?? new S3Client({ ...s3ClientConfigs(config).data, requestChecksumCalculation: 'WHEN_REQUIRED' })
    presignClient ??= config.internalEndpoint ? new S3Client(s3ClientConfigs(config).presign!) : data
    this.#presignClient = presignClient
    const endpoint = config.internalEndpoint ?? config.endpoint
    this.#meterKey = `s3 ${endpoint ? safeHost(endpoint) : config.region}`
    this.#publicBaseUrl = config.publicBaseUrl ? trimTrailingSlash(config.publicBaseUrl) : undefined
    this.#rootPrefix = config.rootPrefix ?? 'users'
  }

  async createPresignedGetUrl(input: CreatePresignedGetUrlInput): Promise<string> {
    assertAccountStorageKey(input.accountId, input.key, this.#rootPrefix)
    return getSignedUrl(
      this.#presignClient,
      new GetObjectCommand({
        Bucket: this.#bucket,
        Key: input.key,
        ResponseCacheControl: input.responseCacheControl ?? DEFAULT_PRESIGNED_GET_CACHE_CONTROL,
      }),
      { expiresIn: input.expiresInSeconds },
    )
  }

  async createPresignedPutUrl(input: CreatePresignedPutUrlInput): Promise<PresignedPutObjectUrl> {
    const key = buildAccountStorageKey({
      accountId: input.accountId,
      objectName: input.objectName,
      rootPrefix: this.#rootPrefix,
      scope: input.scope,
    })
    const expiresAt = new Date(Date.now() + input.expiresInSeconds * 1000).toISOString()
    const url = await getSignedUrl(
      this.#presignClient,
      new PutObjectCommand({
        Bucket: this.#bucket,
        Key: key,
        ...(input.contentType ? { ContentType: input.contentType } : {}),
      }),
      { expiresIn: input.expiresInSeconds },
    )

    return {
      expiresAt,
      key,
      url,
    }
  }

  async deleteObject(input: DeleteAccountObjectInput): Promise<void> {
    assertAccountStorageKey(input.accountId, input.key, this.#rootPrefix)
    await this.#client.send(
      new DeleteObjectCommand({
        Bucket: this.#bucket,
        Key: input.key,
      }),
    )
  }

  async listObjects(input: ListAccountObjectsInput): Promise<ListedStorageObjects> {
    const prefix = `${buildAccountStorageRoot(input.accountId, this.#rootPrefix)}/${input.prefix ?? ''}`
    const response = await this.#client.send(
      new ListObjectsV2Command({
        Bucket: this.#bucket,
        ...(input.cursor ? { ContinuationToken: input.cursor } : {}),
        Prefix: prefix,
      }),
    )
    return {
      items: (response.Contents ?? []).flatMap((entry) =>
        entry.Key
          ? [{
              byteSize: entry.Size ?? 0,
              key: entry.Key,
              ...(entry.LastModified ? { lastModified: entry.LastModified.toISOString() } : {}),
            }]
          : []),
      ...(response.NextContinuationToken ? { nextCursor: response.NextContinuationToken } : {}),
    }
  }

  async getObject(input: GetAccountObjectInput): Promise<StoredObjectData> {
    assertAccountStorageKey(input.accountId, input.key, this.#rootPrefix)
    const response = await this.#client.send(
      new GetObjectCommand({
        Bucket: this.#bucket,
        Key: input.key,
      }),
      input.signal ? { abortSignal: input.signal } : {},
    )
    if (input.maxBytes !== undefined && response.ContentLength !== undefined && response.ContentLength > input.maxBytes) {
      throw new ObjectStorageReadLimitError()
    }
    const body = response.Body ? await response.Body.transformToByteArray() : new Uint8Array()
    if (input.maxBytes !== undefined && body.byteLength > input.maxBytes) {
      throw new ObjectStorageReadLimitError()
    }
    return {
      body,
      byteSize: body.byteLength,
      ...(response.ContentType ? { contentType: response.ContentType } : {}),
    }
  }

  async getObjectStream(input: GetAccountObjectInput): Promise<StoredObjectStream> {
    assertAccountStorageKey(input.accountId, input.key, this.#rootPrefix)
    const response = await this.#client.send(
      new GetObjectCommand({
        Bucket: this.#bucket,
        Key: input.key,
      }),
      input.signal ? { abortSignal: input.signal } : {},
    )
    const byteSize = response.ContentLength ?? 0
    if (input.maxBytes !== undefined && byteSize > input.maxBytes) {
      throw new ObjectStorageReadLimitError()
    }
    const body = response.Body?.transformToWebStream() ?? new ReadableStream<Uint8Array>({
      start(controller) {
        controller.close()
      },
    })
    return {
      body: limitObjectStream(body, input.maxBytes),
      byteSize,
      ...(response.ContentType ? { contentType: response.ContentType } : {}),
    }
  }

  async headObject(input: HeadAccountObjectInput): Promise<StoredObjectMetadata> {
    assertAccountStorageKey(input.accountId, input.key, this.#rootPrefix)
    const response = await this.#client.send(
      new HeadObjectCommand({
        Bucket: this.#bucket,
        Key: input.key,
      }),
    )
    return {
      byteSize: response.ContentLength ?? 0,
      ...(response.ChecksumSHA256 ? { checksum: response.ChecksumSHA256 } : {}),
      ...(response.ContentType ? { contentType: response.ContentType } : {}),
    }
  }

  async putObject(input: PutAccountObjectInput): Promise<StoredObject> {
    const key = buildAccountStorageKey({
      accountId: input.accountId,
      objectName: input.objectName,
      rootPrefix: this.#rootPrefix,
      scope: input.scope,
    })
    trafficMeter.record('outbound', this.#meterKey, outboundBodyBytes(input.body) ?? 0)
    await this.#client.send(
      new PutObjectCommand({
        Body: input.body,
        Bucket: this.#bucket,
        Key: key,
        ...(input.contentType ? { ContentType: input.contentType } : {}),
        ...(input.metadata ? { Metadata: input.metadata } : {}),
      }),
      input.signal ? { abortSignal: input.signal } : {},
    )

    return {
      bucket: this.#bucket,
      key,
      url: this.objectUrl(key),
    }
  }

  async putFile(input: PutAccountFileInput): Promise<StoredObject> {
    const key = buildAccountStorageKey({ accountId: input.accountId, objectName: input.objectName, rootPrefix: this.#rootPrefix, scope: input.scope })
    const timeoutMs = input.requestTimeoutMs ?? DEFAULT_PART_TIMEOUT_MS
    const file = await open(input.path, 'r')
    try {
      const readRange = async (position: number, length: number): Promise<Uint8Array> => {
        const buffer = new Uint8Array(length)
        let filled = 0
        while (filled < length) {
          const { bytesRead } = await file.read(buffer, filled, length - filled, position + filled)
          if (bytesRead === 0) throw new Error(`The file ended after ${position + filled} of ${input.byteSize} bytes.`)
          filled += bytesRead
        }
        return buffer
      }
      if (input.byteSize <= MULTIPART_THRESHOLD_BYTES) {
        const body = await readRange(0, input.byteSize)
        trafficMeter.record('outbound', this.#meterKey, body.byteLength)
        await sendWithRetry(signal => this.#client.send(new PutObjectCommand({
          Body: body, Bucket: this.#bucket, Key: key, ...(input.contentType ? { ContentType: input.contentType } : {}),
        }), { abortSignal: signal }), timeoutMs, input.signal)
        return { bucket: this.#bucket, key, url: this.objectUrl(key) }
      }
      const created = await sendWithRetry(signal => this.#multipartClient.send(new CreateMultipartUploadCommand({
        Bucket: this.#bucket, Key: key, ...(input.contentType ? { ContentType: input.contentType } : {}),
      }), { abortSignal: signal }), timeoutMs, input.signal)
      const uploadId = created.UploadId
      if (!uploadId) throw new Error('The storage did not start a multipart upload.')
      try {
        const parts: { ETag: string; PartNumber: number }[] = []
        for (let position = 0, number = 1; position < input.byteSize; position += MULTIPART_PART_BYTES, number += 1) {
          const body = await readRange(position, Math.min(MULTIPART_PART_BYTES, input.byteSize - position))
          trafficMeter.record('outbound', this.#meterKey, body.byteLength)
          const part = await sendWithRetry(signal => this.#multipartClient.send(new UploadPartCommand({
            Body: body, Bucket: this.#bucket, Key: key, PartNumber: number, UploadId: uploadId,
          }), { abortSignal: signal }), timeoutMs, input.signal)
          if (!part.ETag) throw new Error(`The storage returned no tag for part ${number}.`)
          parts.push({ ETag: part.ETag, PartNumber: number })
        }
        await sendWithRetry(signal => this.#multipartClient.send(new CompleteMultipartUploadCommand({
          Bucket: this.#bucket, Key: key, UploadId: uploadId, MultipartUpload: { Parts: parts },
        }), { abortSignal: signal }), timeoutMs, input.signal)
      } catch (error) {
        // Parts of an abandoned upload are storage nobody can see; ask the bucket to drop them.
        await this.#multipartClient.send(new AbortMultipartUploadCommand({ Bucket: this.#bucket, Key: key, UploadId: uploadId }),
          { abortSignal: AbortSignal.timeout(S3_CONNECTION_TIMEOUT_MS) }).catch(() => undefined)
        throw error
      }
      return { bucket: this.#bucket, key, url: this.objectUrl(key) }
    } finally { await file.close() }
  }

  private objectUrl(key: string): string {
    if (this.#publicBaseUrl) {
      return `${this.#publicBaseUrl}/${key}`
    }
    return `s3://${this.#bucket}/${key}`
  }
}

/** One request under its own deadline, tried a second time if that one failed for any reason but the caller's abort. */
const sendWithRetry = async <T>(send: (signal: AbortSignal) => Promise<T>, timeoutMs: number, parent?: AbortSignal): Promise<T> => {
  for (let attempt = 1; ; attempt += 1) {
    parent?.throwIfAborted()
    const deadline = requestDeadline(timeoutMs, parent)
    try { return await send(deadline.signal) } catch (error) {
      if (parent?.aborted || attempt >= 2) throw error
    } finally { deadline.dispose() }
  }
}

const limitObjectStream = (
  body: ReadableStream<Uint8Array>,
  maxBytes: number | undefined,
): ReadableStream<Uint8Array> => {
  if (maxBytes === undefined) return body
  let byteSize = 0
  return body.pipeThrough(new TransformStream<Uint8Array, Uint8Array>({
    transform(chunk, controller) {
      byteSize += chunk.byteLength
      if (byteSize > maxBytes) throw new ObjectStorageReadLimitError()
      controller.enqueue(chunk)
    },
  }))
}
