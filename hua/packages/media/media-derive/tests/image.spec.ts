import { readdirSync, readFileSync, statSync } from 'node:fs'
import { mkdtemp, rm, unlink, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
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
  onTestFinished(() => runtime.dispose())
  await expect(processImage(runtime, Buffer.from('invalid'), 'metadata', signal)).rejects.toThrow()
  const thumb = await processImage(runtime, png, { edge: 32, quality: 80, seconds: 5 }, signal)
  await expect(processImage(runtime, thumb, 'metadata', signal)).resolves.toMatchObject({
    format: 'webp', width: 32, height: 16,
  })
  await expect(processImage(runtime, png, 'frame', signal)).resolves.toMatchObject({ format: 'png' })
  await expect(processImage(runtime, png, 'metadata', AbortSignal.abort())).rejects.toMatchObject({ name: 'AbortError' })
})

// Linux allows unlinking open files. Check their identities while the decoder is still running.
function openDescriptors(pid: string, path: string) {
  const fds = `/proc/${pid}/fd`
  const input = statSync(path)
  return readdirSync(fds).filter(fd => {
    const file = statSync(join(fds, fd), { throwIfNoEntry: false })
    return file?.dev === input.dev && file.ino === input.ino
  })
}

it('releases WebP and GIF files after each request while the decoder stays alive', { timeout: 20_000 }, async () => {
  const dir = await mkdtemp(join(tmpdir(), 'hua-image-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LocalSubprocessRuntime).await()
  const pidFile = join(dir, 'pid')
  let starts = 0
  const runtime = new ImageRuntime({
    spawn(spec) {
      starts++
      if (process.platform !== 'linux') return ctx.subprocess.spawn(spec)
      // SubprocessHandle does not expose the PID. Record it without changing the decoder protocol.
      const record = `import { writeFileSync } from 'node:fs'
        writeFileSync(${JSON.stringify(pidFile)}, String(process.pid))`
      const argv = [...spec.argv]
      argv.splice(1, 0, '--import', `data:text/javascript,${encodeURIComponent(record)}`)
      return ctx.subprocess.spawn({ ...spec, argv })
    },
  })
  onTestFinished(() => runtime.dispose())
  const signal = AbortSignal.timeout(15_000)
  for (const format of ['webp', 'gif'] as const) {
    const bytes = await sharp({ create: { width: 32, height: 16, channels: 3, background: 'blue' } }).toFormat(format).toBuffer()
    for (const operation of ['metadata', 'frame', 'thumbnail'] as const) {
      const path = join(dir, `${operation}.${format}`)
      await writeFile(path, bytes)
      if (operation === 'thumbnail') {
        await processImage(runtime, path, { edge: 8, quality: 80, seconds: 5 }, signal)
      } else {
        await processImage(runtime, path, operation, signal)
      }
      if (process.platform === 'linux') {
        expect.soft(openDescriptors(readFileSync(pidFile, 'utf8'), path), path).toEqual([])
      }
      await unlink(path)
    }
  }
  expect(starts).toBe(1)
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
  onTestFinished(() => runtime.dispose())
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

it('reuses the isolated decoder across thumbnail and validation jobs, then releases it on disposal', { timeout: 20_000 }, async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  await ctx.plugin(LocalSubprocessRuntime).await()
  const png = await sharp({ create: { width: 32, height: 16, channels: 3, background: 'blue' } }).png().toBuffer()
  let started = 0
  let stopped = 0
  const runtime = new ImageRuntime({
    spawn(spec) {
      started++
      const child = ctx.subprocess.spawn(spec)
      void child.done.then(() => { stopped++ })
      return child
    },
  })
  const signal = AbortSignal.timeout(15_000)
  try {
    const images = await Promise.all([8, 16, 32].map(edge =>
      processImage(runtime, png, { edge, quality: 80, seconds: 5 }, signal)))
    const info = await Promise.all(images.map(bytes => processImage(runtime, bytes, 'metadata', signal)))
    expect(info.map(image => image.width)).toEqual([8, 16, 32])
    expect(started).toBe(1)
    expect(stopped).toBe(0)
    const controller = new AbortController()
    const cancelled = processImage(runtime, png, 'metadata', controller.signal)
    const next = processImage(runtime, images[0]!, 'metadata', signal)
    controller.abort()
    await expect(cancelled).rejects.toMatchObject({ name: 'AbortError' })
    await expect(next).resolves.toMatchObject({ format: 'webp', width: 8 })
    expect(started).toBe(2)
    expect(stopped).toBe(1)
  } finally {
    await runtime.dispose()
  }
  expect(stopped).toBe(2)
  await expect(processImage(runtime, png, 'metadata', signal)).rejects.toMatchObject({ name: 'AbortError' })
})
