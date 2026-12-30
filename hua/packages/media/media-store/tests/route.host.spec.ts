import { randomBytes } from 'node:crypto'
import { truncate, unlink, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import * as Connection from '@deepseek-ai/dsh-client-connection'
import * as Desktop from '@deepseek-ai/dsh-host-authentication-desktop'
import WebServer from '@deepseek-ai/dsh-host-webserver'
import type { Ffmpeg } from '@hua/ffmpeg'
import { newMediaObjectId } from '@hua/ids'
import { createTestEnvironment } from '@hua/test-support'
import sharp from 'sharp'
import { HarnessError } from '@deepseek-ai/dsh-error'
import { expect, it, onTestFinished, vi } from 'vitest'
import { VIDEO_REV } from '@hua/media-derive'
import { forwardWebRequest } from '../../../../../apps/desktop/src/web-document.ts'
import * as Media from '../src/index.ts'
import { mediaRoute } from '../src/route.ts'
import { Store } from '../src/store.ts'

async function fixture(video = false) {
  const env = await createTestEnvironment()
  const ctx = new Context()
  vi.stubEnv('HUA_HOME', env.home)
  onTestFinished(async () => {
    vi.unstubAllEnvs()
    await ctx.fiber.dispose()
    await env.cleanup()
  })
  const secret = randomBytes(32).toString('base64url')
  await ctx.plugin(WebServer, { host: '127.0.0.1', port: 0 })
  await ctx.plugin(Connection).await()
  await ctx.plugin(Desktop, { readSecret: () => secret }).await()
  ctx.provide('huaDb', env.database)
  const run = vi.fn<Ffmpeg['run']>()
  ctx.provide('ffmpeg', {
    resolve: vi.fn(),
    run,
    async probe() {
      return { format: { duration: '1', format_name: 'mp4' }, streams: [{ codec_type: 'video', width: 40, height: 30 }] }
    },
  })
  await ctx.plugin(Media, {}).await()
  const data = video ? Buffer.from('0000ftypmp42abcdefghij')
    : await sharp({ create: { width: 40, height: 30, channels: 3, background: 'pink' } }).png().toBuffer()
  const file = join(env.home, 'upload')
  await writeFile(file, data)
  const object = await ctx.mediaStore.importFile(file, { purpose: 'upload' })
  const origin = ctx.webServer.getOrigin()
  const cookie = 'dsh-desktop-session=' + secret
  const path = ctx.mediaStore.urlFor(object.id)
  const get = (headers: Record<string, string> = {}, method = 'GET', target = path) =>
    fetch(origin + target, { method, headers: { cookie, ...headers } })
  return { ctx, data, object, origin, path, cookie, get, file, run }
}

it('forwards a Desktop video range through Host source checks and private Cookie authentication', async () => {
  const { ctx, data, origin, path, cookie, get } = await fixture(true)
  const request = new Request('dsh-app://app' + path, { headers: { range: 'bytes=4-11' } })
  const result = await forwardWebRequest(request, origin, cookie)
  expect(result.status).toBe(206)
  expect(result.headers.get('content-type')).toBe('video/mp4')
  expect(result.headers.get('content-range')).toBe(`bytes 4-11/${data.length}`)
  expect(result.headers.get('content-length')).toBe('8')
  expect(Buffer.from(await result.arrayBuffer())).toEqual(data.subarray(4, 12))
  expect((await fetch(origin + path)).status).toBe(401)
  expect((await get({ cookie: 'invalid' })).status).toBe(401)
  expect((await get({ origin: 'https://untrusted.example' })).status).toBe(403)
  expect(mediaRoute('192.0.2.1', ctx.mediaStore, ctx.mediaDerive).auth).toBe('deny')
  expect(mediaRoute('::1', ctx.mediaStore, ctx.mediaDerive).auth).toBe('required')
})

it('streams one inclusive range, validates strong If-Range and omits HEAD bodies', async () => {
  const { data, get, object } = await fixture()
  const full = await get()
  const tag = '"sha256-' + object.sha256 + '"'
  expect(full.status).toBe(200)
  expect(full.headers.get('etag')).toBe(tag)
  expect(full.headers.get('accept-ranges')).toBe('bytes')
  expect(full.headers.get('cache-control')).toContain('immutable')
  expect(Buffer.from(await full.arrayBuffer())).toEqual(data)
  for (const [range, start, end] of [
    ['bytes=2-6', 2, 6], ['bytes=9-', 9, data.length - 1], ['bytes=-8', data.length - 8, data.length - 1],
    ['bytes=1-999999', 1, data.length - 1], ['bytes=-99999', 0, data.length - 1],
  ] as const) {
    const response = await get({ range, 'if-range': tag })
    expect(response.status).toBe(206)
    expect(response.headers.get('content-range')).toBe(`bytes ${start}-${end}/${data.length}`)
    expect(response.headers.get('content-length')).toBe(String(end - start + 1))
    expect(Buffer.from(await response.arrayBuffer())).toEqual(data.subarray(start, end + 1))
    const head = await get({ range }, 'HEAD')
    expect(head.status).toBe(206)
    expect(head.body).toBeNull()
    for (const name of ['content-length', 'content-range', 'content-type', 'etag']) {
      expect(head.headers.get(name)).toBe(response.headers.get(name))
    }
  }
  for (const validator of ['"stale"', 'W/' + tag]) {
    const fallback = await get({ range: 'bytes=4-5', 'if-range': validator })
    expect(fallback.status).toBe(200)
    expect(Buffer.from(await fallback.arrayBuffer())).toEqual(data)
  }
  for (const method of ['GET', 'HEAD']) {
    for (const value of [tag, '*', '"stale", W/' + tag]) {
      const cached = await get({ 'if-none-match': value, range: 'bytes=0-1' }, method)
      expect(cached.status).toBe(304)
      expect(cached.body).toBeNull()
      expect(cached.headers.get('etag')).toBe(tag)
    }
    for (const range of ['bytes=-0', 'bytes=-', 'bytes=7-2', 'bytes=0-1,3-6', 'bytes=1.2-4', 'items=4-5', `bytes=${data.length}-`]) {
      const rejected = await get({ range }, method)
      expect(rejected.status).toBe(416)
      expect(rejected.headers.get('content-range')).toBe(`bytes */${data.length}`)
      expect(await rejected.text()).toBe('')
    }
  }
  const post = await get({}, 'POST')
  expect(post.status).toBe(405)
  expect(post.headers.get('allow')).toBe('GET, HEAD')
})

it('serves only known IDs and revisions with separate thumbnail cache validators', async () => {
  const { ctx, path, object, get } = await fixture()
  const url = ctx.mediaStore.urlFor(object.id, 'thumb')
  const response = await get({}, 'GET', url)
  expect(response.headers.get('content-type')).toBe('image/webp')
  const tag = '"sha256-' + object.sha256 + '-thumb-v1"'
  expect(response.headers.get('etag')).toBe(tag)
  expect(response.headers.get('cache-control')).toContain('immutable')
  const image = Buffer.from(await response.arrayBuffer())
  expect((await sharp(image).metadata()).format).toBe('webp')
  const part = await get({ range: 'bytes=2-4' }, 'GET', url)
  expect(part.status).toBe(206)
  expect(Buffer.from(await part.arrayBuffer())).toEqual(image.subarray(2, 5))
  const legacy = await get({ 'if-none-match': tag }, 'GET', path + '?v=thumb')
  expect(legacy.status).toBe(304)
  expect(legacy.headers.get('cache-control')).toBe('private, no-cache')
  for (const target of ['/hua/media/..%2F..%2Fhua.db', '/hua/media/%2e%2e%5Csecret', '/hua/media/' + newMediaObjectId(),
    path + '/file', path + '%00.png', path + '?v=../file', path + '?rev=1', path + '?v=poster', path + '?v=tail_frame', path + '?v=frames',
    url + '&rev=1', path + '?v=thumb&rev=2', path + '?path=../hua.db']) {
    expect((await get({}, 'GET', target)).status, target).toBe(404)
  }
  await unlink(ctx.mediaStore.pathFor(object.id))
  expect((await get()).status).toBe(404)
  expect((await get({}, 'HEAD', url)).status).toBe(404)
})

it('serves the poster, tail frame and thumbnail of a video from shared, cached derivations', async () => {
  const { ctx, object, get, origin, cookie, run, path } = await fixture(true)
  const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: 'red' } }).png().toBuffer()
  run.mockImplementation(async args => {
    const output = args.at(-1)
    if (output === undefined) throw new Error('Missing output')
    if (output === '-') return 'frame:0    pts:0       pts_time:0\nlavfi.signalstats.YAVG=255\n'
    await writeFile(output, output.endsWith('.gray') ? Buffer.alloc(128 * 128, 128) : png)
    return ''
  })
  const probe = vi.spyOn(ctx.ffmpeg, 'probe').mockResolvedValue({ format: { start_time: '0' }, streams: [{ duration: '1' }] })
  onTestFinished(() => { probe.mockRestore() })
  for (const variant of ['poster', 'tail_frame', 'thumb'] as const) {
    const url = ctx.mediaStore.urlFor(object.id, variant)
    run.mockClear()
    const responses = await Promise.all([get({}, 'GET', url), get({}, 'GET', url), forwardWebRequest(new Request('dsh-app://app' + url), origin, cookie)])
    for (const response of responses) {
      expect(response.status, variant).toBe(200)
      expect(response.headers.get('content-type')).toBe(variant === 'thumb' ? 'image/webp' : 'image/png')
      expect(response.headers.get('x-content-type-options')).toBe('nosniff')
      expect(response.headers.get('cache-control')).toBe(variant === 'thumb' ? 'private, max-age=31536000, immutable' : 'private, no-cache')
      const bytes = Buffer.from(await response.arrayBuffer())
      expect(response.headers.get('content-length')).toBe(String(bytes.length))
      if (variant === 'thumb') expect(await sharp(bytes).metadata()).toMatchObject({ format: 'webp', width: 40, height: 30 })
      else expect(bytes).toEqual(png)
    }
    // A search and a decode for each still; the thumbnail scales the poster it finds in the cache.
    expect(run, variant).toHaveBeenCalledTimes(variant === 'thumb' ? 0 : 2)
    const etag = responses[0].headers.get('etag')!
    expect(etag).toMatch(new RegExp(`^"sha256-${object.sha256}-${variant}-v\\d+"$`))
    expect((await get({ 'if-none-match': etag }, 'GET', url)).status).toBe(304)
    expect((await get({ cookie: 'invalid' }, 'GET', url)).status).toBe(401)
  }
  const pinned = await get({}, 'GET', `${path}?v=poster&rev=${VIDEO_REV}`)
  expect(pinned.headers.get('cache-control')).toContain('immutable')
  await pinned.arrayBuffer()
  expect((await get({}, 'GET', path + '?v=poster&rev=0')).status).toBe(404)
})

