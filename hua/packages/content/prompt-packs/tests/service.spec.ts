import { Context } from '@deepseek-ai/cordis'
import { Config, HuaDatabase, openTestDatabase, type HuaDb } from '@hua/db'
import { createPromptPacksService, getPromptModule, type PromptPacks } from '@hua/prompt-packs'
import * as promptPacks from '@hua/prompt-packs'
import { describe, expect, it, onTestFinished } from 'vitest'

async function install(database: HuaDb): Promise<{ ctx: Context; service: PromptPacks }> {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  ctx.provide('huaDb', database)
  const plugin = ctx.plugin(promptPacks)
  await plugin
  return { ctx, service: ctx.promptPacks }
}

describe('persistent prompt module overrides', () => {
  it('lists built-ins, saves a disabled override, and resets it', async () => {
    const { database, cleanup } = openTestDatabase()
    onTestFinished(cleanup)
    const { service } = await install(database)
    const builtin = getPromptModule('writing.screenplay', 'en', 'continuity')
    const initial = service.list('writing.screenplay', 'en').find(item => item.key === 'continuity')!
    expect(initial).toMatchObject({ ...builtin, source: 'default', rev: null })

    const saved = service.save('writing.screenplay', 'en', 'continuity', {
      content: 'User continuity rule', isEnabled: false,
    }, null)
    expect(saved).toMatchObject({ key: 'continuity', content: 'User continuity rule', isEnabled: false, source: 'override', rev: 1 })
    expect(service.list('writing.screenplay', 'en').find(item => item.key === 'continuity')).toEqual(saved)

    const reset = service.reset('writing.screenplay', 'en', 'continuity', saved.rev)
    expect(reset).toMatchObject({ ...builtin, source: 'default', rev: 2 })
    expect(service.list('writing.screenplay', 'en').find(item => item.key === 'continuity')).toEqual(reset)
  })

  it('keeps language rows isolated and assembles only the middle layer', async () => {
    const { database, cleanup } = openTestDatabase()
    onTestFinished(cleanup)
    const { service } = await install(database)
    const saved = service.save('writing.screenplay', 'en', 'continuity', {
      content: 'English override', isEnabled: true,
    }, null)
    expect(service.list('writing.screenplay', 'zh-Hans').find(item => item.key === 'continuity')).toMatchObject({ source: 'default', rev: null })
    const assembled = service.assemble('writing.screenplay', 'en', { system: 'SYSTEM', output: 'OUTPUT' })
    expect(assembled).toContain('SYSTEM')
    expect(assembled).toContain(saved.content)
    expect(assembled).toContain('OUTPUT')
    expect(assembled.indexOf('SYSTEM')).toBeLessThan(assembled.indexOf(saved.content))
    expect(assembled.indexOf(saved.content)).toBeLessThan(assembled.indexOf('OUTPUT'))
  })

  it('rejects missing modules and stale revisions', async () => {
    const { database, cleanup } = openTestDatabase()
    onTestFinished(cleanup)
    const { service } = await install(database)
    expect(() => service.save('writing.screenplay', 'en', 'missing', { content: 'x', isEnabled: true }, null))
      .toThrow(expect.objectContaining({ code: 'HUA_PROMPT_PACK_MODULE_NOT_FOUND' }))
    const saved = service.save('writing.screenplay', 'en', 'continuity', { content: 'v1', isEnabled: true }, null)
    expect(() => service.save('writing.screenplay', 'en', 'continuity', { content: 'v2', isEnabled: true }, null))
      .toThrow(expect.objectContaining({ code: 'HUA_PROMPT_PACK_REV_CONFLICT', currentRev: saved.rev }))
    const second = service.save('writing.screenplay', 'en', 'continuity', { content: 'v2', isEnabled: true }, saved.rev)
    expect(() => service.reset('writing.screenplay', 'en', 'continuity', saved.rev))
      .toThrow(expect.objectContaining({ code: 'HUA_PROMPT_PACK_REV_CONFLICT', currentRev: second.rev }))
  })

  it('reopens the migration and preserves override revisions', async () => {
    const { database, path, cleanup } = openTestDatabase()
    onTestFinished(cleanup)
    const { service } = await install(database)
    const saved = service.save('writing.screenplay', 'en', 'continuity', { content: 'persisted', isEnabled: true }, null)
    database.close()
    const reopened = HuaDatabase.open({ ...Config({}), path, backupDirectory: `${path}.backups` })
    onTestFinished(() => { reopened.close() })
    reopened.registerMigrations('prompt_packs', promptPacks.PROMPT_PACK_MIGRATIONS)
    reopened.registerBackupTable({ table: 'prompt_modules', entityType: 'prompt_module' })
    expect(createPromptPacksService(reopened).list('writing.screenplay', 'en').find(item => item.key === 'continuity')).toMatchObject({ content: saved.content, rev: 1 })
  })
})

it('streams only committed changes to the selected language and reads back on reconnect', async () => {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  const { service } = await install(database)
  if (!(service instanceof promptPacks.PromptPacksController)) throw new Error('Missing prompt pack controller')
  const chain = 'writing.screenplay'
  const abort = new AbortController()
  const iterator = service.watch(chain, 'en', abort.signal)[Symbol.asyncIterator]()
  expect((await iterator.next()).value).toEqual(service.list(chain, 'en'))
  const pending = iterator.next()
  const input = { content: 'Other', isEnabled: false }
  service.save(chain, 'zh-Hans', 'continuity', input, null)
  const forged = { ...input, approved: true }
  expect(() => service.save(chain, 'en', 'continuity', forged, null)).toThrow('HUA_PROMPT_PACK_INVALID_INPUT')
  await Promise.resolve()
  const saved = service.save(chain, 'en', 'continuity', input, null)
  expect((await pending).value).toContainEqual(saved)
  const closed = iterator.next()
  abort.abort()
  expect((await closed).done).toBe(true)
  const reset = service.reset(chain, 'en', 'continuity', saved.rev)
  const resumed = service.watch(chain, 'en', new AbortController().signal)[Symbol.asyncIterator]()
  expect((await resumed.next()).value).toContainEqual(reset)
  await resumed.return?.()
})
