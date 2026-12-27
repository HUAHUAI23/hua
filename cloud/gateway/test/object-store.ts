import { createHash } from 'node:crypto'
import { AwsV4Signer } from 'aws4fetch'
import { S3TemporaryStorage } from '../src/media/storage.ts'

const credentials = { region: 'test', accessKeyId: 'test', secretAccessKey: 'test-secret' }
const publicUrl = 'https://upload.example.test/temporary'

function denied(status: number, code: string) {
  return new Response(`<Error><Code>${code}</Code><Message>${code}</Message></Error>`, { status })
}

/** Local S3 endpoint with one path-style bucket. It checks presigned requests the way S3 does. */
export function startObjectStore(timeoutMs = 5_000) {
  const objects = new Map<string, Uint8Array<ArrayBuffer>>()
  const state = {
    now: () => Date.now(),
    /** Some compatible stores ignore the signed checksum. */
    checksums: true,
    down: false,
    reads: 0,
    /** Keys whose DELETE fails. */
    stuck: new Set<string>(),
    /** A DELETE of these keys takes effect only once the promise resolves. */
    held: new Map<string, Promise<void>>(),
    /** Keys of every DELETE received. */
    deletes: [] as string[],
  }

  async function checkSignature(request: Request, url: URL) {
    const query = url.searchParams
    const signature = query.get('X-Amz-Signature')
    const datetime = query.get('X-Amz-Date') ?? ''
    query.delete('X-Amz-Signature')
    const headers = new Headers()
    for (const name of (query.get('X-Amz-SignedHeaders') ?? '').split(';')) {
      if (name !== 'host') headers.set(name, request.headers.get(name) ?? '')
    }
    const expected = await new AwsV4Signer({
      method: request.method, url: `${new URL(publicUrl).origin}${url.pathname}?${query}`, headers,
      ...credentials, service: 's3', datetime, signQuery: true, allHeaders: true,
    }).sign()
    if (signature !== expected.url.searchParams.get('X-Amz-Signature')) return denied(403, 'SignatureDoesNotMatch')
    const issued = Date.parse(datetime.replace(/^(\d{4})(\d\d)(\d\dT\d\d)(\d\d)/, '$1-$2-$3:$4:'))
    if (state.now() >= issued + Number(query.get('X-Amz-Expires')) * 1000) return denied(403, 'AccessDenied')
    return undefined
  }

  const server = Bun.serve({
    port: 0, hostname: '127.0.0.1',
    async fetch(request) {
      if (state.down) return denied(500, 'InternalError')
      const url = new URL(request.url)
      const key = url.pathname.replace('/temporary/', '')
      const presigned = url.searchParams.has('X-Amz-Signature')
      if (!presigned && !request.headers.get('Authorization')?.startsWith('AWS4-HMAC-SHA256 ')) return denied(403, 'AccessDenied')
      if (presigned) {
        const failure = await checkSignature(request, url)
        if (failure) return failure
      }
      if (request.method === 'PUT') {
        const body = await request.bytes()
        if (presigned && state.checksums) {
          const checksum = createHash('sha256').update(body).digest('base64')
          if (url.searchParams.get('x-amz-checksum-sha256') !== checksum) return denied(400, 'BadDigest')
        }
        objects.set(key, body)
        return new Response(null, { headers: { ETag: '"test"' } })
      }
      if (request.method === 'DELETE') {
        state.deletes.push(key)
        await state.held.get(key)
        if (state.stuck.has(key)) return denied(500, 'InternalError')
        objects.delete(key)
        return new Response(null, { status: 204 })
      }
      state.reads++
      const object = objects.get(key)
      if (!object) return denied(404, 'NoSuchKey')
      const range = request.headers.get('Range')?.match(/^bytes=(\d+)-(\d+)$/)
      return range
        ? new Response(object.slice(Number(range[1]), Number(range[2]) + 1), { status: 206 })
        : new Response(object)
    },
  })
  return {
    objects, state,
    /** `HUA_CLOUD_TEMP_BUCKET` fields that reach this endpoint from another process. */
    bucket: {
      endpoint: server.url.origin, public_url: publicUrl, bucket: 'temporary', region: credentials.region,
      access_key_id: credentials.accessKeyId, secret_access_key: credentials.secretAccessKey,
    },
    storage: new S3TemporaryStorage({
      ...credentials, endpoint: server.url.origin, publicUrl, bucket: 'temporary', virtualHostedStyle: false, timeoutMs,
    }),
    get(url: string) {
      const target = new URL(url)
      return fetch(server.url.origin + target.pathname + target.search, { redirect: 'error' })
    },
    /** Upload like the desktop client, which sets only Content-Type itself. */
    async put(url: string, body: Uint8Array<ArrayBuffer>, mime: string) {
      const target = new URL(url)
      const response = await fetch(server.url.origin + target.pathname + target.search, {
        method: 'PUT', headers: { 'Content-Type': mime }, body: new Blob([body]), redirect: 'error',
      })
      await response.arrayBuffer()
      return response.status
    },
    stop: () => server.stop(true),
  }
}
