import { dirname } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import sharp from 'sharp'
import { expect, it, onTestFinished } from 'vitest'
import { processImage, ImageRuntime } from '../src/image.ts'

it('isolates image decoding and accepts new jobs after a failed child', { timeout: 20_000 }, async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LocalSubprocessRuntime).await()
  const signal = AbortSignal.timeout(15_000)
  const png = await sharp({ create: { width: 64, height: 32, channels: 3, background: 'green' } }).png().toBuffer()
  const runtime = new ImageRuntime({
    spawn(spec) {
      expect(spec.cwd).toBe(dirname(process.execPath))
      return ctx.subprocess.spawn(spec)
    },
  })
  await expect(processImage(runtime, Buffer.from('invalid'), 'metadata', signal)).rejects.toThrow()
  const thumb = await processImage(runtime, png, { edge: 32, quality: 80, seconds: 5 }, signal)
  await expect(processImage(runtime, thumb, 'metadata', signal)).resolves.toMatchObject({
    format: 'webp', width: 32, height: 16,
  })
  await expect(processImage(runtime, png, 'frame', signal)).resolves.toMatchObject({ format: 'png' })
  await expect(processImage(runtime, png, 'metadata', AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
})

it('serializes decoders, drops cancelled waiters and releases the next job after failure', { timeout: 20_000 }, async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LocalSubprocessRuntime).await()
  const signal = AbortSignal.timeout(15_000)
  const png = await sharp({ create: { width: 8, height: 8, channels: 3, background: 'green' } }).png().toBuffer()
  let active = 0
  let starts = 0
  const runtime = new ImageRuntime({
    spawn(spec) {
      expect(active).toBe(0)
      active++
      starts++
      const child = ctx.subprocess.spawn(spec)
      void child.done.then(() => { active-- })
      return child
    },
  })
  const controller = new AbortController()
  const failed = expect(processImage(runtime, Buffer.from('invalid'), 'metadata', signal)).rejects.toThrow('Image subprocess failed')
  const cancelled = processImage(runtime, png, 'frame', controller.signal)
  const valid = processImage(runtime, png, 'metadata', signal)
  controller.abort()
  await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
  expect(starts).toBe(1)
  await failed
  await expect(valid).resolves.toMatchObject({ format: 'png' })
  expect(starts).toBe(2)
})
