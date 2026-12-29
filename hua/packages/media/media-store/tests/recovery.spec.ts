import { Context } from '@deepseek-ai/cordis'
import { createTestEnvironment } from '@hua/test-support'
import { ReadableStream } from 'node:stream/web'
import { unlink, writeFile } from 'node:fs/promises'
import { expect, it, onTestFinished, vi } from 'vitest'
import * as Media from '../src/index.ts'

async function fixture() {
  const env = await createTestEnvironment()
  const ctx = new Context()
  vi.stubEnv('HUA_HOME', env.home)
  vi.useFakeTimers({ toFake: ['setTimeout', 'clearTimeout'] })
  onTestFinished(async () => {
    vi.useRealTimers()
    vi.unstubAllEnvs()
    await ctx.fiber.dispose()
    await env.cleanup()
  })
  ctx.provide('huaDb', env.database)
  const changed = vi.fn()
  ctx.on('hua/media/availability-changed', changed)
  const start = async () => {
    const plugin = ctx.plugin(Media, { gcIdleMs: 100, gcBatchSize: 1 })
    await plugin.await()
    return plugin
  }
  const plugin = await start()
  const importText = async (text: string) => {
    const { id } = await ctx.mediaStore.importStream(new ReadableStream({
      start(controller) {
        controller.enqueue(Buffer.from(text))
        controller.close()
      },
    }), {
      purpose: 'upload', mimeHint: 'text/plain',
    })
    return { id, path: ctx.mediaStore.pathFor(id) }
  }
  const a = await importText('first')
  const b = await importText('second')
  await plugin.dispose()
  return { ctx, changed, start, importText, a, b }
}

it('serves the store before scanning originals, verifies just the requested bytes and resumes after exit', async () => {
  const { ctx, changed, start, importText, a, b } = await fixture()
  await unlink(a.path)
  await writeFile(b.path, 'broken')
  let ready!: () => void
  const cancel = vi.fn()
  ctx.provide('appReady', { onReady: (listener: () => void) => { ready = listener; return cancel } })
  const plugin = await start()
  await vi.advanceTimersByTimeAsync(100)
  expect(changed).not.toHaveBeenCalled()
  await expect(Promise.all([ctx.mediaStore.open(b.id), ctx.mediaStore.open(b.id)])).rejects.toThrow('HUA_MEDIA_UNAVAILABLE')
  expect(changed).toHaveBeenCalledExactlyOnceWith(b.id, 'corrupt')
  await plugin.dispose()
  expect(cancel).toHaveBeenCalledOnce()
  await start()
  ready()
  expect(() => ctx.mediaStore.pathFor(b.id)).toThrow('HUA_MEDIA_UNAVAILABLE')
  await vi.advanceTimersByTimeAsync(100)
  await vi.waitFor(() => { expect(changed).toHaveBeenCalledWith(a.id, 'missing') })
  expect(() => ctx.mediaStore.get(a.id)).toThrow('HUA_MEDIA_FILE_MISSING')
  expect(await importText('first')).toEqual(a)
  expect(ctx.mediaStore.get(a.id)).toMatchObject({ status: 'ready' })
})

it('rejects a same-length substitution even in a synchronous transaction before the first sweep', async () => {
  const { ctx, start, a } = await fixture()
  await writeFile(a.path, 'other')
  await start()
  expect(() => ctx.huaDb.transaction(() => ctx.mediaStore.get(a.id))).toThrow('HUA_MEDIA_UNAVAILABLE')
  expect(() => ctx.mediaStore.pathFor(a.id)).toThrow('HUA_MEDIA_UNAVAILABLE')
})

it('does not scan after disposal and does not overwrite a repaired original on the next sweep', async () => {
  const { ctx, start, a, b, changed, importText } = await fixture()
  await unlink(a.path)
  const plugin = await start()
  await plugin.dispose()
  await vi.advanceTimersByTimeAsync(100)
  expect(changed).not.toHaveBeenCalled()
  await start()
  expect(() => ctx.mediaStore.get(a.id)).toThrow('HUA_MEDIA_FILE_MISSING')
  expect(await importText('first')).toEqual(a)
  await unlink(b.path)
  await vi.advanceTimersByTimeAsync(100)
  await vi.waitFor(() => { expect(changed).toHaveBeenCalledExactlyOnceWith(b.id, 'missing') })
  expect(ctx.mediaStore.pathFor(a.id)).toBe(a.path)
})
