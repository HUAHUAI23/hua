/** A failed operation must not duplicate the built-in copy or overwrite a concurrent edit. */
import { openTestDatabase } from '@hua/db'
import { createPromptPacksService, PROMPT_PACK_MIGRATIONS, promptChainKeys } from '@hua/prompt-packs'
import { expect, it, onTestFinished, vi } from 'vitest'
import { ModuleWriter, abilities } from '../src/client/prompt-modules-domain.ts'
import { remote } from './prompt-fixture.client.ts'

function setup() {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  database.registerMigrations('prompt_packs', PROMPT_PACK_MIGRATIONS)
  database.registerBackupTable({ table: 'prompt_modules', entityType: 'prompt_module' })
  database.registerBackupTable({ table: 'prompt_packages', entityType: 'prompt_package' })
  const packs = createPromptPacksService(database, () => ({ system: '系统', output: '输出' }))
  return { packs, actions: remote(packs) }
}

it('groups every supported ability exactly once', () => {
  expect(Object.values(abilities).map(([key]) => key).sort()).toEqual([...promptChainKeys].sort())
})

it('retries activation without copying twice and retains assigned keys by row identity', async () => {
  const { actions, packs } = setup()
  const { pack } = packs.capture('writing.storyboard', 'zh-Hans')
  const writer = new ModuleWriter(actions, pack, 'writing.storyboard', 'zh-Hans', packs.catalog().activeRev, '我的版本')
  const row = { id: 'new', name: '镜头', content: '近景', isEnabled: true }
  vi.spyOn(actions, 'activatePackage').mockRejectedValueOnce(new Error('busy'))
  const result = await writer.write([row], false)
  expect(result).toEqual({ kind: 'inactive', current: pack, activeRev: packs.catalog().activeRev })
  if (typeof result === 'string' || result.kind !== 'inactive') throw new Error('Expected a pending activation')
  expect(packs.catalog().packages.find(item => item.active)).toEqual(pack)
  const key = packs.readPackage(writer.pack.id, 'writing.storyboard', 'zh-Hans').modules[0]!.key
  const rev = writer.pack.rev
  expect(await writer.activateCopy(result.activeRev)).toBe('saved')
  expect(writer.pack.rev).toBe(rev)
  await writer.write([{ ...row, id: 'second' }, row], false)
  expect(packs.catalog().packages).toHaveLength(2)
  expect(packs.capture('writing.storyboard', 'zh-Hans').modules[1]!.key).toBe(key)
})

it('saves a conflicting draft to a separate package without replacing the active one', async () => {
  const { actions, packs } = setup()
  const { pack } = packs.capture('writing.storyboard', 'zh-Hans')
  const writer = new ModuleWriter(actions, pack, 'writing.storyboard', 'zh-Hans', packs.catalog().activeRev, '我的版本')
  const row = { id: 'new', name: '镜头', content: '近景', isEnabled: true }
  await writer.write([row], false)
  packs.replaceModules(writer.pack.id, 'writing.storyboard', 'zh-Hans', [], writer.pack.rev)
  expect(await writer.write([row], false)).toBe('conflict')
  expect(await writer.write([row], true)).toBe('saved')
  expect(packs.capture('writing.storyboard', 'zh-Hans').modules).toHaveLength(0)
  expect(packs.readPackage(writer.pack.id, 'writing.storyboard', 'zh-Hans').modules[0]!.content).toBe('近景')
})

it('checks a lost activation response without repeating the switch or the write', async () => {
  const { actions, packs } = setup()
  const { pack } = packs.capture('writing.storyboard', 'zh-Hans')
  const writer = new ModuleWriter(actions, pack, 'writing.storyboard', 'zh-Hans', packs.catalog().activeRev, '我的版本')
  const activate = vi.spyOn(actions, 'activatePackage').mockImplementationOnce(async (...args) => {
    packs.activatePackage(...args)
    throw new Error('disconnected')
  })
  vi.spyOn(actions, 'catalog').mockRejectedValueOnce(new Error('offline'))
  const writes = vi.spyOn(actions, 'replaceModules')
  expect(await writer.write([], false)).toEqual({ kind: 'unknown' })
  expect(await writer.activateCopy(undefined)).toBe('saved')
  expect(writer.pack.active).toBe(true)
  expect(activate).toHaveBeenCalledOnce()
  expect(writes).toHaveBeenCalledOnce()
})
