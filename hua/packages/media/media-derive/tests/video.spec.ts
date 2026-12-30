import { existsSync } from 'node:fs'
import { readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { managed } from '../../ffmpeg/tests/managed.ts'
import * as FFmpeg from '@hua/ffmpeg'
import { createTestEnvironment } from '@hua/test-support'
import sharp from 'sharp'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import { Config, MEDIA_MIGRATIONS } from '../../media-store/src/index.ts'
import { Derivatives } from '../../media-store/src/derive.ts'
import { Store } from '../../media-store/src/store.ts'

const upload = { purpose: 'upload' } as const
const failed = { code: 'HUA_MEDIA_DERIVE_FAILED' }

async function fixture(config: Partial<Config> = {}) {
  const env = await createTestEnvironment()
  const { home, database } = env
  database.registerMigrations('media', MEDIA_MIGRATIONS)
  database.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
  const store = new Store(database, home, Config(config))
  const event = vi.fn()
  const service = new Derivatives(store, event)
  onTestFinished(async () => {
    await service.dispose()
    await env.cleanup()
  })
  return { home, store, event, service, database }
}

async function synthetic(config: Partial<Config> = {}) {
  const fixtureData = await fixture(config)
  const { home, store } = fixtureData
  const bytes = await sharp({ create: { width: 64, height: 32, channels: 3, background: 'green' } }).png().toBuffer()
  const run = vi.fn<FFmpeg.Ffmpeg['run']>(async args => {
    const path = args.at(-1)
    if (!path) throw new Error('Missing output')
    if (path === '-') return 'frame:0    pts:0       pts_time:0\nlavfi.signalstats.YAVG=255\n'
    await writeFile(path, bytes)
    return ''
  })
  store.ffmpeg = {
    async probe() {
      return { format: { format_name: 'mp4', duration: '2' }, streams: [{ codec_type: 'video', width: 64, height: 32 }] }
    },
    run,
  }
  const file = join(home, 'sample.mp4')
  await writeFile(file, '0000ftypmp42')
  const { id, sha256 } = await store.importFile(file, upload)
  return { ...fixtureData, id, run, folder: join(home, 'media-derived', sha256) }
}

it('shares normalized requests, isolates subscribers and repairs a damaged batch on restart', async () => {
  const { service, store, id, run, event, folder, database } = await synthetic()
  const controller = new AbortController()
  const request = { kind: 'frames', timesMs: [0, 1000] } as const
  const cancelled = service.derive(id, request, controller.signal)
  const other = service.derive(id, { kind: 'frames', intervalMs: 1000 })
  controller.abort()
  await expect(cancelled).rejects.toMatchObject(failed)
  const result = await other
  expect(result.frames.map(frame => frame.timeMs)).toEqual([0, 1000])
  expect(await service.derive(id, request)).toEqual(result)
  expect(run).toHaveBeenCalledTimes(2)
  expect(event).toHaveBeenCalledOnce()
  const [name] = await readdir(folder)
  if (!name) throw new Error('Missing output directory')
  await writeFile(join(folder, name, '1.png'), 'damaged')
  const restart = new Derivatives(store, event)
  await restart.recover()
  expect(await restart.derive(id, request)).toEqual(result)
  expect(run).toHaveBeenCalledTimes(4)
  database.transaction(tx => tx.run("UPDATE media_derivations SET status='running'"))
  await restart.recover()
  expect(run).toHaveBeenCalledTimes(6)
  expect(restart.get(result.id)).toMatchObject({ kind: 'frames', status: 'ready', outputSha256: result.sha256 })
  expect(database.read(db => db.all('SELECT * FROM media_derivations'))).toHaveLength(1)
})

it('isolates damaged persisted times and restores them on an explicit retry', async () => {
  const { service, id, database, run } = await synthetic()
  const request = { kind: 'frames', timesMs: [500] } as const
  const original = await service.derive(id, request)
  for (const times of ['[900]', '{']) {
    database.transaction(tx => tx.run('UPDATE media_derivations SET times_ms=?', [times]))
    run.mockClear()
    await service.recover()
    expect(run).not.toHaveBeenCalled()
    expect(service.get(original.id)).toMatchObject({ status: 'failed', outputSha256: null })
    expect(await service.derive(id, request)).toEqual(original)
    await service.recover()
    expect(service.get(original.id)).toMatchObject({ status: 'ready' })
    expect(run).toHaveBeenCalledOnce()
  }
})

it('rejects a batch larger than the total PNG byte budget without publishing a prefix', async () => {
  const { service, id, folder } = await synthetic({ maxFrameBytes: 1 })
  await expect(service.derive(id, { kind: 'frames', timesMs: [0, 500] })).rejects.toMatchObject(failed)
  expect(await readdir(folder)).toEqual([])
})

it('rejects out-of-range times, excessive counts and duration before spawning', async () => {
  const { id, service, run } = await synthetic({ maxFrames: 2 })
  await expect(service.derive(id, { kind: 'frames', timesMs: [2000] })).rejects.toMatchObject(failed)
  await expect(service.derive(id, { kind: 'frames', intervalMs: 500 })).rejects.toMatchObject(failed)
  expect(run).not.toHaveBeenCalled()
  const short = await synthetic({ maxFrameDurationMs: 1000 })
  await expect(short.service.derive(short.id, { kind: 'frames', timesMs: [1] })).rejects.toMatchObject(failed)
  expect(short.run).not.toHaveBeenCalled()
})

it.each(['cancel', 'timeout', 'invalid'] as const)('removes staged frames on %s and advances the queue', async mode => {
  const { service, id, run, folder, database } = await synthetic({ deriveConcurrency: 1, deriveTimeoutMs: mode === 'timeout' ? 500 : 5000 })
  const started = Promise.withResolvers<undefined>()
  const render = run.getMockImplementation()
  if (!render) throw new Error('Missing test renderer')
  run.mockImplementationOnce(render).mockImplementationOnce(async (args, options) => {
    const output = args.at(-1)
    if (!output || !options?.signal) throw new Error('Missing output or signal')
    await writeFile(output, 'incomplete')
    started.resolve(undefined)
    if (mode === 'invalid') return ''
    const signal = options.signal
    signal.throwIfAborted()
    return new Promise<string>((_, reject) => {
      signal.addEventListener('abort', () => { reject(new Error('Cancelled')) }, { once: true })
    })
  })
  const controller = new AbortController()
  const batch = service.derive(id, { kind: 'frames', timesMs: [0, 1000] }, controller.signal)
  const poster = service.derive(id, { kind: 'poster' })
  await started.promise
  expect(run).toHaveBeenCalledTimes(2)
  if (mode === 'cancel') controller.abort()
  await expect(batch).rejects.toMatchObject(failed)
  await expect(poster).resolves.toMatchObject({ kind: 'poster' })
  expect(await readdir(folder)).toEqual([expect.stringMatching(/^poster-/)])
  expect(database.read(tx => tx.get("SELECT status FROM media_derivations WHERE kind='frames'"))).toEqual({ status: 'failed' })
})

describe.runIf(existsSync('/usr/bin/ffmpeg') && existsSync('/usr/bin/ffprobe'))('managed synthetic MP4', { timeout: 30000 }, () => {
  it('shares a bounded audio envelope between simultaneous players and caches silence and peaks', async () => {
    const { store, service, home } = await fixture()
    const ffmpeg = await managed(home)
    store.ffmpeg = ffmpeg
    const file = join(home, 'track.wav')
    await ffmpeg.run(['-f', 'lavfi', '-i', 'sine=duration=15', '-af', 'adelay=15000', file])
    const audio = await store.importFile(file, upload)
    const run = vi.spyOn(ffmpeg, 'run')
    const [first, second] = await Promise.all([service.audioPeaks(audio), service.audioPeaks(audio)])
    expect(first).toHaveLength(96)
    expect(first[0]).toBe(0)
    expect(first.at(-1)).toBe(1)
    expect(second).toBe(first)
    expect(await service.audioPeaks(audio)).toBe(first)
    expect(run).toHaveBeenCalledTimes(1)
  })

  it('selects a full-size red tail frame when audio outlasts the video by two seconds', async () => {
    const { store, service, home } = await fixture()
    const ffmpeg = await managed(home)
    store.ffmpeg = ffmpeg
    const file = join(home, 'long-audio.mp4')
    await ffmpeg.run([
      '-f', 'lavfi', '-i', 'color=red:s=160x90:r=10:d=2',
      '-f', 'lavfi', '-i', 'sine=duration=4', '-c:v', 'mpeg4', '-c:a', 'aac', file,
    ])
    const { id, durationMs } = await store.importFile(file, upload)
    expect(durationMs).toBe(4000)
    const tail = await service.derive(id, { kind: 'tail_frame' })
    expect(tail.tailEndsFlat).toBe(false)
    const image = sharp(tail.bytes)
    expect(await image.metadata()).toMatchObject({ format: 'png', width: 160, height: 90 })
    const pixel = await image.extract({ left: 0, top: 0, width: 1, height: 1 }).raw().toBuffer()
    expect(pixel[0]).toBeGreaterThan(240)
    expect(pixel[1]).toBeLessThan(15)
    expect(pixel[2]).toBeLessThan(15)
  })

  it('takes the first frame with more than 1% of non-black pixels as an 8-bit poster', async () => {
    const { store, service, home } = await fixture()
    const ffmpeg = await managed(home)
    store.ffmpeg = ffmpeg
    const file = join(home, 'dark.mov')
    // The white corner covers 0.5% of the 10-bit picture, 1.5% from 0.5 s, and half of it from 1 s.
    await ffmpeg.run(['-f', 'lavfi', '-i', 'color=black:s=320x200:r=10:d=2,format=yuv422p10le,'
      + 'drawbox=w=32:h=10:c=white:t=fill,'
      + "drawbox=w=32:h=30:c=white:t=fill:enable='gte(t,0.45)',"
      + "drawbox=w=320:h=100:c=white:t=fill:enable='gte(t,0.95)'",
    '-c:v', 'prores_ks', file])
    const { id } = await store.importFile(file, upload)
    const { bytes } = await service.derive(id, { kind: 'poster' })
    expect(await sharp(bytes).metadata()).toMatchObject({ format: 'png', width: 320, height: 200, depth: 'uchar' })
    const { data, info } = await sharp(bytes).greyscale().raw().toBuffer({ resolveWithObject: true })
    const luma = (x: number, y: number) => data[(y * info.width + x) * info.channels]
    expect(luma(8, 25)).toBeGreaterThan(200)
    expect(luma(200, 50)).toBeLessThan(28)
  })

  it.each([
    ['its brightest frame when every frame is dark', "drawbox=c=0x101010:t=fill:enable='between(t,0.95,1.45)'", 16],
    ['a black frame when the whole video is black', 'null', 0],
  ])('covers a dark video with %s', async (_name, filter, level) => {
    const { store, service, home } = await fixture()
    const ffmpeg = await managed(home)
    store.ffmpeg = ffmpeg
    const file = join(home, 'night.mp4')
    await ffmpeg.run(['-f', 'lavfi', '-i', 'color=black:s=160x90:r=10:d=2,' + filter, '-c:v', 'mpeg4', '-q:v', '2', file])
    const { id } = await store.importFile(file, upload)
    const { bytes } = await service.derive(id, { kind: 'poster' })
    expect(await sharp(bytes).metadata()).toMatchObject({ format: 'png', width: 160, height: 90 })
    const { channels } = await sharp(bytes).stats()
    expect(Math.abs(channels[0]!.mean - level)).toBeLessThan(3)
  })

  it.each(['normal', 'fade', 'flash', 'blank'])('decodes full-size poster, tail and samples for %s', async mode => {
    const { store, service, home } = await fixture()
    const ffmpeg = await managed(home)
    store.ffmpeg = ffmpeg
    const file = join(home, 'test.mp4')
    const filter = mode === 'fade' ? ',fade=t=out:st=1.4:d=0.4'
      : mode === 'flash' ? ",drawbox=c=white:t=fill:enable='gte(t,1.7)'"
      : mode === 'blank' ? ",drawbox=c=black:t=fill:enable='gte(t,1)'" : ''
    await ffmpeg.run(['-f', 'lavfi', '-i',
      "color=red:s=160x90:r=10:d=2,drawbox=c=black:t=fill:enable='lt(t,0.3)'" + filter,
      '-c:v', 'mpeg4', file])
    const { id } = await store.importFile(file, upload)
    const poster = await service.derive(id, { kind: 'poster' })
    const tail = await service.derive(id, { kind: 'tail_frame' })
    expect(tail.tailEndsFlat).toBe(mode === 'blank')
    expect(await sharp(tail.bytes).metadata()).toMatchObject({ format: 'png', width: 160, height: 90 })
    const red = async (bytes: Buffer) => (await sharp(bytes).raw().toBuffer())[0]
    expect(await red(poster.bytes)).toBeGreaterThan(240)
    expect(await red(tail.bytes)).toBe(mode === 'blank' ? 0 : await red(poster.bytes))
    if (mode === 'normal') {
      const result = await service.derive(id, { kind: 'frames', timesMs: [300, 299, 1999] })
      const values = await Promise.all(result.frames.map(frame => red(frame.bytes)))
      expect(values).toEqual([await red(poster.bytes), 0, await red(poster.bytes)])
    }
  })
})
