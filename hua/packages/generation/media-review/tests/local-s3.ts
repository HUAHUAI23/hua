/** 通过回环 HTTP 传输原始请求路径和签名域名，无需公网 DNS 和证书。 */
import { createServer, type IncomingMessage } from 'node:http'
import { once } from 'node:events'
import { AwsV4Signer } from 'aws4fetch'
import type { ReviewHost } from '../src/index.ts'

export const storageInput = {
  endpoint: 'https://objects.local:9000', bucket: 'pictures', region: 'test-region',
  accessKeyId: 'example-access-id', secretAccessKey: 'example-secret',
}

async function valid(request: IncomingMessage, url: URL) {
  const { region, accessKeyId, secretAccessKey } = storageInput
  const auth = request.headers.authorization
  const datetime = auth ? request.headers['x-amz-date'] : url.searchParams.get('X-Amz-Date')
  if (typeof datetime !== 'string') return false
  const headers = new Headers()
  for (const name of auth?.match(/SignedHeaders=([^,]+)/)?.[1]?.split(';') ?? []) {
    const value = request.headers[name]
    if (typeof value === 'string' && name !== 'host') headers.set(name, value)
  }
  const signature = url.searchParams.get('X-Amz-Signature')
  if (!auth) {
    if (url.searchParams.get('X-Amz-Expires') !== '3600') return false
    url.searchParams.delete('X-Amz-Signature')
  }
  const expected = await new AwsV4Signer({
    method: request.method!, service: 's3', url: url.href, signQuery: !auth, datetime,
    region, accessKeyId, secretAccessKey, headers,
  }).sign()
  return auth ? expected.headers.get('authorization') === auth : expected.url.searchParams.get('X-Amz-Signature') === signature
}

/** @returns 本机 S3 服务、故障开关与停止函数。 */
export async function localS3(host: ReviewHost) {
  const objects = new Map<string, string>([['user-file', 'untouched']])
  const calls: string[] = []
  const state = { error: '', reads: 0 }
  const server = createServer((req, res) => {
    const fail = (status: number, code: string) => {
      res.statusCode = status
      return res.end('<Error><Code>' + code + '</Code><Message>' + storageInput.secretAccessKey + '</Message></Error>')
    }
    async function respond() {
      const url = new URL(req.url!, 'https://' + String(req.headers['x-original-host']))
      const key = url.host + url.pathname
      calls.push(req.method! + ' ' + key)
      let body = ''
      req.setEncoding('utf8')
      for await (const chunk of req) body += String(chunk)
      const query = url.searchParams
      if (!req.headers.authorization && !query.has('X-Amz-Signature')) {
        if (state.error === 'public') return res.end(objects.get(key))
        return fail(403, 'AccessDenied')
      }
      if (!await valid(req, url)) return fail(403, 'SignatureDoesNotMatch')
      if (state.error === 'bucket') return fail(404, 'NoSuchBucket')
      if (state.error === 'permission') return fail(403, 'AccessDenied')
      if (query.has('acl')) {
        if (state.error === 'wrong-endpoint') return res.end('<html>Not an S3 service</html>')
        if (state.error === 'unsupported') return fail(501, 'NotImplemented')
        return res.end('<AccessControlPolicy><Owner><ID>me</ID></Owner><AccessControlList><Grant><Grantee><ID>me</ID></Grantee>'
          + '<Permission>FULL_CONTROL</Permission></Grant>'
          + (state.error === 'public-acl'
            ? '<Grant><Grantee><URI>http://acs.amazonaws.com/groups/global/AllUsers</URI></Grantee><Permission>READ</Permission></Grant>' : '')
          + '</AccessControlList></AccessControlPolicy>')
      }
      if (query.has('policy')) return fail(404, 'NoSuchBucketPolicy')
      if (query.has('versioning')) return res.end(state.error === 'versioning'
        ? '<VersioningConfiguration><Status>Enabled</Status></VersioningConfiguration>' : '<VersioningConfiguration/>')
      if (query.has('lifecycle')) {
        if (req.method === 'GET') return fail(404, 'NoSuchLifecycleConfiguration')
        if (state.error === 'lifecycle') return fail(403, 'AccessDenied')
        return res.end()
      }
      if (req.method === 'PUT') {
        if (req.headers['if-none-match'] !== '*' || state.error === 'conflict') return fail(412, 'PreconditionFailed')
        objects.set(key, body)
        return res.end()
      }
      if (req.method === 'DELETE') {
        if (state.error === 'delete') return fail(403, 'AccessDenied')
        objects.delete(key)
        return res.end()
      }
      if (req.headers.authorization || state.error === 'read') return fail(403, 'AccessDenied')
      state.reads++
      return res.end(objects.get(key))
    }
    void respond().catch(() => fail(500, 'TestServerError'))
  })
  server.listen(0, '127.0.0.1')
  await once(server, 'listening')
  const address = server.address()
  if (!address || typeof address === 'string') throw new Error('No port')
  host.transport = {
    request: (input, init) => {
      const url = new URL(input instanceof Request ? input.url : input)
      const headers = new Headers(init?.headers)
      headers.set('x-original-host', url.host)
      return fetch('http://127.0.0.1:' + String(address.port) + url.pathname + url.search, { ...init, headers })
    },
  }
  return { objects, state, calls, close: () => { server.close(); server.closeAllConnections() } }
}
