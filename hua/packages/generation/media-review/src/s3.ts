/** S3 兼容中转的请求签名、私有桶校验和临时对象操作。 */
import { createHash, randomUUID } from 'node:crypto'
import { AwsV4Signer } from 'aws4fetch'
import { XMLParser } from 'fast-xml-parser'
import { z } from 'zod'
import { ReviewError, type MediaRelay, type ReviewContext } from './adapter.ts'

const parser = new XMLParser({
  processEntities: false, parseTagValue: false,
  isArray: name => ['Grant', 'Rule', 'Bucket'].includes(name),
})
const owner = z.object({ ID: z.string().min(1) })
const acl = z.object({ AccessControlPolicy: z.object({
  Owner: owner, AccessControlList: z.object({ Grant: z.array(z.object({
    Grantee: z.object({ ID: z.string().optional(), URI: z.string().optional() }), Permission: z.string(),
  })).min(1) }),
}) })
const lifecycle = z.object({ LifecycleConfiguration: z.object({
  Rule: z.array(z.object({
    ID: z.string().optional(), Prefix: z.string().optional(), Status: z.string(),
    Filter: z.unknown().optional(), Expiration: z.object({ Days: z.string().optional() }).optional(),
  })),
}) })
const namespace = 'http://s3.amazonaws.com/doc/2006-03-01/'

function parseXml(text: string): unknown {
  if (/<!DOCTYPE/i.test(text)) throw new ReviewError('space_unavailable')
  return parser.parse(text)
}

type File = Parameters<MediaRelay['put']>[2]
const responseError = z.object({ Error: z.object({ Code: z.string() }) })

/** 只保留受控的失败类别，不转发存储端的响应。 */
export class StorageError extends ReviewError {
  constructor(readonly reason: 'bucket' | 'unsupported' | 'conflict' | 'read' | 'delete') {
    super(reason === 'read' ? 'source_unreachable' : 'space_unavailable')
  }
}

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

/** 仅在一次操作内持有密钥和请求信号。 */
export class S3Client {
  readonly credentials
  constructor(readonly context: Pick<ReviewContext, 'signal' | 'transport'>,
    account: { region: string; accessKeyId: string; secretAccessKey: string }) {
    const { region, accessKeyId, secretAccessKey } = account
    this.credentials = { region, accessKeyId, secretAccessKey, service: 's3' }
  }

  /** @returns 签名请求的响应正文，指定的缺失错误返回空字符串。 */
  async request(method: string, url: string, body?: string | File, missing?: string, exclusive = false) {
    const { signal, transport } = this.context
    signal.throwIfAborted()
    const headers = new Headers()
    if (exclusive) headers.set('if-none-match', '*')
    if (typeof body === 'string' && !exclusive) {
      headers.set('content-type', 'application/xml')
      headers.set('content-md5', createHash('md5').update(body).digest('base64'))
    } else if (body && typeof body !== 'string') {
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
    const code = responseError.safeParse(parseXml(text)).data?.Error.Code
    if (response.status === 404 && missing && code === missing) return ''
    if (code === 'NoSuchBucket') throw new StorageError('bucket')
    if (response.status === 501 || code === 'NotImplemented') throw new StorageError('unsupported')
    if (response.status === 412) throw new StorageError('conflict')
    if (response.status === 401 || ['InvalidAccessKeyId', 'SignatureDoesNotMatch', 'InvalidSecurity'].includes(code ?? '')) {
      throw new ReviewError('auth_failed')
    }
    if (response.status === 403) throw new ReviewError('permission_denied')
    if (response.status === 429 || response.status >= 500) throw new ReviewError('transient', response.status === 429)
    throw new ReviewError('space_unavailable')
  }

  /** @returns 解析后的桶列表，调用方负责校验所需字段。 */
  async list(origin: string): Promise<unknown> {
    return parseXml(await this.request('GET', origin + '/'))
  }

  /** 仅允许桶主独占、未启用版本控制的桶。 */
  async verifyPrivate(url: string, ownerId?: string) {
    // 部分兼容端点没有桶管理接口。此时每次上传原件前另用随机探针验证匿名读被拒绝。
    let incomplete = false
    const read = async (field: string, missing?: string) => {
      try {
        return await this.request('GET', url + '?' + field, undefined, missing)
      } catch (error) {
        if (ownerId || !(error instanceof StorageError) || error.reason !== 'unsupported') throw error
        incomplete = true
        return undefined
      }
    }
    const grants = await read('acl')
    if (grants !== undefined) {
      const policy = acl.parse(parseXml(grants)).AccessControlPolicy
      if ((ownerId !== undefined && ownerId !== policy.Owner.ID)
        || policy.AccessControlList.Grant.some(({ Grantee, Permission }) =>
          Grantee.ID !== policy.Owner.ID || Grantee.URI !== undefined || Permission !== 'FULL_CONTROL')) {
        throw new ReviewError('permission_denied')
      }
    }
    if (await read('policy', 'NoSuchBucketPolicy')) throw new ReviewError('permission_denied')
    const versioning = await read('versioning')
    if (versioning !== undefined) {
      const result = z.object({ VersioningConfiguration: z.union([z.literal(''), z.object({ Status: z.string() })]) })
        .parse(parseXml(versioning))
      if (result.VersioningConfiguration !== '') throw new StorageError('bucket')
    }
    return incomplete
  }

  /** 只在配置时为中转前缀追加规则。 */
  async lifecycle(url: string, prefix: string, setup: boolean, ruleId = 'hua-temporary-media') {
    const target = url + '?lifecycle'
    const current = await this.request('GET', target, undefined, 'NoSuchLifecycleConfiguration')
    const rules = current ? lifecycle.parse(parseXml(current)).LifecycleConfiguration.Rule : []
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
  }

  /** @returns 上传后有效一小时的临时读取地址。 */
  async put(prefix: string, key: string, file: File | string, exclusive = false) {
    const url = prefix + objectKey(key)
    await this.request('PUT', url, file, undefined, exclusive)
    const signed = await new AwsV4Signer({ ...this.credentials, url: url + '?X-Amz-Expires=3600', signQuery: true, method: 'GET' }).sign()
    return signed.url.href
  }

  /** 用无敏感信息的对象检查匿名访问、签名下载和删除。 */
  async probe(prefix: string) {
    const key = 'check-' + randomUUID()
    const content = randomUUID()
    const signed = await this.put(prefix, key, content, true)
    const get = (url: string) => this.context.transport.request(url, {
      signal: this.context.signal, redirect: 'error', credentials: 'omit',
    })
    try {
      const anonymous = await get(prefix + key)
      await anonymous.body?.cancel()
      if (![401, 403, 404].includes(anonymous.status)) throw new ReviewError('permission_denied')
      const response = await get(signed)
      if (!response.ok || await response.text() !== content) throw new StorageError('read')
    } finally {
      try {
        const cleanup = new S3Client({ ...this.context, signal: AbortSignal.timeout(10_000) }, this.credentials)
        await cleanup.remove(prefix, key)
      } catch {
        throw new StorageError('delete')
      }
    }
  }

  /** 删除本次中转的对象，允许重复删除。 */
  async remove(prefix: string, key: string) {
    await this.request('DELETE', prefix + objectKey(key), undefined, 'NoSuchKey')
  }
}

function objectKey(key: string) {
  if (!/^[a-zA-Z0-9_-]{1,180}$/.test(key)) throw new ReviewError('source_unreachable')
  return key
}
