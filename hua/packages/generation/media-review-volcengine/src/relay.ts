/** 使用 S3 虚拟主机地址中转原件。签名、请求和响应仅在本次操作中有效。 */
import { createHash } from 'node:crypto'
import { S3Client, ReviewError, type MediaRelay, type ReviewContext } from '@hua/media-review'
import { z } from 'zod'
import { account } from './client.ts'

const owner = z.object({ ID: z.string().min(1) })
const listing = z.object({ ListAllMyBucketsResult: z.object({
  Owner: owner, Buckets: z.union([z.literal(''), z.object({ Bucket: z.array(z.object({ Name: z.string() })) })]),
}) })
const pending = new Map<string, Promise<void>>()
const namespace = 'http://s3.amazonaws.com/doc/2006-03-01/'

class S3 extends S3Client {
  readonly origin: string
  constructor(override readonly context: ReviewContext, endpoint?: string) {
    const credentials = account(context)
    super(context, credentials)
    const { region } = credentials
    const host = endpoint ?? 'tos-s3-' + region + '.volces.com'
    if (!/^[a-z0-9.-]+(:[0-9]+)?$/.test(host)) throw new ReviewError('space_unavailable')
    this.origin = 'https://' + host
  }

  async bucket(setup: boolean) {
    const all = listing.parse(await this.list(this.origin)).ListAllMyBucketsResult
    const suffix = createHash('sha256').update(all.Owner.ID).update(this.credentials.region).digest('hex').slice(0, 24)
    const selected = this.context.settings.bucket
    const name = selected === 'auto' ? 'hua-relay-' + suffix : selected
    if (!name || !/^[a-z0-9][a-z0-9-]{1,61}[a-z0-9]$/.test(name)) throw new ReviewError('space_unavailable')
    const url = this.origin.replace('https://', 'https://' + name + '.') + '/'
    const prefix = 'hua-relay/' + suffix + '/'
    if (!all.Buckets || !all.Buckets.Bucket.some(item => item.Name === name)) {
      if (!setup || selected !== 'auto') throw new ReviewError('permission_denied')
      if (this.context.settings.bucketConsent !== 'confirm') throw new ReviewError('bucket_missing')
      const region = this.credentials.region
      const xml = region === 'us-east-1' ? undefined
        : '<CreateBucketConfiguration xmlns="' + namespace + '"><LocationConstraint>' + region + '</LocationConstraint></CreateBucketConfiguration>'
      // S3 默认仅桶主可访问。创建后仍复核实际授权，禁止向公共桶写入原件。
      await this.request('PUT', url, xml)
    }
    return { url, prefix, ownerId: all.Owner.ID }
  }

  async verify(setup: boolean) {
    const { url, ownerId, prefix } = await this.bucket(setup)
    await this.verifyPrivate(url, ownerId)
    await this.lifecycle(url, prefix, setup)
    return url + prefix
  }
}

async function guarded<T>(context: ReviewContext, endpoint: string | undefined, run: (s3: S3) => Promise<T>): Promise<T> {
  try {
    return await run(new S3(context, endpoint))
  } catch (error) {
    if (error instanceof ReviewError) throw error
    throw new ReviewError('source_unreachable')
  }
}

/**
 * @param endpoint 受信任的 S3 区域域名，默认按地域使用火山 TOS。
 * @returns 使用适配器独立凭据的中转，上传前重新检查存储访问权限。
 */
export function createS3Relay(endpoint?: string): MediaRelay {
  return {
    storage: { label: { zh: '火山对象存储', en: 'Volcengine TOS' }, fields: ['bucket'] },
    setup: context => guarded(context, endpoint, async s3 => {
      const key = s3.origin
      while (pending.has(key)) await pending.get(key)
      const lock = Promise.withResolvers<void>()
      pending.set(key, lock.promise)
      try {
        await s3.verify(true)
      } finally {
        pending.delete(key)
        lock.resolve()
      }
    }),
    put: (context, key, file) => guarded(context, endpoint, async s3 => {
      return s3.put(await s3.verify(false), key, file)
    }),
    remove: (context, key) => guarded(context, endpoint, async s3 => {
      const { url, prefix } = await s3.bucket(false)
      await s3.remove(url + prefix, key)
    }),
  }
}