it('recovers a failed tail sample independently of a cached cover and keeps FFmpeg staging paths short', async () => {
  const { ctx, object, get, run } = await fixture(true)
  const png = await sharp({ create: { width: 40, height: 30, channels: 3, background: 'red' } }).png().toBuffer()
  const probe = vi.spyOn(ctx.ffmpeg, 'probe').mockResolvedValue({ format: {}, streams: [{ duration: '1' }] })
  onTestFinished(() => { probe.mockRestore() })
  const samples: string[] = []
  run.mockImplementation(async args => {
    const output = args.at(-1)
    if (!output) throw new Error('Missing output')
    if (output === '-') return 'frame:0    pts:0       pts_time:0\nlavfi.signalstats.YAVG=255\n'
    if (output.endsWith('.gray')) {
      samples.push(output)
      if (samples.length === 1) throw new HarnessError('FFmpeg failed', 'HUA_FFMPEG_FAILED')
      await writeFile(output, Buffer.alloc(128 * 128, 128))
    } else {
      await writeFile(output, png)
    }
    return ''
  })
  const cover = ctx.mediaStore.urlFor(object.id, 'poster')
  expect((await get({}, 'GET', cover)).status).toBe(200)
  const tail = ctx.mediaStore.urlFor(object.id, 'tail_frame')
  const response = await get({}, 'GET', tail)
  expect(response.status).toBe(200)
  expect(Buffer.from(await response.arrayBuffer())).toEqual(png)
  expect(new Set(samples).size).toBe(2)
  for (const path of samples) expect(path).not.toContain('tail_frame-')
  run.mockClear()
  expect((await get({}, 'GET', cover)).status).toBe(200)
  expect((await get({}, 'GET', tail)).status).toBe(200)
  expect(run).not.toHaveBeenCalled()
})

