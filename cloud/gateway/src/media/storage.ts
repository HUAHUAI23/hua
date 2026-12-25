import { AwsV4Signer } from 'aws4fetch'
import { S3Client } from 'bun'
import { isMissing, within } from '../../../api/src/catalog/storage.ts'

/** Properties an upload URL is limited to. */
export type UploadTerms = {
  readonly key: string
  readonly mime: string
  readonly bytes: number
  /** Lowercase hex digest. */
  readonly sha256: string
  readonly ttlSeconds: number
}

/** Private bucket for temporary gateway media. Failures reject and never report partial success. */
export interface TemporaryStorage {
  /**
   * Sign one direct upload. The client must send the declared type and size as Content-Type and Content-Length.
   * @param terms - Object key, declared content and URL lifetime.
   * @returns HTTPS URL that must not be logged.
   */
  signUpload(terms: UploadTerms): Promise<string>
  /**
   * Sign a GET for one private input. Never persist or log the URL.
   * @param key - Verified object key.
   * @param ttlSeconds - Read access lifetime in seconds.
   * @returns HTTPS URL for the provider.
   */
  signDownload(key: string, ttlSeconds: number): Promise<string>
  /**
   * Read an object into memory.
   * @param key - Object key.
   * @param limit - Largest number of bytes to return. Longer objects are truncated.
   * @returns Bytes, or undefined when the object does not exist.
   */
  read(key: string, limit: number): Promise<Uint8Array | undefined>
  /**
   * Store an object. Resolves once it can be read. Repeating it with the same bytes is safe.
   * @param key - Object key.
   * @param bytes - Exact content.
   * @param mime - Content type.
   */
  write(key: string, bytes: Uint8Array, mime: string): Promise<void>
}

export type TemporaryBucket = {
  /** S3-compatible endpoint the gateway reaches, usually on the private network. */
  readonly endpoint: string
  /** Public HTTPS address of the private bucket for desktop clients and providers. Object keys are appended to it. */
  readonly publicUrl: string
  readonly bucket: string
  readonly region: string
  readonly accessKeyId: string
  readonly secretAccessKey: string
  /** True when `endpoint` expects the bucket in the host name instead of the path. */
  readonly virtualHostedStyle: boolean
  /** Limit for one read or write made by the gateway. */
  readonly timeoutMs: number
}

/** S3-compatible private bucket. */
export class S3TemporaryStorage implements TemporaryStorage {
  private readonly client: S3Client
  private readonly publicUrl: string

  constructor(private readonly config: TemporaryBucket) {
    if (new URL(config.publicUrl).protocol !== 'https:') throw new TypeError('publicUrl must use HTTPS')
    this.publicUrl = config.publicUrl.replace(/\/+$/, '')
    const { endpoint, bucket, region, accessKeyId, secretAccessKey, virtualHostedStyle } = config
    this.client = new S3Client({ endpoint, bucket, region, accessKeyId, secretAccessKey, virtualHostedStyle })
  }

  async signUpload({ key, mime, bytes, sha256, ttlSeconds }: UploadTerms) {
    const { region, accessKeyId, secretAccessKey } = this.config
    const url = new URL(`${this.publicUrl}/${key}`)
    url.searchParams.set('X-Amz-Expires', String(ttlSeconds))
    // Signed in the query, so clients need no extra header. Stores that ignore it are covered by the gateway's own check.
    url.searchParams.set('x-amz-checksum-sha256', Buffer.from(sha256, 'hex').toString('base64'))
    const signed = await new AwsV4Signer({
      method: 'PUT', url: url.href, headers: { 'Content-Type': mime, 'Content-Length': String(bytes) },
      service: 's3', region, accessKeyId, secretAccessKey, signQuery: true, allHeaders: true,
    }).sign()
    return signed.url.href
  }

  async signDownload(key: string, ttlSeconds: number) {
    const { region, accessKeyId, secretAccessKey } = this.config
    const url = new URL(`${this.publicUrl}/${key}`)
    url.searchParams.set('X-Amz-Expires', String(ttlSeconds))
    const signed = await new AwsV4Signer({
      method: 'GET', url: url.href, service: 's3', region, accessKeyId, secretAccessKey, signQuery: true,
    }).sign()
    return signed.url.href
  }

  async read(key: string, limit: number) {
    try {
      return await within(this.config.timeoutMs, this.client.file(key).slice(0, limit).bytes())
    } catch (error) {
      if (isMissing(error)) return undefined
      throw error
    }
  }

  async write(key: string, bytes: Uint8Array, mime: string) {
    await within(this.config.timeoutMs, this.client.write(key, bytes, { type: mime }))
  }
}
