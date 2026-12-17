import { createHash } from 'node:crypto'
import { existsSync } from 'node:fs'
import { mkdtemp, readdir, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import type * as FFmpeg from '@hua/ffmpeg'
import { afterEach, describe, expect, it, vi } from 'vitest'
import { managed } from '../../ffmpeg/tests/managed.ts'
import {
  NORMALIZE_AUDIO_CHANNELS,
  NORMALIZE_AUDIO_RATE,
  NORMALIZE_FPS,
  NORMALIZE_PIXEL_FORMAT,
  NormalizedVideoFiles,
  normalizeArguments,
  normalizeRecipe,
  type NormalizeSource,
} from '../src/index.ts'
import { assertLocalPath } from '../src/local-path.ts'

const source: NormalizeSource = {
  sha256: 'a'.repeat(64), width: 1280, height: 720, durationMs: 5000, hasAudio: true,
}
const request = { crop: { inMs: 500, outMs: 2500 }, audio: 'keep', size: { width: 1920, height: 1080 } } as const

it('includes source, crop, original sound choice, output size, and generator version in the cache recipe', () => {
  const recipe = normalizeRecipe(source, request)
  expect(recipe.durationMs).toBe(2000)
  expect(recipe.generatorVersion).toBe('1')
  expect(recipe.paramsHash).toHaveLength(64)
  expect(normalizeRecipe({ ...source, sha256: 'b'.repeat(64) }, request).paramsHash).not.toBe(recipe.paramsHash)
  expect(normalizeRecipe(source, { ...request, crop: { inMs: 501, outMs: 2500 } }).paramsHash).not.toBe(recipe.paramsHash)
  expect(normalizeRecipe(source, { ...request, audio: 'mute' }).paramsHash).not.toBe(recipe.paramsHash)
  expect(normalizeRecipe(source, { ...request, size: { width: 1080, height: 1920 } }).paramsHash).not.toBe(recipe.paramsHash)
})

it('rejects invalid crop and dimensions before constructing a recipe', () => {
  expect(() => normalizeRecipe(source, { ...request, crop: { inMs: 2500, outMs: 500 } })).toThrow()
  expect(() => normalizeRecipe(source, { ...request, crop: { inMs: 0, outMs: 5001 } })).toThrow()
  expect(() => normalizeRecipe(source, { ...request, size: { width: 1921, height: 1080 } })).toThrow()
  expect(() => normalizeRecipe(source, { ...request, size: { width: 0, height: 1080 } })).toThrow()
})

it('fits heterogeneous video and supplies silence for mute or missing audio', () => {
  const recipe = normalizeRecipe(source, request)
  const input = resolve('source.mp4')
  const output = resolve('normalized.mp4')
  const args = normalizeArguments(input, source, recipe, output)
  const graph = args[args.indexOf('-filter_complex') + 1]
  expect(graph).toContain('scale=1920:1080:force_original_aspect_ratio=decrease,pad=1920:1080')
  expect(graph).toContain(`fps=${NORMALIZE_FPS},format=${NORMALIZE_PIXEL_FORMAT}`)
  expect(graph).toContain(`aresample=${NORMALIZE_AUDIO_RATE}`)
  expect(args).toContain('-protocol_whitelist')
  expect(args).toContain('file')
  expect(args.slice(args.indexOf('-r'))).toEqual(expect.arrayContaining([
    '-r', String(NORMALIZE_FPS), '-pix_fmt', NORMALIZE_PIXEL_FORMAT,
    '-ar', String(NORMALIZE_AUDIO_RATE), '-ac', String(NORMALIZE_AUDIO_CHANNELS),
  ]))

  const quiet = { ...source, hasAudio: false }
  const quietArgs = normalizeArguments(input, quiet, normalizeRecipe(quiet, request), output)
  expect(quietArgs[quietArgs.indexOf('-filter_complex') + 1]).toContain('anullsrc=r=48000:cl=stereo')
})

it('accepts Windows drive roots and rejects drive-relative paths and shares', () => {
  for (const path of ['C:\\media\\clip.mp4', 'd:/cache']) {
    expect(() => { assertLocalPath(path, 'Path', 'win32') }).not.toThrow()
    expect(() => { assertLocalPath(path, 'Path', 'linux') }).toThrow()
  }
  for (const path of ['C:relative', '\\media', '/media', '\\\\?\\UNC\\host\\share']) {
    expect(() => { assertLocalPath(path, 'Path', 'win32') }).toThrow()
  }
})

it.each(['\\\\host\\share\\clip.mp4', '//host/share', 'https://host/clip', 'file://host/file', 'relative', '/bad\0path'])(
  'rejects non-local or invalid input, output and cache paths %#', path => {
    const recipe = normalizeRecipe(source, request)
    expect(() => { assertLocalPath(path, 'Path', 'win32') }).toThrow()
    expect(() => normalizeArguments(path, source, recipe, resolve('output.mp4'))).toThrow()
    expect(() => normalizeArguments(resolve('input.mp4'), source, recipe, path)).toThrow()
    expect(() => new NormalizedVideoFiles(path, recipe)).toThrow()
  },
)

const outputProbe = {
  format: { duration: '2' },
  streams: [
    { codec_type: 'video', width: 1920, height: 1080, avg_frame_rate: '30/1', pix_fmt: 'yuv420p' },
    { codec_type: 'audio', sample_rate: '48000', channels: 2 },
  ],
}

const temporaryDirectories: string[] = []
afterEach(async () => {
  await Promise.all(temporaryDirectories.splice(0).map(directory => rm(directory, { recursive: true, force: true })))
})

async function temporaryDirectory() {
  const directory = await mkdtemp(join(tmpdir(), 'hua-normalize-test-'))
  temporaryDirectories.push(directory)
  return directory
}

describe.runIf(existsSync('/usr/bin/ffmpeg') && existsSync('/usr/bin/ffprobe'))('managed normalization', { timeout: 30000 }, () => {
  it.each([{ fps: 24, hasAudio: false }, { fps: 60, hasAudio: true }])('normalizes and reuses $fps fps input with audio=$hasAudio', async ({ fps, hasAudio }) => {
    const directory = await temporaryDirectory()
    const ffmpeg = await managed(directory)
    const input = join(directory, 'input.mp4')
    await ffmpeg.run([
      '-f', 'lavfi', '-i', `color=red:s=160x120:r=${fps}:d=1`,
      ...(hasAudio ? ['-f', 'lavfi', '-i', 'sine=duration=1', '-c:a', 'aac'] : []),
      '-c:v', 'mpeg4', input,
    ])
    const clip = {
      sha256: createHash('sha256').update(await readFile(input)).digest('hex'),
      width: 160, height: 120, durationMs: 1000, hasAudio,
    }
    const recipe = normalizeRecipe(clip, { ...request, crop: { inMs: 0, outMs: 1000 } })
    const files = new NormalizedVideoFiles(directory, recipe)
    const signal = new AbortController().signal
    const generated = await files.generate(ffmpeg, input, clip, signal)
    expect(generated).toMatchObject({
      width: 1920, height: 1080, frameRate: 30, pixelFormat: 'yuv420p', audioRate: 48000, audioChannels: 2,
    })
    expect(await files.cached(ffmpeg, generated.sha256, signal)).toEqual(generated)
  })
})

async function writeNormalized(args: readonly string[]) {
  const output = args.at(-1)
  if (!output) throw new Error('Missing output')
  await writeFile(output, 'normalized')
  return ''
}

it('publishes a validated normalized output and reuses the cache', async () => {
  const directory = await temporaryDirectory()
  const inputPath = join(directory, 'source.mp4')
  await writeFile(inputPath, 'source')
  const run = vi.fn<FFmpeg.Ffmpeg['run']>(writeNormalized)
  const probe = vi.fn<FFmpeg.Ffmpeg['probe']>(async () => outputProbe)
  const ffmpeg = { run, probe } as Pick<FFmpeg.Ffmpeg, 'run' | 'probe'>
  const recipe = normalizeRecipe(source, request)
  const files = new NormalizedVideoFiles(directory, recipe)
  const generated = await files.generate(ffmpeg, inputPath, source, new AbortController().signal)
  expect(generated.path).toContain(`normalized-${recipe.paramsHash}-v1.mp4`)
  expect(existsSync(generated.path)).toBe(true)
  expect(await files.cached(ffmpeg, generated.sha256, new AbortController().signal)).toEqual(generated)
  expect(run).toHaveBeenCalledOnce()

  probe.mockResolvedValueOnce({ ...outputProbe, streams: [{ ...outputProbe.streams[0], width: 1280 }, outputProbe.streams[1]] })
  expect(await files.cached(ffmpeg, generated.sha256, new AbortController().signal)).toBeUndefined()
})

it('invalidates changed bytes despite identical metadata and reuses the regenerated clip', async () => {
  const directory = await temporaryDirectory()
  const input = join(directory, 'source.mp4')
  const recipe = normalizeRecipe(source, request)
  const ffmpeg = { run: writeNormalized, probe: async () => outputProbe }
  const signal = new AbortController().signal
  const files = new NormalizedVideoFiles(directory, recipe)
  const generated = await files.generate(ffmpeg, input, source, signal)
  await writeFile(generated.path, 'NORMALIZED')
  const reopened = new NormalizedVideoFiles(directory, recipe)
  expect(await reopened.cached(ffmpeg, generated.sha256, signal)).toBeUndefined()
  const replacement = await reopened.generate(ffmpeg, input, source, signal)
  expect(await reopened.cached(ffmpeg, replacement.sha256, signal)).toEqual(replacement)
})

it.each(['cancel', 'rename failure'])('keeps the previous clip on %s during publication', async mode => {
  const directory = await temporaryDirectory()
  const recipe = normalizeRecipe(source, request)
  const files = new NormalizedVideoFiles(directory, recipe)
  const input = join(directory, 'source.mp4')
  const name = `normalized-${recipe.paramsHash}-v${recipe.generatorVersion}.mp4`
  const destination = join(directory, name)
  await writeFile(destination, 'previous')
  const controller = new AbortController()
  const probe = async (staged: string) => {
    if (mode === 'cancel') controller.abort(new Error('cancelled before publication'))
    else await rm(staged)
    return outputProbe
  }
  const pending = files.generate({ run: writeNormalized, probe }, input, source, controller.signal)
  if (mode === 'cancel') await expect(pending).rejects.toThrow('cancelled before publication')
  else await expect(pending).rejects.toMatchObject({ code: 'ENOENT' })
  expect(await readdir(directory)).toEqual([name])
  expect(await readFile(destination, 'utf8')).toBe('previous')
})

it('removes staged output when normalization is cancelled', async () => {
  const directory = await temporaryDirectory()
  const inputPath = join(directory, 'source.mp4')
  await writeFile(inputPath, 'source')
  const started = Promise.withResolvers<boolean>()
  const run = vi.fn<FFmpeg.Ffmpeg['run']>(async (args, options) => {
    const output = args.at(-1)
    if (!output || !options?.signal) throw new Error('Missing output or signal')
    await writeFile(output, 'partial')
    started.resolve(true)
    return new Promise<string>((_, reject) => {
      options.signal?.addEventListener('abort', () => { reject(new Error('cancelled')) }, { once: true })
    })
  })
  const ffmpeg = { run, probe: vi.fn<FFmpeg.Ffmpeg['probe']>() } as Pick<FFmpeg.Ffmpeg, 'run' | 'probe'>
  const files = new NormalizedVideoFiles(directory, normalizeRecipe(source, request))
  const controller = new AbortController()
  const pending = files.generate(ffmpeg, inputPath, source, controller.signal)
  await started.promise
  controller.abort()
  await expect(pending).rejects.toThrow('cancelled')
  expect((await readdir(directory)).filter(name => name.startsWith('.normalize-tmp-'))).toEqual([])
})
