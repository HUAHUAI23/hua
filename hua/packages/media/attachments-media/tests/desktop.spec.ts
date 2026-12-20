import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { ReadableStream } from 'node:stream/web'
import { setImmediate } from 'node:timers/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { toPiContext } from '@deepseek-ai/dsh-llm-pi-ai/src/context.ts'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as Database from '@hua/db'
import { assert, expect, it, onTestFinished, vi } from 'vitest'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAICAIAAAB/FOjAAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFUlEQVQYlWP4z8BAEmIY1cBAg1ACACTGf4Hai205AAAAAElFTkSuQmCC', 'base64')

async function desktop() {
  const home = await mkdtemp(join(tmpdir(), 'hua-desktop-images-'))
  const ctx = new Context()
  onTestFinished(async () => {
    try {
      await ctx.fiber.dispose()
    } finally {
      Reflect.deleteProperty(process.versions, 'electron')
      vi.unstubAllEnvs()
      vi.restoreAllMocks()
      await rm(home, { recursive: true, force: true })
    }
  })
  vi.stubEnv('HUA_HOME', home)
  vi.stubEnv('HUA_IMAGE_NODE', process.execPath)
  Object.defineProperty(process.versions, 'electron', { configurable: true, value: 'desktop' })
  const loads = vi.spyOn(process, 'dlopen')
  const Media = await import('@hua/media-store')
  const { default: Attachments } = await import('../src/index.ts')
  await ctx.plugin(LocalSubprocessRuntime).await()
  await ctx.plugin(Database, {}).await()
  await ctx.plugin(Media, {}).await()
  await ctx.plugin(Attachments, { dshHome: home, normalizedImageMaxDimension: 8, imageCompressionConcurrency: 2 }).await()
  const input = { data: png, mediaType: 'image/png' as const }
  return { ctx, home, loads, input }
}

it('stops active, queued and admission-limited decodes before Host disposal returns', { timeout: 15_000 }, async () => {
  const { ctx, input } = await desktop()
  const attachments = ctx.attachments
  const started = Promise.withResolvers<undefined>()
  const original = LocalSubprocessRuntime.prototype.spawn.bind(ctx.subprocess)
  let active = 0
  const spawn = vi.spyOn(LocalSubprocessRuntime.prototype, 'spawn').mockImplementation(spec => {
    const child = original(spec)
    active++
    void child.done.then(() => { active-- })
    started.resolve(undefined)
    return child
  })
  const jobs = Promise.allSettled(Array.from({ length: 3 }, () => attachments.validateImage(input)))
  await started.promise
  await setImmediate()
  expect(active).toBe(1)
  await ctx.fiber.dispose()
  expect(active).toBe(0)
  expect((await jobs).map(job => job.status)).toEqual(['rejected', 'rejected', 'rejected'])
  await expect(attachments.validateImage(input)).rejects.toThrow()
  expect(spawn).toHaveBeenCalledOnce()
})

it('queues media imports behind attachment decoding and skips cancelled imports', { timeout: 30_000 }, async () => {
  const { ctx, input } = await desktop()
  const probe = vi.spyOn(await import('@hua/media-derive'), 'processImage')
  const release = Promise.withResolvers<undefined>()
  const original = LocalSubprocessRuntime.prototype.spawn.bind(ctx.subprocess)
  const spawn = vi.spyOn(LocalSubprocessRuntime.prototype, 'spawn').mockImplementationOnce(spec => {
    const child = original(spec)
    return { ...child, done: Promise.all([child.done, release.promise]).then(([result]) => result) }
  })
  const upload = ctx.attachments.validateImage(input)
  const ingest = (signal = AbortSignal.timeout(25_000)) => ctx.mediaStore.importStream(new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(png)
      controller.close()
    },
  }), { purpose: 'generation_output', signal })
  await vi.waitFor(() => { expect(spawn).toHaveBeenCalledOnce() })
  const controller = new AbortController()
  const cancelled = ingest(controller.signal)
  const pending = ingest()
  try {
    await vi.waitFor(() => { expect(probe).toHaveBeenCalledTimes(2) }, { timeout: 5000 })
    controller.abort()
    await expect(cancelled).rejects.toMatchObject({ code: 'HUA_MEDIA_DERIVE_FAILED' })
    expect(spawn).toHaveBeenCalledOnce()
  } finally {
    release.resolve(undefined)
    await Promise.all([upload, pending])
  }
  expect(spawn).toHaveBeenCalledTimes(2)
})

it('uploads, normalizes and projects desktop and legacy images without loading sharp in the Host', { timeout: 30_000 }, async () => {
  const { ctx, home, loads, input } = await desktop()
  await expect(ctx.attachments.validateImage({ ...input, data: Buffer.from('invalid') }))
    .rejects.toMatchObject({ code: 'INVALID_IMAGE' })
  const [ref] = await ctx.attachments.saveImages([input])
  assert.isDefined(ref)
  expect(ref).toMatchObject({ width: 8, height: 4, originalDimensions: { width: 16, height: 8 } })
  const { data } = await ctx.attachments.readImage(ref)
  const digest = ref.attachmentId.slice(7)
  const dir = join(home, 'attachments', 'v1', 'objects', digest.slice(0, 2))
  await mkdir(dir, { recursive: true })
  await writeFile(join(dir, digest), data)
  for (const legacy of [false, true]) {
    if (legacy) ctx.huaDb.transaction(db => db.run('DELETE FROM attachment_images'))
    const message = createUserMessage({ content: [{ type: 'image', attachment: ref }], source: { kind: 'user' } })
    const { messages } = await toPiContext({ provider: 'mock', model: 'vision', messages: [message] }, {
      attachments: ctx.attachments, resolveImageAccess: () => undefined,
    })
    expect(messages[0]?.content).toContainEqual({
      type: 'image', mimeType: ref.mediaType, data: Buffer.from(data).toString('base64'),
    })
  }
  expect(loads.mock.calls.map(([, path]) => path).join('\n')).not.toMatch(/sharp.*\.node/)
  if (process.platform === 'linux') expect(await readFile('/proc/self/maps', 'utf8')).not.toMatch(/sharp-.*\.node|libvips/)
})
