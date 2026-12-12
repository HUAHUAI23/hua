import { describe, expect, test } from 'bun:test'

import type { AuthActor } from '../accounts/auth-context'
import { PromptModulesService } from '../agent/services/prompt-modules.service'
import { ScriptPlaybooksService } from '../screenwriting/services/script-playbooks.service'
import { FakePlatformPacksRepository } from '../../test/doubles/admin/fake-platform-packs.repository'
import { FakePromptModulesRepository } from '../../test/doubles/agent/fake-prompt-modules.repository'
import { FakeScreenwritingPlaybooksRepository } from '../../test/doubles/screenwriting/fake-screenwriting-playbooks.repository'
import { PlatformPacksService } from './platform-packs.service'

const admin: AuthActor = { accountId: 'account_1', role: 'admin', userId: 'user_1' }

/**
 * The point of the whole mechanism: what an ordinary account reads as
 * "the system pack" has to change when an admin promotes one, and has
 * to change back on reset. Both packs resolve their system content from
 * compiled code, so these are the only two places where that holds.
 */
const wire = () => {
  const platformPacks = new PlatformPacksService(new FakePlatformPacksRepository())
  const prompts = new PromptModulesService(new FakePromptModulesRepository(), platformPacks)
  const playbooks = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository(), false, platformPacks)
  platformPacks.useSources({
    agent: { snapshot: (accountId, packageId) => prompts.promotableSnapshot(accountId, packageId) },
    script: { snapshot: (accountId, playbookId) => playbooks.promotableSnapshot(accountId, playbookId) },
  })
  return { platformPacks, playbooks, prompts }
}

describe('a promoted platform default', () => {
  test('replaces what the agent system package serves, and reset restores it', async () => {
    const { platformPacks, prompts } = wire()
    const shipped = await prompts.listPackageModules('account_1', 'prompt_package_system', 'writing.storyboard', 'zh-Hans', true)
    expect(shipped.items.length).toBeGreaterThan(0)

    const created = await prompts.createPackage('account_1', { description: '', mode: 'system_default', name: '平台候选包' }, true)
    await prompts.replacePackageModules('account_1', created.item.id, 'writing.storyboard', 'zh-Hans', {
      items: [{ content: '推广后的分镜规则。', isEnabled: true, name: '推广规则' }],
    })
    await platformPacks.promote(admin, 'agent_prompt', created.item.id)

    const promoted = await prompts.listPackageModules('account_1', 'prompt_package_system', 'writing.storyboard', 'zh-Hans', true)
    expect(promoted.items.map((module) => module.content)).toEqual(['推广后的分镜规则。'])

    // A chain the promoted package left untouched keeps the compiled
    // modules, so a partial promotion cannot blank one out.
    const untouched = await prompts.listPackageModules('account_1', 'prompt_package_system', 'conversation.general', 'zh-Hans', true)
    expect(untouched.items.length).toBeGreaterThan(0)

    await platformPacks.reset(admin, 'agent_prompt')
    const afterReset = await prompts.listPackageModules('account_1', 'prompt_package_system', 'writing.storyboard', 'zh-Hans', true)
    expect(afterReset.items.map((module) => module.content)).toEqual(shipped.items.map((module) => module.content))
  })

  test('a run captures one default for its whole length', async () => {
    const { platformPacks, prompts } = wire()
    const captured = await prompts.captureRuntimePackage('account_1')
    expect(captured.source).toBe('system')
    const before = captured.modules('writing.storyboard', 'zh-Hans').map((module) => module.content)

    const created = await prompts.createPackage('account_1', { description: '', mode: 'system_default', name: '平台候选包' }, true)
    await prompts.replacePackageModules('account_1', created.item.id, 'writing.storyboard', 'zh-Hans', {
      items: [{ content: '运行开始后才推广的规则。', isEnabled: true, name: '迟来的规则' }],
    })
    await platformPacks.promote(admin, 'agent_prompt', created.item.id)

    // The capture was taken before the promotion, so this run keeps what
    // it started with; the next run picks the new default up.
    expect(captured.modules('writing.storyboard', 'zh-Hans').map((module) => module.content)).toEqual(before)
    const next = await prompts.captureRuntimePackage('account_1')
    expect(next.modules('writing.storyboard', 'zh-Hans').map((module) => module.content))
      .toEqual(['运行开始后才推广的规则。'])
  })

  test('the system script method serves the promoted stages, and reset restores them', async () => {
    const { platformPacks, playbooks } = wire()
    const system = await playbooks.resolveForCreate('account_1', undefined, 'zh-Hans')
    const shipped = await playbooks.resolved('account_1', system)
    expect(shipped.promptSource).toBe('system')
    expect(shipped.stages.length).toBeGreaterThan(0)

    const created = await playbooks.create('account_1', { description: '', locale: 'zh-Hans', mode: 'fork', name: '平台候选方法' }, true)
    await platformPacks.promote(admin, 'script_method', created.id)

    const promoted = await playbooks.resolved('account_1', system)
    expect(promoted.promptSource).toBe('system')
    expect(promoted.stages.map((stage) => stage.stage)).toEqual(
      (await playbooks.resolved('account_1', created.id)).stages.map((stage) => stage.stage),
    )

    await platformPacks.reset(admin, 'script_method')
    expect((await playbooks.resolved('account_1', system)).stages.map((stage) => stage.stage))
      .toEqual(shipped.stages.map((stage) => stage.stage))
  })
})
