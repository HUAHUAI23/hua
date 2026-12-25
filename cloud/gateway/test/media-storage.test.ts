import { afterEach, beforeEach, expect, it } from 'bun:test'
import { createHash } from 'node:crypto'
import { AwsV4Signer } from 'aws4fetch'
import { S3TemporaryStorage } from '../src/media/storage.ts'
import { startObjectStore } from './object-store.ts'

const mime = 'image/png'
const content = new TextEncoder().encode('0123456789')
/** Same size as `content`, different bytes. */
const changed = new TextEncoder().encode('9876543210')
const terms = {
  key: 'gateway/account/task/upload/first', mime, bytes: content.byteLength, ttlSeconds: 60,
  sha256: createHash('sha256').update(content).digest('hex'),
}
let store: ReturnType<typeof startObjectStore>
beforeEach(() => { store = startObjectStore(500) })
afterEach(() => store.stop())

it('signs like the published S3 example', async () => {
  const { url } = await new AwsV4Signer({
    url: 'https://examplebucket.s3.amazonaws.com/test.txt?X-Amz-Expires=86400', service: 's3', region: 'us-east-1',
    accessKeyId: 'AKIAIOSFODNN7EXAMPLE', secretAccessKey: 'wJalrXUtnFEMI/K7MDENG/bPxRfiCYEXAMPLEKEY',
    datetime: '20130524T000000Z', signQuery: true, allHeaders: true,
  }).sign()
  expect(url.searchParams.get('X-Amz-Signature')).toBe('aeeed9bbccd4d02ee5c0109b86d86835f995330da4c265957d157751f604d404')
})

it('limits an upload URL to one object, type, size, checksum and lifetime', async () => {
  const url = await store.storage.signUpload(terms)
  expect(url).toStartWith('https://upload.example.test/temporary/gateway/account/task/upload/first?')
  expect(new URL(url).searchParams.get('X-Amz-SignedHeaders')).toBe('content-length;content-type;host')
  expect(url).not.toContain('test-secret')

  expect(await store.put(url.replace('/first', '/second'), content, mime)).toBe(403)
  expect(await store.put(url, content, 'image/jpeg')).toBe(403)
  expect(await store.put(url, content.slice(1), mime)).toBe(403)
  expect(await store.put(url, changed, mime)).toBe(400)
  const other = new URL(url)
  other.searchParams.set('x-amz-checksum-sha256', createHash('sha256').update(changed).digest('base64'))
  expect(await store.put(other.href, changed, mime)).toBe(403)
  store.state.now = () => Date.now() + 61_000
  expect(await store.put(url, content, mime)).toBe(403)
  expect(store.objects.size).toBe(0)

  store.state.now = () => Date.now()
  expect(await store.put(url, content, mime)).toBe(200)
  expect([...store.objects.keys()]).toEqual([terms.key])
})

it('limits a signed GET to one private input and denies writes and expired reads', async () => {
  const key = 'gateway/account/task/input/clip'
  await store.storage.write(key, content, 'video/mp4')
  const url = await store.storage.signDownload(key, 60)
  expect(await store.put(url, changed, 'video/mp4')).toBe(403)
  expect((await store.get(url.replace('/input/', '/upload/'))).status).toBe(403)
  expect(await (await store.get(url)).bytes()).toEqual(content)
  store.state.now = () => Date.now() + 61_000
  expect((await store.get(url)).status).toBe(403)
})

it('reads a bounded prefix, separates a missing object from an outage and requires HTTPS for clients', async () => {
  await store.storage.write('first', content, mime)
  expect(Buffer.from(await store.storage.read('first', 4) ?? []).toString()).toBe('0123')
  expect(Buffer.from(await store.storage.read('first', 100) ?? []).toString()).toBe('0123456789')
  expect(await store.storage.read('missing', 4)).toBeUndefined()
  store.state.down = true
  await expect(store.storage.read('first', 4)).rejects.toThrow()
  await expect(store.storage.write('first', content, mime)).rejects.toThrow()
  expect(() => new S3TemporaryStorage({
    endpoint: 'http://127.0.0.1', publicUrl: 'http://upload.example.test', bucket: 'temporary', region: 'test',
    accessKeyId: 'test', secretAccessKey: 'test', virtualHostedStyle: false, timeoutMs: 1,
  })).toThrow('HTTPS')
})
