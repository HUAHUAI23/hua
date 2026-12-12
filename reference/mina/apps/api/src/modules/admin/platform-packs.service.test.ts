import { describe, expect, test } from 'bun:test'

import type { AuthActor } from '../accounts/auth-context'
import { FakePlatformPacksRepository } from '../../test/doubles/admin/fake-platform-packs.repository'
import { PlatformPacksService, type AgentPackSnapshot, type PlatformPackSources } from './platform-packs.service'

const admin: AuthActor = { accountId: 'account_1', role: 'admin', userId: 'user_1' }
const member: AuthActor = { accountId: 'account_1', role: 'user', userId: 'user_2' }

const agentSnapshot = (): AgentPackSnapshot => ({
  byLocale: {
    'en': { 'writing.storyboard': [{ content: 'English rule.', isEnabled: true, name: 'Rule' }] },
    'zh-Hans': { 'writing.storyboard': [{ content: '中文规则。', isEnabled: true, name: '规则' }] },
  },
  name: '平台候选包',
})

const setup = (sources: PlatformPackSources = {
  agent: { snapshot: async () => agentSnapshot() },
  script: {
    snapshot: async () => ({
      byLocale: { 'zh-Hans': { modules: [{ key: 'm1' }], stageOrder: [1, 2], stages: [{ stage: 1 }, { stage: 2 }] } },
      name: '平台候选方法',
    }),
  },
}) => {
  const repository = new FakePlatformPacksRepository()
  return { repository, service: new PlatformPacksService(repository, sources) }
}

describe('PlatformPacksService', () => {
  test('a free chat default is a complete snapshot, and reset restores compiled defaults', async () => {
    let body = 'First prompt'
    const { service } = setup({ freeChat: { snapshot: async (accountId, packId) => accountId === admin.accountId && packId === 'personal'
      ? { version: 'mina.free-chat-pack.v1', pack: { name: 'Creative pack', description: '' }, presets: [{ name: 'Writer', summary: '', systemPrompt: body }] }
      : undefined } })
    const status = await service.promote(admin, 'free_chat', 'personal')
    expect(status.moduleCount).toBe(1)
    body = 'Edited later'
    expect((await service.freeChatOverride())?.presets[0]?.systemPrompt).toBe('First prompt')
    await service.promote(admin, 'free_chat', 'personal')
    expect((await service.freeChatOverride())?.presets[0]?.systemPrompt).toBe('Edited later')
    await expect(service.promote({ ...admin, role: 'operator' }, 'free_chat', 'personal')).rejects.toMatchObject({ status: 403 })
    await expect(service.promote(admin, 'free_chat', 'someone-elses-pack')).rejects.toMatchObject({ status: 404 })
    await service.reset(admin, 'free_chat')
    expect(await service.freeChatOverride()).toBeUndefined()
  })

  test('free chat promotion rejects empty content and duplicate names', async () => {
    let presets = [{ name: 'Writer', summary: '', systemPrompt: '' }]
    const { service } = setup({ freeChat: { snapshot: async () => ({ version: 'mina.free-chat-pack.v1', pack: { name: 'Pack', description: '' }, presets }) } })
    await expect(service.promote(admin, 'free_chat', 'personal')).rejects.toMatchObject({ status: 422 })
    presets = [{ name: 'Writer', summary: '', systemPrompt: 'Content' }, { name: 'Writer', summary: '', systemPrompt: 'Another' }]
    await expect(service.promote(admin, 'free_chat', 'personal')).rejects.toMatchObject({ status: 422 })
  })

  test('reports all packs as shipped defaults before anything is promoted', async () => {
    const { service } = setup()
    const items = await service.list(admin)
    expect(items.map((item) => item.kind)).toEqual(['agent_prompt', 'script_method', 'free_chat'])
    expect(items.every((item) => !item.isOverridden)).toBe(true)
    expect(await service.agentOverrides()).toBeUndefined()
    expect(await service.scriptOverride('zh-Hans')).toBeUndefined()
  })

  test('promoting records provenance and every locale the package defines', async () => {
    const { service } = setup()
    const status = await service.promote(admin, 'agent_prompt', 'package_1')

    expect(status.isOverridden).toBe(true)
    expect(status.locales).toEqual(['en', 'zh-Hans'])
    expect(status.moduleCount).toBe(2)
    expect(status.sourceName).toBe('平台候选包')
    expect(status.sourcePackageId).toBe('package_1')
    expect(status.promotedByUserId).toBe('user_1')
    expect((await service.agentOverrides())?.['zh-Hans']?.['writing.storyboard']?.[0]?.content).toBe('中文规则。')
  })

  test('a script method promotes only the locale it was authored in', async () => {
    const { service } = setup()
    const status = await service.promote(admin, 'script_method', 'playbook_1')
    expect(status.locales).toEqual(['zh-Hans'])
    // English keeps the compiled method rather than inheriting a method
    // that says nothing about how the English pipeline should run.
    expect(await service.scriptOverride('en')).toBeUndefined()
    expect((await service.scriptOverride('zh-Hans'))?.stageOrder).toEqual([1, 2])
  })

  test('promoting again replaces the default rather than stacking on it', async () => {
    const { repository, service } = setup()
    await service.promote(admin, 'agent_prompt', 'package_1')
    await service.promote(admin, 'agent_prompt', 'package_2')
    expect((await repository.list()).filter((record) => record.kind === 'agent_prompt')).toHaveLength(1)
    expect((await service.list(admin)).find((item) => item.kind === 'agent_prompt')?.sourcePackageId).toBe('package_2')
  })

  test('reset returns the pack to the compiled sources and leaves the other alone', async () => {
    const { service } = setup()
    await service.promote(admin, 'agent_prompt', 'package_1')
    await service.promote(admin, 'script_method', 'playbook_1')

    const status = await service.reset(admin, 'agent_prompt')
    expect(status.isOverridden).toBe(false)
    expect(await service.agentOverrides()).toBeUndefined()
    expect(await service.scriptOverride('zh-Hans')).toBeDefined()
  })

  test('an empty package cannot become the platform default', async () => {
    const { service } = setup({
      agent: { snapshot: async () => ({ byLocale: {}, name: '空包' }) },
      script: { snapshot: async () => ({ byLocale: {}, name: '空方法' }) },
    })
    await expect(service.promote(admin, 'agent_prompt', 'package_1')).rejects.toMatchObject({
      code: 'PLATFORM_PACK_EMPTY',
      status: 422,
    })
  })

  test('a package that is not promotable reports not found', async () => {
    const { service } = setup({
      agent: { snapshot: async () => undefined as never },
      script: { snapshot: async () => undefined as never },
    })
    await expect(service.promote(admin, 'agent_prompt', 'prompt_package_system')).rejects.toMatchObject({
      code: 'PLATFORM_PACK_SOURCE_NOT_FOUND',
      status: 404,
    })
  })

  test('every write and the listing require an administrator', async () => {
    const { service } = setup()
    await expect(service.list(member)).rejects.toMatchObject({ status: 403 })
    await expect(service.promote(member, 'agent_prompt', 'package_1')).rejects.toMatchObject({ status: 403 })
    await expect(service.reset(member, 'agent_prompt')).rejects.toMatchObject({ status: 403 })
  })
})
