/** 使用 S3 虚拟主机地址中转原件。签名、请求和响应仅在本次操作中有效。 */
import { createHash } from 'node:crypto'
import { AwsV4Signer } from 'aws4fetch'
import { XMLParser } from 'fast-xml-parser'
import { ReviewError, type MediaRelay, type ReviewContext } from '@hua/media-review'
import { z } from 'zod'
import { account } from './client.ts'

const parser = new XMLParser({
  processEntities: false, parseTagValue: false,
  isArray: name => ['Grant', 'Rule', 'Bucket'].includes(name),
})
const owner = z.object({ ID: z.string().min(1) })
const listing = z.object({ ListAllMyBucketsResult: z.object({
  Owner: owner, Buckets: z.union([z.literal(''), z.object({ Bucket: z.array(z.object({ Name: z.string() })) })]),
}) })
const acl = z.object({ AccessControlPolicy: z.object({
  Owner: owner, AccessControlList: z.object({ Grant: z.array(z.object({
    Grantee: z.object({ ID: z.string(), URI: z.never().optional() }), Permission: z.literal('FULL_CONTROL'),
  })).min(1) }),
}) })
const lifecycle = z.object({ LifecycleConfiguration: z.object({
  Rule: z.array(z.object({
    ID: z.string().optional(), Prefix: z.string().optional(), Status: z.string(),
    Filter: z.unknown().optional(), Expiration: z.object({ Days: z.string().optional() }).optional(),
  })),
}) })
const pending = new Map<string, Promise<void>>()
const namespace = 'http://s3.amazonaws.com/doc/2006-03-01/'

function parseXml(text: string): unknown {
  if (/<!DOCTYPE/i.test(text)) throw new ReviewError('space_unavailable')
  return parser.parse(text)
}

type File = Parameters<MediaRelay['put']>[2]

/** Node 的文件流与 fetch 的 Web 流使用不同的字节类型。 */
function streamBody(file: File) {
  const reader = file.stream.getReader()
  return new ReadableStream({
    async pull(controller) {
      const item = await reader.read()
      if (item.done) controller.close()
      else controller.enqueue(new Uint8Array(item.value))
    },
    cancel: () => reader.cancel(),
  })
}

class S3 {
  readonly credentials
  readonly origin: string
  constructor(readonly context: ReviewContext, endpoint?: string) {
    const { region, accessKeyId, secretAccessKey } = account(context)
    this.credentials = { region, accessKeyId, secretAccessKey, service: 's3' }
    const host = endpoint ?? 'tos-s3-' + region + '.volces.com'
    if (!/^[a-z0-9.-]+(:[0-9]+)?$/.test(host)) throw new ReviewError('space_unavailable')
    this.origin = 'https://' + host
  }

  async request(method: string, url: string, body?: string | File, missing?: string) {
    const { signal, transport } = this.context
    signal.throwIfAborted()
    const headers = new Headers()
    if (typeof body === 'string') {
      headers.set('content-type', 'application/xml')
      headers.set('content-md5', createHash('md5').update(body).digest('base64'))
    } else if (body) {
      headers.set('content-type', body.object.mime)
      headers.set('content-length', String(body.object.bytes))
    }
    headers.set('x-amz-content-sha256', body && typeof body !== 'string' ? body.object.sha256
      : createHash('sha256').update(body ?? '').digest('hex'))
    const signed = await new AwsV4Signer({ ...this.credentials, url, method, headers }).sign()
    const init = {
      method, headers: signed.headers, signal, redirect: 'error' as const, duplex: 'half',
      ...(body && { body: typeof body === 'string' ? body : streamBody(body) }),
    }
    const response = await transport.request(signed.url, init)
    const text = await response.text()
    if (response.ok) return text
    if (response.status === 404 && missing) {
      const parsed = z.object({ Error: z.object({ Code: z.string() }) }).safeParse(parseXml(text))
      if (parsed.data?.Error.Code === missing) return ''
    }
    if (response.status === 401) throw new ReviewError('auth_failed')
    if (response.status === 403) throw new ReviewError('permission_denied')
    if (response.status === 429 || response.status >= 500) throw new ReviewError('transient', response.status === 429)
    throw new ReviewError('space_unavailable')
  }

  async bucket(setup: boolean) {
    const all = listing.parse(parseXml(await this.request('GET', this.origin + '/'))).ListAllMyBucketsResult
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
    const policy = acl.parse(parseXml(await this.request('GET', url + '?acl'))).AccessControlPolicy
    if (ownerId !== policy.Owner.ID || policy.AccessControlList.Grant.some(grant => grant.Grantee.ID !== ownerId)) {
      throw new ReviewError('permission_denied')
    }
    if (await this.request('GET', url + '?policy', undefined, 'NoSuchBucketPolicy')) throw new ReviewError('permission_denied')
    const versioning = parseXml(await this.request('GET', url + '?versioning'))
    if (!z.object({ VersioningConfiguration: z.literal('') }).safeParse(versioning).success) throw new ReviewError('space_unavailable')
    const target = url + '?lifecycle'
    const current = await this.request('GET', target, undefined, 'NoSuchLifecycleConfiguration')
    const rules = current ? lifecycle.parse(parseXml(current)).LifecycleConfiguration.Rule : []
    const ruleId = 'hua-temporary-media'
    const found = rules.find(rule => rule.ID === ruleId)
    if (found) {
      const filter = z.strictObject({ Prefix: z.literal(prefix) }).safeParse(found.Filter)
      if (found.Status !== 'Enabled' || found.Expiration?.Days !== '1' || !(filter.success || (!found.Filter && found.Prefix === prefix))) {
        throw new ReviewError('space_unavailable')
      }
    } else {
      if (!setup) throw new ReviewError('space_unavailable')
      const rule = '<Rule><ID>' + ruleId + '</ID><Filter><Prefix>' + prefix + '</Prefix></Filter>'
        + '<Status>Enabled</Status><Expiration><Days>1</Days></Expiration></Rule>'
      const original = current || '<LifecycleConfiguration xmlns="' + namespace + '"></LifecycleConfiguration>'
      const merged = original.replace(/<\/LifecycleConfiguration>\s*$/, rule + '</LifecycleConfiguration>')
      if (merged === original) throw new ReviewError('space_unavailable')
      await this.request('PUT', target, merged)
    }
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

function objectKey(key: string) {
  if (!/^[a-zA-Z0-9_-]{1,180}$/.test(key)) throw new ReviewError('source_unreachable')
  return key
}

/**
 * @param endpoint 受信任的 S3 区域域名，默认按地域使用火山 TOS。
 * @returns 使用适配器独立凭据的中转，上传前重新检查存储访问权限。
 */
export function createS3Relay(endpoint?: string): MediaRelay {
  return {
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
      const url = await s3.verify(false) + objectKey(key)
      await s3.request('PUT', url, file)
      const signed = await new AwsV4Signer({ ...s3.credentials, url: url + '?X-Amz-Expires=3600', signQuery: true, method: 'GET' }).sign()
      return signed.url.href
    }),
    remove: (context, key) => guarded(context, endpoint, async s3 => {
      const { url, prefix } = await s3.bucket(false)
      await s3.request('DELETE', url + prefix + objectKey(key), undefined, 'NoSuchKey')
    }),
  }
}