it('tells a missing FFmpeg from an undecodable video and keeps the original playable', async () => {
  const { ctx, data, object, get, run } = await fixture(true)
  for (const [error, status, code] of [
    [new HarnessError('FFmpeg unavailable', 'HUA_FFMPEG_UNAVAILABLE'), 503, 'HUA_MEDIA_UNAVAILABLE'],
    [new HarnessError('FFmpeg failed', 'HUA_FFMPEG_FAILED'), 500, 'HUA_MEDIA_DERIVE_FAILED'],
  ] as const) {
    run.mockRejectedValue(error)
    for (const variant of ['poster', 'thumb'] as const) {
      const response = await get({}, 'GET', ctx.mediaStore.urlFor(object.id, variant))
      expect(response.status).toBe(status)
      expect(response.headers.get('cache-control')).toBe('no-store')
      expect(await response.json()).toEqual({ code })
    }
    const original = await get({ range: 'bytes=4-' })
    expect(original.status).toBe(206)
    expect(Buffer.from(await original.arrayBuffer())).toEqual(data.subarray(4))
  }
})

it('aborts the bounded original read when the HTTP client stops consuming a range', async () => {
  const { ctx, get, file } = await fixture(true)
  // The response must exceed the socket buffers so the server is still reading on disconnect.
  await truncate(file, 16 * 1024 * 1024)
  const large = await ctx.mediaStore.importFile(file, { purpose: 'upload' })
  const open = vi.spyOn(Store.prototype, 'open')
  onTestFinished(() => { open.mockRestore() })
  const response = await get({ range: 'bytes=32-' }, 'GET', ctx.mediaStore.urlFor(large.id))
  expect(response.status).toBe(206)
  expect(open).toHaveBeenCalledWith(large.id, { start: 32, end: large.bytes - 1 }, expect.any(AbortSignal))
  await response.body?.cancel()
  await vi.waitFor(() => { expect(open.mock.calls[0]?.[2]?.aborted).toBe(true) })
})
