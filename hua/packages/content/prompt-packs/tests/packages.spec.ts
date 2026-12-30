/** 包的内容隔离、三段预览、并发和跨版本迁移。 */
import { readFileSync } from 'node:fs'
import { openTestDatabase } from '@hua/db'
import { uuidv7 } from '@hua/ids'
import { createPromptPacksService, PROMPT_PACK_MIGRATIONS } from '@hua/prompt-packs'
import { expect, it, onTestFinished } from 'vitest'

const chain = 'writing.storyboard'
const locale = 'zh-Hans'
const first = { name: '镜头', content: '近景', isEnabled: true }
const second = { name: '节奏', content: '慢切', isEnabled: false }
const info = { name: '我的分镜', description: '制作' }

function setup(legacy = false) {
  const { database, cleanup } = openTestDatabase()
  onTestFinished(cleanup)
  database.registerBackupTable({ table: 'prompt_modules', entityType: 'prompt_module' })
  database.registerBackupTable({ table: 'prompt_packages', entityType: 'prompt_package' })
  if (legacy) {
    const dispose = database.registerMigrations('prompt_packs', PROMPT_PACK_MIGRATIONS.slice(0, 1))
    database.transaction(db => { db.writeSyncable('prompt_modules', {
      id: uuidv7(), chain_key: 'writing.screenplay', locale: 'en', module_key: 'continuity', content: '旧覆盖', enabled: 0,
    }) })
    dispose()
  }
  database.registerMigrations('prompt_packs', PROMPT_PACK_MIGRATIONS)
  return { database, service: createPromptPacksService(database, () => ({ system: '固定前段', output: '固定末段' })) }
}

it('迁移旧覆盖并保持生效，切回内置包删除副本后重启不会再创建', () => {
  const { database, service } = setup(true)
  const active = service.capture('writing.screenplay', 'en')
  expect(active.pack).toMatchObject({ builtin: false, active: true })
  expect(active.modules).toContainEqual(expect.objectContaining({ content: '旧覆盖', isEnabled: false }))
  expect(createPromptPacksService(database).catalog().packages).toHaveLength(2)
  service.activatePackage('builtin', 0, service.catalog().activeRev)
  service.deletePackage(active.pack.id, active.pack.rev)
  expect(createPromptPacksService(database).catalog().packages).toHaveLength(1)
})

it('只读内置包可复制，修改副本不改变源，切换检查选择版本且生效包禁止删除', () => {
  const { service } = setup()
  const { activeRev } = service.catalog()
  const original = service.capture(chain, locale)
  expect(() => { service.deletePackage('builtin', 0) }).toThrow('FORBIDDEN')
  expect(() => service.updatePackage('builtin', info, 0)).toThrow('FORBIDDEN')
  expect(() => service.replaceModules('builtin', chain, locale, [], 0)).toThrow('FORBIDDEN')
  const copy = service.copyPackage('builtin', info.name, 0)
  expect(service.readPackage(copy.id, chain, locale).modules).toEqual(original.modules)
  const result = service.replaceModules(copy.id, chain, locale, [first, second], copy.rev)
  expect(service.capture(chain, locale)).toEqual(original)
  expect(() => service.activatePackage(copy.id, copy.rev, activeRev)).toThrow('REV_CONFLICT')
  service.activatePackage(copy.id, result.view.pack.rev, activeRev)
  expect(() => service.activatePackage('builtin', 0, activeRev)).toThrow('REV_CONFLICT')
  expect(() => { service.deletePackage(copy.id, result.view.pack.rev) }).toThrow('ACTIVE')
  expect(service.catalog().packages.filter(item => item.active).map(item => item.id)).toEqual([copy.id])
  const preview = service.preview(copy.id, chain, locale)
  expect(preview.prompt).toBe([preview.system, preview.modules, preview.output].join('\n\n'))
  expect(preview.prompt).toBe(service.assemble(chain, locale, { system: '固定前段', output: '固定末段' }))
  expect(preview.modules).toContain('近景')
  expect(preview.modules).not.toContain('慢切')
})

it('空包按链和语言保存有序模块，冲突返回两个版本，导入保留内容且不自动激活', () => {
  const { service } = setup()
  const pack = service.createPackage(info)
  expect(pack.moduleCount).toBe(0)
  const { view } = service.replaceModules(pack.id, chain, locale, [first, second], pack.rev)
  const [a, b] = view.modules
  const items = [
    { ...second, key: b!.key, isEnabled: true },
    { ...first, key: a!.key, name: '角度', content: '俯视' },
  ]
  const saved = service.replaceModules(pack.id, chain, locale, items, view.pack.rev)
  expect(saved.view.modules).toMatchObject(items)
  expect(service.replaceModules(pack.id, chain, locale, [second], view.pack.rev))
    .toEqual({ status: 'conflict', view: saved.view, draft: [second] })
  expect(service.updatePackage(pack.id, info, pack.rev)).toMatchObject({ status: 'conflict', draft: info })
  const renamed = service.updatePackage(pack.id, { ...info, name: '新名称' }, saved.view.pack.rev)
  expect(() => service.replaceModules(pack.id, chain, locale, [items[0]!, items[0]!], renamed.pack.rev)).toThrow('INVALID_INPUT')
  const data = service.exportPackage(pack.id)
  const imported = service.importPackage(data)
  expect(imported).toMatchObject({ active: false, name: '新名称', moduleCount: 2 })
  expect(service.exportPackage(imported.id)).toBe(data)
  expect(service.readPackage(imported.id, chain, 'en').modules).toEqual([])
  expect(() => service.importPackage(data.replace('"name":', '"system":"伪造","name":'))).toThrow('INVALID_INPUT')
  expect(service.replaceModules(pack.id, chain, locale, [], renamed.pack.rev).view.modules).toEqual([])
  expect(service.readPackage(imported.id, chain, locale).modules).toHaveLength(2)
})

it('精简包须显式激活，重复导入、切换与重启不覆盖我的版本', () => {
  const { database, service } = setup()
  const file = readFileSync(new URL('../compact.json', import.meta.url), 'utf8')
  const compact = service.importPackage(file)
  expect(compact.active).toBe(false)
  expect(service.capture(chain, locale).pack.id).toBe('builtin')
  const mine = service.copyPackage('builtin', '我的版本', 0)
  service.replaceModules(mine.id, chain, locale, [first, second], mine.rev)
  const saved = service.readPackage(mine.id, chain, locale)
  service.activatePackage(mine.id, saved.pack.rev, service.catalog().activeRev)
  const before = service.exportPackage(mine.id)
  const again = service.importPackage(file)
  expect(again.name).toBe(compact.name)
  expect(again.id).not.toBe(compact.id)
  expect(service.capture(chain, locale).pack.id).toBe(mine.id)
  const { activeRev } = service.catalog()
  service.activatePackage(compact.id, compact.rev, activeRev)
  expect(() => service.activatePackage(again.id, again.rev, activeRev)).toThrow('REV_CONFLICT')
  const restarted = createPromptPacksService(database)
  expect(restarted.capture(chain, locale).pack.id).toBe(compact.id)
  expect(restarted.exportPackage(mine.id)).toBe(before)
  restarted.activatePackage(mine.id, saved.pack.rev, restarted.catalog().activeRev)
  expect(restarted.capture(chain, locale).modules).toEqual(saved.modules)
})
