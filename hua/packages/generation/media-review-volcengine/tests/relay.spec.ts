import { ReadableStream } from 'node:stream/web'
import { expect, it } from 'vitest'
import { newConnectionId, newMediaObjectId } from '@hua/ids'
import type { MediaRelay, ReviewOperation } from '@hua/media-review'
import { createS3Relay } from '../src/relay.ts'

function file(): Parameters<MediaRelay['put']>[2] {
  return {
    object: {
      id: newMediaObjectId(), mime: 'video/mp4', status: 'ready', bytes: 2, sha256: 'a'.repeat(64),
      width: 1280, height: 720, durationMs: 3000, fps: 25, hasAudio: false, purpose: 'upload', sourceKind: 'stream',
    },
    range: { start: 0, end: 1 },
    stream: new ReadableStream({ start(controller) { controller.enqueue(Uint8Array.of(3, 4)); controller.close() } }),
  }
}

const missing = (code: string) => new Response('<Error><Code>' + code + '</Code></Error>', { status: 404 })
function storage() {
  const settings = {
    accessKeyId: 'AKLTtest001', secretAccessKey: 'private-test', region: 'cn-beijing', projectName: 'default',
    bucket: 'auto', bucketConsent: 'deny',
  }
  const calls: Request[] = []
  const state = { bucket: '', acl: 'owner', policy: '', lifecycle: '', versioning: '', fail: false }
  const ctx: ReviewOperation = {
    settings, signal: new AbortController().signal, space: 'cn-beijing/default/group-1',
    connection: { id: newConnectionId(), format: 'volcengine-ark', upstream: 'official', baseUrl: 'https://ark.cn-beijing.volces.com' },
    transport: { async request(input, init) {
      const request = new Request(input, init)
      const url = new URL(request.url)
      calls.push(request)
      if (state.fail) throw new Error(settings.secretAccessKey + String(request.headers.get('Authorization')))
      if (url.pathname !== '/') return new Response()
      if (url.searchParams.has('acl')) return new Response(
        '<AccessControlPolicy><Owner><ID>owner</ID></Owner><AccessControlList><Grant><Grantee><ID>'
        + state.acl + '</ID></Grantee><Permission>FULL_CONTROL</Permission></Grant></AccessControlList></AccessControlPolicy>')
      if (url.searchParams.has('policy')) return state.policy ? new Response(state.policy) : missing('NoSuchBucketPolicy')
      if (url.searchParams.has('versioning')) return new Response('<VersioningConfiguration>' + state.versioning + '</VersioningConfiguration>')
      if (url.searchParams.has('lifecycle')) {
        if (request.method === 'GET') return state.lifecycle ? new Response(state.lifecycle) : missing('NoSuchLifecycleConfiguration')
        state.lifecycle = await request.text()
        return new Response()
      }
      if (request.method === 'PUT') {
        state.bucket = url.hostname.split('.')[0]!
        return new Response()
      }
      const buckets = state.bucket ? '<Bucket><Name>' + state.bucket + '</Name></Bucket>' : ''
      return new Response('<ListAllMyBucketsResult><Owner><ID>owner</ID></Owner><Buckets>' + buckets + '</Buckets></ListAllMyBucketsResult>')
    } },
  }
  return { ctx, state, calls, settings }
}

it('requires fee confirmation, creates once, signs a one-hour GET and deletes the original', async () => {
  const { ctx, state, calls, settings } = storage()
  const relay = createS3Relay()
  await expect(relay.setup(ctx)).rejects.toMatchObject({ failure: 'permission_denied' })
  expect(calls.every(call => call.method === 'GET')).toBe(true)
  settings.bucketConsent = 'confirm'
  await Promise.all([relay.setup(ctx), relay.setup(ctx)])
  expect(calls.filter(call => call.method === 'PUT')).toHaveLength(2)
  expect(state.lifecycle).toContain('<Days>1</Days>')
  expect(state.lifecycle).toContain('<Prefix>hua-relay/')
  const url = new URL(await relay.put(ctx, 'test-file', file()))
  expect(url.host).toBe(state.bucket + '.tos-s3-cn-beijing.volces.com')
  expect(url.searchParams.get('X-Amz-Expires')).toBe('3600')
  expect(url.searchParams.get('X-Amz-Signature')).toMatch(/^[a-f0-9]{64}$/)
  expect(url.href).not.toContain(settings.secretAccessKey)
  const last = calls.at(-1)!
  expect(last.headers.get('content-type')).toBe('video/mp4')
  expect([...await last.bytes()]).toEqual([3, 4])
  await relay.remove(ctx, 'test-file')
  expect(calls.at(-1)?.method).toBe('DELETE')
  expect(calls.at(-1)?.url).toBe(url.origin + url.pathname)
  expect(calls.every(call => call.headers.get('Authorization')?.startsWith('AWS4-HMAC-SHA256 '))).toBe(true)
})

it('retains other lifecycle rules and denies nonprivate or versioned destinations and missing named buckets', async () => {
  const { ctx, state, calls, settings } = storage()
  const relay = createS3Relay('objects.example.org')
  settings.bucket = 'existing'
  settings.bucketConsent = 'confirm'
  await expect(relay.setup(ctx)).rejects.toThrow()
  state.bucket = 'existing'
  const rule = '<Rule><ID>user</ID><Status>Enabled</Status><Expiration><Days>31</Days></Expiration></Rule>'
  state.lifecycle = '<LifecycleConfiguration>' + rule + '</LifecycleConfiguration>'
  await relay.setup(ctx)
  expect(state.lifecycle).toContain(rule)
  expect(calls.at(-1)?.url).toContain('existing.objects.example.org')
  state.acl = 'someone-else'
  await expect(relay.put(ctx, 'test', file())).rejects.toMatchObject({ failure: 'permission_denied' })
  state.acl = 'owner'
  state.policy = '{"Statement":[]}'
  await expect(relay.setup(ctx)).rejects.toMatchObject({ failure: 'permission_denied' })
  state.policy = ''
  state.versioning = '<Status>Enabled</Status>'
  await expect(relay.setup(ctx)).rejects.toMatchObject({ failure: 'space_unavailable' })
  state.versioning = ''
  state.lifecycle = state.lifecycle.replace('<Days>1</Days>', '<Days>8</Days>')
  await expect(relay.setup(ctx)).rejects.toMatchObject({ failure: 'space_unavailable' })
  expect(calls.filter(call => call.method === 'PUT')).toHaveLength(1)
  state.fail = true
  await expect(relay.remove(ctx, 'test')).rejects.toMatchObject({ failure: 'source_unreachable' })
})
