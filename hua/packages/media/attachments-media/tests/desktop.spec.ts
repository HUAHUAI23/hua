import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import { toPiContext } from '@deepseek-ai/dsh-llm-pi-ai/src/context.ts'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as Database from '@hua/db'
import { assert, expect, it, onTestFinished, vi } from 'vitest'

const png = Buffer.from('iVBORw0KGgoAAAANSUhEUgAAABAAAAAICAIAAAB/FOjAAAAACXBIWXMAAAPoAAAD6AG1e1JrAAAAFUlEQVQYlWP4z8BAEmIY1cBAg1ACACTGf4Hai205AAAAAElFTkSuQmCC', 'base64')

it('uploads, normalizes and projects desktop and legacy images without loading sharp in the Host', { timeout: 30_000 }, async () => {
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
  await ctx.plugin(Attachments, { dshHome: home, normalizedImageMaxDimension: 8 }).await()
  const input = { data: png, mediaType: 'image/png' as const }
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
