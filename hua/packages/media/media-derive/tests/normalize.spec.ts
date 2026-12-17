import { expect, it } from 'vitest'
import {
  NORMALIZE_AUDIO_CHANNELS,
  NORMALIZE_AUDIO_RATE,
  NORMALIZE_FPS,
  NORMALIZE_PIXEL_FORMAT,
  normalizeArguments,
  normalizeRecipe,
  type NormalizeSource,
} from '../src/index.ts'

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
  const args = normalizeArguments('/media/source.mp4', source, recipe, '/tmp/normalized.mp4')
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
  const quietArgs = normalizeArguments('/media/source.mp4', quiet, normalizeRecipe(quiet, request), '/tmp/normalized.mp4')
  expect(quietArgs[quietArgs.indexOf('-filter_complex') + 1]).toContain('anullsrc=r=48000:cl=stereo')
  expect(() => normalizeArguments('https://example.com/input.mp4', source, recipe, '/tmp/normalized.mp4')).toThrow()
  expect(() => normalizeArguments('/media/source.mp4', source, recipe, 'https://example.com/output.mp4')).toThrow()
})
