import type { S3Client } from 'bun'
import type { CatalogManifest } from '../contracts/platform.ts'

/** Object storage for releases. Failures reject and never report partial success. */
export interface CatalogStorage {
  /**
   * Read an artifact cleared for public release.
   * @param kind Content kind the artifact was staged for.
   * @param name Object name inside the folder of that kind.
   * @param limit Largest number of bytes to return. Longer artifacts are truncated.
   * @returns Bytes, or undefined when nothing is staged under that kind and name.
   */
  readStaged(kind: CatalogManifest['kind'] | 'client', name: string, limit: number): Promise<Uint8Array | undefined>
  /**
   * Store a public object. Resolves once it can be downloaded. Repeating it with the same bytes is safe.
   * @param key Object key derived from the content.
   * @param bytes Exact content.
   */
  publish(key: string, bytes: Uint8Array): Promise<void>
}

interface Buckets {
  /** Private bucket. Holds only artifacts cleared for public release, under `{kind}/{name}`. */
  staging: S3Client
  /** Public release bucket behind the CDN. */
  release: S3Client
  timeoutMs: number
}

/** Reject when object storage does not answer in time. The request itself is not cancelled. */
export async function within<T>(ms: number, work: Promise<T>): Promise<T> {
  const timeout = Promise.withResolvers<never>()
  const timer = setTimeout(() => timeout.reject(new Error('Object storage timed out')), ms)
  try {
    return await Promise.race([work, timeout.promise])
  } finally {
    clearTimeout(timer)
  }
}

/** True when object storage reports that the key does not exist. */
export function isMissing(error: unknown) {
  return error instanceof Error && 'code' in error && error.code === 'NoSuchKey'
}

/** S3-compatible buckets. A late upload after a timeout is harmless because nothing refers to it. */
export class S3CatalogStorage implements CatalogStorage {
  constructor(private readonly buckets: Buckets) {}

  async readStaged(kind: CatalogManifest['kind'] | 'client', name: string, limit: number) {
    const { staging, timeoutMs } = this.buckets
    try {
      return await within(timeoutMs, staging.file(`${kind}/${name}`).slice(0, limit).bytes())
    } catch (error) {
      if (isMissing(error)) return undefined
      throw error
    }
  }

  async publish(key: string, bytes: Uint8Array) {
    const { release, timeoutMs } = this.buckets
    await within(timeoutMs, release.write(key, bytes, { type: key.startsWith('client/') ? 'application/octet-stream' : 'application/json' }))
  }
}
