import { describe, expect, test } from 'bun:test'
import { PromptModulesService, SYSTEM_PROMPT_PACKAGE_ID } from './prompt-modules.service'
import { FakePromptModulesRepository } from '../../../test/doubles/agent/fake-prompt-modules.repository'

const fixture = () => new PromptModulesService(new FakePromptModulesRepository())
const createInput = { name: 'Personal', description: '', mode: 'system_default' as const }

describe('prompt package privacy and runtime selection', () => {
  test('system packages are invisible to users and visible to admins without creating account copies', async () => {
    const service = fixture()
    expect((await service.listPackages('a')).items).toEqual([])
    expect((await service.listPackages('a', true)).items).toMatchObject([{ id: SYSTEM_PROMPT_PACKAGE_ID, isSystem: true, isActive: true }])
    expect((await service.listPackages('a', true)).items).toHaveLength(1)
    expect((await service.listActiveModules('a', 'conversation.general', 'en')).items.length).toBeGreaterThan(0)
  })

  test('direct system module, preview and export reads require administrator role', async () => {
    const service = fixture()
    for (const read of [
      () => service.listPackageModules('a', SYSTEM_PROMPT_PACKAGE_ID, 'conversation.general', 'en'),
      () => service.previewPackage('a', SYSTEM_PROMPT_PACKAGE_ID, 'conversation.general', 'en'),
      () => service.exportPackage('a', SYSTEM_PROMPT_PACKAGE_ID),
    ]) await expect(read()).rejects.toMatchObject({ status: 404 })
    expect((await service.previewPackage('a', SYSTEM_PROMPT_PACKAGE_ID, 'conversation.general', 'en', true)).prompt.length).toBeGreaterThan(0)
  })

  test('all system writes are rejected, including suggested changes', async () => {
    const service = fixture()
    for (const write of [
      () => service.updatePackage('a', SYSTEM_PROMPT_PACKAGE_ID, { name: 'Stolen' }),
      () => service.deletePackage('a', SYSTEM_PROMPT_PACKAGE_ID),
      () => service.activatePackage('a', SYSTEM_PROMPT_PACKAGE_ID),
      () => service.deactivatePackage('a', SYSTEM_PROMPT_PACKAGE_ID),
      () => service.replacePackageModules('a', SYSTEM_PROMPT_PACKAGE_ID, 'conversation.general', 'en', { items: [] }),
      () => service.appendSuggestion('a', 'en', { chainKey: 'conversation.general', name: 'Rule', content: 'secret' }),
    ]) await expect(write()).rejects.toMatchObject({ status: 403 })
  })

  test('users cannot request system copies through any legacy create mode', async () => {
    const service = fixture()
    for (const mode of ['system_default', 'copy_active', 'blank'] as const) {
      const { item } = await service.createPackage('a', { ...createInput, mode })
      expect(item.isActive).toBe(false)
      expect((await service.exportPackage('a', item.id)).data.chains.every(chain => chain.locales.en.length === 0 && chain.locales['zh-Hans'].length === 0)).toBe(true)
    }
  })

  test('administrators create editable snapshots from the system package', async () => {
    const service = fixture()
    const { item } = await service.createPackage('a', createInput, true)
    expect(item.isSystem).toBe(false)
    expect(item.moduleCount).toBeGreaterThan(0)
    await service.replacePackageModules('a', item.id, 'conversation.general', 'en', { items: [] })
    expect((await service.listPackageModules('a', item.id, 'conversation.general', 'en', true)).items).toEqual([])
    expect((await service.listPackageModules('a', SYSTEM_PROMPT_PACKAGE_ID, 'conversation.general', 'en', true)).items.length).toBeGreaterThan(0)
  })

  test('activation selects only personal content; captured scopes survive edits and deactivation', async () => {
    const service = fixture()
    const { item } = await service.createPackage('a', createInput)
    const system = await service.captureRuntimePackage('a')
    expect(system.source).toBe('system')
    await service.replacePackageModules('a', item.id, 'conversation.general', 'en', { items: [{ name: 'Mine', content: 'MY PRIVATE PROMPT', isEnabled: true }] })
    await service.activatePackage('a', item.id)
    const own = await service.captureRuntimePackage('a')
    expect(own.source).toBe('user')
    expect(own.modules('conversation.general', 'en').map(item => item.content)).toEqual(['MY PRIVATE PROMPT'])
    expect(own.modules('conversation.general', 'zh-Hans')).toEqual([])
    await service.replacePackageModules('a', item.id, 'conversation.general', 'en', { items: [] })
    expect((await service.listActiveModules('a', 'conversation.general', 'en')).items).toEqual([])
    await service.deactivatePackage('a', item.id)
    expect((await service.captureRuntimePackage('a')).source).toBe('system')
    expect(own.modules('conversation.general', 'en')[0]?.content).toBe('MY PRIVATE PROMPT')
    expect(system.source).toBe('system')
  })

  test('personal reads stay account-scoped and cannot expose protocol defaults in previews', async () => {
    const service = fixture()
    const { item } = await service.createPackage('a', createInput)
    expect((await service.previewPackage('a', item.id, 'conversation.general', 'en')).prompt).toBe('')
    await expect(service.listPackageModules('b', item.id, 'conversation.general', 'en')).rejects.toMatchObject({ status: 404 })
  })
})
