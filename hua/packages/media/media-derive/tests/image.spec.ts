import { dirname } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import sharp from 'sharp'
import { expect, it, onTestFinished } from 'vitest'
import { processImage } from '../src/image.ts'

it('isolates image decoding and accepts new jobs after a failed child', { timeout: 20_000 }, async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LocalSubprocessRuntime).await()
  const signal = AbortSignal.timeout(15_000)
  const png = await sharp({ create: { width: 64, height: 32, channels: 3, background: 'green' } }).png().toBuffer()
  await expect(processImage(ctx.subprocess, Buffer.from('invalid'), 'metadata', signal)).rejects.toThrow()
  const thumb = await processImage({
    spawn(spec) {
      expect(spec.cwd).toBe(dirname(process.execPath))
      return ctx.subprocess.spawn(spec)
    },
  }, png, { edge: 32, quality: 80, seconds: 5 }, signal)
  await expect(processImage(ctx.subprocess, thumb, 'metadata', signal)).resolves.toMatchObject({
    format: 'webp', width: 32, height: 16,
  })
  await expect(processImage(ctx.subprocess, png, 'frame', signal)).resolves.toMatchObject({ format: 'png' })
  await expect(processImage(ctx.subprocess, png, 'metadata', AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
})
