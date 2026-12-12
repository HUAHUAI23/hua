import { describe,expect,test } from 'bun:test'

import { FakeScreenwritingRepository } from '../../../test/doubles/screenwriting/fake-screenwriting.repository'
import { ScriptsService } from './scripts.service'
import { ScriptPlaybooksService } from './script-playbooks.service'
import { FakeScreenwritingPlaybooksRepository } from '../../../test/doubles/screenwriting/fake-screenwriting-playbooks.repository'

describe('ScriptsService', () => {
  test('binds the account default playbook and validates an explicit playbook', async () => {
    const repository = new FakeScreenwritingRepository()
    const playbooks = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
    const preferred = await playbooks.create('account-a', { description: '', mode: 'fork', name: 'House' })
    await playbooks.setDefault('account-a', preferred.id)
    const service = new ScriptsService(repository, undefined, playbooks)
    expect((await service.create('account-a', undefined, { locale: 'en', title: 'Default' })).playbookId).toBe(preferred.id)
    await expect(service.create('account-b', undefined, { locale: 'en', playbookId: preferred.id, title: 'Wrong account' }))
      .rejects.toMatchObject({ code: 'SCRIPT_PLAYBOOK_NOT_FOUND' })
  })
  test('default changes affect new scripts but not scripts already bound to the prior method', async () => {
    const repository = new FakeScreenwritingRepository()
    const playbooks = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
    const first = await playbooks.create('account-a', { description: '', mode: 'fork', name: 'First' })
    const second = await playbooks.create('account-a', { description: '', mode: 'fork', name: 'Second' })
    await playbooks.setDefault('account-a', first.id)
    const service = new ScriptsService(repository, undefined, playbooks)

    const earlier = await service.create('account-a', undefined, { locale: 'en', title: 'Earlier' })
    await playbooks.setDefault('account-a', second.id)
    const later = await service.create('account-a', undefined, { locale: 'en', title: 'Later' })

    expect(earlier.playbookId).toBe(first.id)
    expect(later.playbookId).toBe(second.id)
    expect((await playbooks.resolve('account-a', await service.get('account-a', earlier.id))).playbookId).toBe(first.id)
  })
  test('keeps scripts account-isolated and materializes stable episode slots independently of prose', async () => {
    const repository = new FakeScreenwritingRepository()
    const service = new ScriptsService(repository)
    const script = await service.create('account-a', 'user-a', {
      initialInput: 'idea', locale: 'zh-Hans', title: 'My script',
    })
    await repository.updateScript({
      accountId: 'account-a', scriptId: script.id, timestamp: new Date().toISOString(), totalEpisodes: 2,
    })
    await repository.createDocument({
      accountId: 'account-a',
      content: '## Plan [sec_plan]\ntotal: 2\n#ep 1 [ep_a001]\ntitle: One\nsize: large\nsequence: 1\n---\nA\n#ep 2 [ep_a002]\ntitle: Two\nsize: small\nsequence: 2\n---\nB',
      docType: 'episode_plan', id: 'plan-a', scriptId: script.id, timestamp: new Date().toISOString(),
      title: 'Plan', versionId: 'plan-v1',
    })
    const episodes = await service.materializeEpisodes('account-a', script.id)
    expect(episodes.map((episode) => [episode.number, episode.title, episode.size])).toEqual([
      [1, '第 1 集', undefined], [2, '第 2 集', undefined],
    ])
    expect(await service.materializeEpisodes('account-a', script.id)).toHaveLength(2)
    await expect(service.get('account-b', script.id)).rejects.toMatchObject({ code: 'SCRIPT_NOT_FOUND' })
  })

  test('updates to a script preserve the method package selected at creation', async () => {
    const repository = new FakeScreenwritingRepository()
    const playbooks = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
    const selected = await playbooks.create('account-a', { description: '', mode: 'fork', name: 'Selected method' })
    const service = new ScriptsService(repository, undefined, playbooks)
    const script = await service.create('account-a', undefined, { locale: 'en', playbookId: selected.id, title: 'Bound' })
    const updated = await service.update('account-a', script.id, { title: 'Edited title' })
    expect(updated).toMatchObject({ playbookId: selected.id, title: 'Edited title' })
  })

  test('exports only finalized episode screenplays and preserves author formatting', async () => {
    const repository = new FakeScreenwritingRepository()
    const service = new ScriptsService(repository)
    const script = await service.create('account-a', undefined, { locale: 'en', title: 'Export' })
    await repository.updateScript({ accountId: 'account-a', scriptId: script.id, timestamp: new Date().toISOString(), totalEpisodes: 1 })
    const [episode] = await repository.createEpisodes({
      accountId: 'account-a', episodes: [{ id: 'ep-a', number: 1, scriptId: script.id, title: 'Pilot' }], timestamp: new Date().toISOString(),
    })
    if (!episode) throw new Error('episode missing')
    const document = await repository.createDocument({
      accountId: 'account-a', content: '<!-- phase: pressure -->\nINT. ROOM\nAlex: Go.', docType: 'episode_screenplay',
      episodeId: episode.id, id: 'doc-a', scriptId: script.id, timestamp: new Date().toISOString(), title: 'Pilot', versionId: 'v1',
    })
    await expect(service.export('account-a', script.id, 1)).rejects.toMatchObject({ code: 'SCRIPT_EPISODE_NOT_FINALIZED' })
    const outline = await repository.createDocument({ accountId: 'account-a', scriptId: script.id, episodeId: episode.id, docType: 'episode_beatsheet', id: 'outline-a', title: 'Outline', content: 'Go home.', versionId: 'outline-v1', timestamp: new Date().toISOString() })
    await repository.finalizeDocument({ accountId: 'account-a', documentId: outline.id, timestamp: new Date().toISOString() })
    await repository.finalizeDocument({ accountId: 'account-a', documentId: document.id, timestamp: new Date().toISOString() })
    const exported = await service.export('account-a', script.id, 1)
    expect(exported.content).toContain('# 第1集 · Pilot')
    expect(exported.content).toContain(document.content)
  })
})

test('author material updates preserve free text and reject a concurrent edit', async () => {
  const repository = new FakeScreenwritingRepository(), service = new ScriptsService(repository)
  const script = await service.create('account-a', undefined, { initialInput: '原始材料', locale: 'zh-Hans', title: '素材' })
  const updated = await service.update('account-a', script.id, { initialInput: '@人物\n没有标记协议\n😀', expectedUpdatedAt: script.updatedAt })
  expect(updated.initialInput).toBe('@人物\n没有标记协议\n😀')
  await expect(service.update('account-a', script.id, { initialInput: '过期覆盖', expectedUpdatedAt: script.updatedAt })).rejects.toMatchObject({ code: 'SCRIPT_MATERIAL_CHANGED' })
  expect((await service.get('account-a', script.id)).initialInput).toBe(updated.initialInput)
})
