import { mkdtemp, rm } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import sharp from 'sharp'
import { describe, expect, it, onTestFinished } from 'vitest'
import {
  computeAspectCropRect,
  executeImageEdit,
  ImageRuntime,
  runImageEdit,
  planCollage,
  runCollage,
  validateCropRect,
} from '../src/index.ts'

async function tempDir() {
  const dir = await mkdtemp(join(tmpdir(), 'hua-media-edit-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  return dir
}

describe('image crop geometry and non-destructive image editing', () => {
  it('computes maximal bounded aspect rectangles across all presets and subject anchors', () => {
    expect(computeAspectCropRect({ width: 1200, height: 800 }, 'original')).toEqual({
      x: 0, y: 0, width: 1200, height: 800,
    })
    expect(computeAspectCropRect({ width: 1200, height: 800 }, '1:1', 'center')).toEqual({
      x: 200, y: 0, width: 800, height: 800,
    })
    expect(computeAspectCropRect({ width: 1200, height: 800 }, '1:1', 'left')).toEqual({
      x: 0, y: 0, width: 800, height: 800,
    })
    expect(computeAspectCropRect({ width: 1200, height: 800 }, '1:1', 'right')).toEqual({
      x: 400, y: 0, width: 800, height: 800,
    })
    expect(computeAspectCropRect({ width: 1000, height: 1000 }, '16:9', 'top')).toEqual({
      x: 0, y: 0, width: 1000, height: 563,
    })
    expect(computeAspectCropRect({ width: 1000, height: 1000 }, '16:9', 'bottom')).toEqual({
      x: 0, y: 437, width: 1000, height: 563,
    })
    expect(computeAspectCropRect({ width: 1000, height: 1000 }, '9:16', 'top_right')).toEqual({
      x: 437, y: 0, width: 563, height: 1000,
    })
    expect(computeAspectCropRect({ width: 1000, height: 1000 }, '4:3', 'bottom_left')).toEqual({
      x: 0, y: 250, width: 1000, height: 750,
    })
    expect(computeAspectCropRect({ width: 1000, height: 1000 }, '3:4', 'center')).toEqual({
      x: 125, y: 0, width: 750, height: 1000,
    })
    expect(() => validateCropRect({ width: 100, height: 100 }, { x: 20, y: 0, width: 81, height: 50 })).toThrow(RangeError)
  })

  it('auto-orients EXIF rotated photos before cropping and preserves JPEG quality without upscaling', async () => {
    const dir = await tempDir()
    const inputPath = join(dir, 'exif.jpg')
    const outputPath = join(dir, 'cropped.jpg')

    // Raw 60x30 (left half red, right half blue) with EXIF orientation 6 (90 deg CW -> visual 30x60, top red, bottom blue).
    const raw = Buffer.alloc(60 * 30 * 3)
    for (let y = 0; y < 30; y++) {
      for (let x = 0; x < 60; x++) {
        const idx = (y * 60 + x) * 3
        raw[idx] = x < 30 ? 240 : 10
        raw[idx + 1] = 20
        raw[idx + 2] = x < 30 ? 15 : 235
      }
    }
    await sharp(raw, { raw: { width: 60, height: 30, channels: 3 } })
      .withMetadata({ orientation: 6 })
      .jpeg({ quality: 100 })
      .toFile(inputPath)

    const result = await executeImageEdit({
      kind: 'crop',
      inputPath,
      outputPath,
      aspect: '1:1',
      anchor: 'top',
      timeoutSeconds: 10,
    })
    expect(result).toEqual({
      mime: 'image/jpeg',
      width: 30,
      height: 30,
      sourceWidth: 30,
      sourceHeight: 60,
      rect: { x: 0, y: 0, width: 30, height: 30 },
    })

    const decoded = await sharp(outputPath).raw().toBuffer({ resolveWithObject: true })
    expect(decoded.info.width).toBe(30)
    expect(decoded.info.height).toBe(30)
    expect(decoded.data[0]).toBeGreaterThan(200)
    expect(decoded.data[2]).toBeLessThan(50)
  })

  it('preserves alpha transparency for PNG and WebP crops inside the isolated subprocess', { timeout: 20_000 }, async () => {
    const dir = await tempDir()
    const ctx = new Context()
    onTestFinished(() => ctx.fiber.dispose())
    await ctx.plugin(LocalSubprocessRuntime).await()
    const runtime = new ImageRuntime(ctx.subprocess)
    onTestFinished(() => runtime.dispose())

    const inputPath = join(dir, 'alpha.webp')
    const outputPath = join(dir, 'alpha-out.png')
    const rgba = Buffer.alloc(40 * 40 * 4)
    for (let i = 0; i < 40 * 40; i++) {
      rgba[i * 4] = 30
      rgba[i * 4 + 1] = 180
      rgba[i * 4 + 2] = 90
      rgba[i * 4 + 3] = i < 40 * 20 ? 0 : 255
    }
    await sharp(rgba, { raw: { width: 40, height: 40, channels: 4 } }).webp({ lossless: true }).toFile(inputPath)

    const result = await runImageEdit(runtime, {
      kind: 'crop',
      inputPath,
      outputPath,
      rect: { x: 5, y: 0, width: 20, height: 30 },
      timeoutSeconds: 10,
    }, AbortSignal.timeout(15_000))

    expect(result).toEqual({
      mime: 'image/png',
      width: 20,
      height: 30,
      sourceWidth: 40,
      sourceHeight: 40,
      rect: { x: 5, y: 0, width: 20, height: 30 },
    })

    const out = await sharp(outputPath).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
    expect(out.info.channels).toBe(4)
    expect(out.data[3]).toBe(0)
    expect(out.data[(25 * 20 + 5) * 4 + 3]).toBe(255)
  })
})

it('composites a ragged grid with escaped captions and intact corner pixels in the desktop worker', { timeout: 20_000 }, async () => {
  const dir = await tempDir()
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LocalSubprocessRuntime).await()
  const runtime = new ImageRuntime(ctx.subprocess)
  onTestFinished(() => runtime.dispose())
  const images = [
    { name: 'A<&>', width: 240, height: 80 },
    { name: 'A<&>', width: 60, height: 100 },
    { name: 'X'.repeat(200), width: 160, height: 90 },
  ]
  const inputs = await Promise.all(images.map(async ({ width, height }, index) => {
    const path = join(dir, `${index}.png`)
    await sharp({ create: { width, height, channels: 3, background: 'red' } }).png().toFile(path)
    return path
  }))
  const background = '#112233'
  const plan = planCollage(images, { layout: 'grid', gap: 12, background, showNames: true })
  expect(plan).toMatchObject({
    width: 372, height: 282, tiles: [
      { left: 0, top: 10 }, { left: 282, top: 0 }, { left: 40, top: 152 },
    ],
  })
  const output = join(dir, 'grid.png')
  await runCollage(runtime, { plan, background, inputs, output, timeoutSeconds: 10 }, AbortSignal.timeout(15_000))
  const { data, info } = await sharp(output).ensureAlpha().raw().toBuffer({ resolveWithObject: true })
  expect(info).toMatchObject({ width: plan.width, height: plan.height })
  for (const tile of plan.tiles) {
    for (const [x, y] of [[tile.left, tile.top], [tile.left + tile.width - 1, tile.top + tile.height - 1]] as const) {
      const offset = (y * info.width + x) * 4
      expect([...data.subarray(offset, offset + 4)]).toEqual([255, 0, 0, 255])
    }
  }
  expect([...data.subarray(-4)]).toEqual([17, 34, 51, 255])
  expect(data.subarray(100 * info.width * 4, 130 * info.width * 4).some((byte, i) => i % 4 === 0 && byte !== 17)).toBe(true)
})
