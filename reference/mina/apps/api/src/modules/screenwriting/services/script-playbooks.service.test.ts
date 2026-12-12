import { expect,test } from 'bun:test'

import { FakeScreenwritingPlaybooksRepository } from '../../../test/doubles/screenwriting/fake-screenwriting-playbooks.repository'
import { FakeScreenwritingRepository } from '../../../test/doubles/screenwriting/fake-screenwriting.repository'
import { ScriptPlaybooksService } from './script-playbooks.service'
import { ScriptsService } from './scripts.service'
import type { ScriptRecord } from '../screenwriting.repository'
import { resolveScriptPlaybook } from '../capability/playbook-resolution'

test('playbook library initializes one read-only system default for administrators idempotently', async () => {
  const service = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
  const first = await service.list('account-a', 'zh-Hans', true)
  const second = await service.list('account-a', 'zh-Hans', true)

  expect(first).toHaveLength(1)
  expect(first[0]).toMatchObject({ isDefault: true, name: 'Mina Method' })
  expect(second.map((item) => item.id)).toEqual(first.map((item) => item.id))
  expect(await service.resolveForCreate('account-a')).toBe(first[0]!.id)
})

test('a method keeps the seed language chosen at initialization', async () => {
  const service = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
  const [playbook] = await service.list('account-a', 'en', true)
  expect(playbook?.locale).toBe('en')
  expect((await service.stage('account-a', playbook!.id, 'zh-Hans', 1)).locale).toBe('en')
  expect((await service.module('account-a', playbook!.id, 'zh-Hans', 'M01')).item.locale).toBe('en')
})

test('method choices keep the account default marker separate from the selectable system package', async () => {
  const service = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
  const [system] = await service.list('account-a', 'en', true)
  const personal = await service.create('account-a', { description: '', mode: 'blank', name: 'My method', locale: 'en' })
  await service.setDefault('account-a', personal.id)

  const page = await service.choices('account-a', { limit: 20 }, 'en')

  expect(page.defaultItem).toMatchObject({ id: personal.id, isDefault: true })
  expect(page.items).toEqual(expect.arrayContaining([
    expect.objectContaining({ id: system!.id, isDefault: false, source: 'system' }),
    expect.objectContaining({ id: personal.id, isDefault: true, source: 'own' }),
  ]))
})

test('runtime method resolution checks a lightweight revision and only reloads content after edits', async () => {
  const repository = new FakeScreenwritingPlaybooksRepository()
  const playbooks = new ScriptPlaybooksService(repository)
  const method = await playbooks.create('account-a', { description: '', mode: 'blank', name: 'Cached method', locale: 'en' })
  const scripts = new ScriptsService(new FakeScreenwritingRepository(), undefined, playbooks)
  const script = await scripts.create('account-a', undefined, { locale: 'en', playbookId: method.id, title: 'Cache check' }) as ScriptRecord
  let stageReads = 0
  const readStages = repository.listStageOverrides.bind(repository)
  repository.listStageOverrides = async (...args) => { stageReads += 1; return readStages(...args) }
  const pinned = await playbooks.resolve('account-a', script)

  expect(await playbooks.resolveIfChanged('account-a', script, pinned)).toBeUndefined()
  const afterFirstResolution = stageReads
  expect(await playbooks.resolveIfChanged('account-a', script, pinned)).toBeUndefined()
  expect(stageReads).toBe(afterFirstResolution)

  const changedStage = { ...pinned.stages[0]!, instruction: 'Updated prompt text.' }
  await playbooks.saveStage('account-a', method.id, changedStage)
  const beforeChangedResolution = stageReads
  const updated = await playbooks.resolveIfChanged('account-a', script, pinned)
  expect(updated?.fingerprint).not.toBe(pinned.fingerprint)
  expect(updated?.stages[0]?.instruction).toBe('Updated prompt text.')
  expect(stageReads).toBe(beforeChangedResolution + 1)
})

test('market method prompts are reused until the approved listing version changes', async () => {
  const repository = new FakeScreenwritingPlaybooksRepository()
  const method = await repository.create({ accountId: 'account-a', description: '', id: 'market-method', locale: 'en', name: 'Market method', timestamp: new Date().toISOString() })
  repository.playbooks.set(method.id, { ...method, marketRef: { listingId: 'listing-a', purchaseId: 'purchase-a', trial: false } })
  let versionId = 'version-a'
  let resolveCalls = 0
  let content = resolveScriptPlaybook('en')
  const market = {
    async revision() { return { versionId, visibility: 'public' as const } },
    async resolve() {
      resolveCalls += 1
      return { ...content, stageOrder: content.stages.map(stage => stage.stage), versionId, visibility: 'public' as const }
    },
    async describe() { return new Map() },
  }
  const playbooks = new ScriptPlaybooksService(repository, false, undefined, market)
  const scripts = new ScriptsService(new FakeScreenwritingRepository(), undefined, playbooks)
  const script = await scripts.create('account-a', undefined, { locale: 'en', playbookId: method.id, title: 'Market version' }) as ScriptRecord
  const pinned = await playbooks.resolve('account-a', script)
  const initialResolveCalls = resolveCalls

  expect(await playbooks.resolveIfChanged('account-a', script, pinned)).toBeUndefined()
  expect(resolveCalls).toBe(initialResolveCalls)

  versionId = 'version-b'
  content = { ...content, stages: content.stages.map((stage, index) => index === 0 ? { ...stage, instruction: 'Market update.' } : stage) }
  const updated = await playbooks.resolveIfChanged('account-a', script, pinned)
  expect(updated?.stages[0]?.instruction).toBe('Market update.')
  expect(resolveCalls).toBe(initialResolveCalls + 1)
})

test('an unavailable account default keeps the established platform fallback for new scripts', async () => {
  const repository = new FakeScreenwritingPlaybooksRepository()
  const service = new ScriptPlaybooksService(repository)
  const playbook = await service.create('account-a', { description: '', mode: 'blank', name: 'Purchased method', locale: 'en' })
  repository.playbooks.set(playbook.id, {
    ...playbook,
    marketRef: { listingId: 'listing-a', purchaseId: 'purchase-a', trial: false },
  })
  await repository.setDefault('account-a', playbook.id, new Date().toISOString())

  await expect(service.resolveForCreate('account-a')).resolves.toBe(playbook.id)
  await expect(service.resolveForCreate('account-a', playbook.id)).rejects.toMatchObject({ code: 'MARKET_LISTING_UNAVAILABLE' })
})

test('trial-only market shells cannot be bound to ordinary scripts', async () => {
  const repository = new FakeScreenwritingPlaybooksRepository()
  const service = new ScriptPlaybooksService(repository)
  const playbook = await service.create('account-a', { description: '', mode: 'blank', name: 'Trial method', locale: 'en' })
  repository.playbooks.set(playbook.id, {
    ...playbook,
    marketRef: { listingId: 'listing-a', purchaseId: null, trial: true },
  })

  await expect(service.resolveForCreate('account-a', playbook.id)).rejects.toMatchObject({ code: 'SCRIPT_METHOD_LOCKED', status: 409 })
})

test('method choice metadata uses market shells without resolving prompt content', async () => {
  const repository = new FakeScreenwritingPlaybooksRepository()
  const market = {
    async resolve() { throw new Error('choice listing must not load method prompts') },
    async describe(_accountId: string, refs: ReadonlyArray<{ packageId: string; listingId: string }>) {
      return new Map(refs.map(ref => [ref.packageId, {
        listingId: ref.listingId, title: 'Private market method', sellerName: 'Seller', visibility: 'hidden' as const, usable: true,
      }]))
    },
  }
  const service = new ScriptPlaybooksService(repository, false, undefined, market)
  const method = await repository.create({ accountId: 'account-a', description: 'Saved shell', id: 'playbook-market', locale: 'en', name: 'Saved name', timestamp: new Date().toISOString() })
  repository.playbooks.set(method.id, { ...method, marketRef: { listingId: 'listing-a', purchaseId: 'purchase-a', trial: false } })

  const choices = await service.choices('account-a', { search: 'Saved', limit: 20 }, 'en')

  expect(choices.items).toEqual([expect.objectContaining({
    available: true, name: 'Private market method', privatePrompts: true, readable: false, source: 'market',
  })])
})

test('administrator copies store complete editable modules without builtin fallback', async () => {
  const service = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
  const playbook = await service.create('account-a', { description: '', mode: 'fork', name: 'Custom' }, true)
  const m15 = (await service.module('account-a', playbook.id, 'zh-Hans', 'M15')).item
  await service.saveModule('account-a', playbook.id, { ...m15, body: 'custom M15' })
  expect((await service.module('account-a', playbook.id, 'zh-Hans', 'M15')).item.body).toBe('custom M15')
  expect((await service.module('account-a', playbook.id, 'zh-Hans', 'M14')).item.source).toBe('override')
})

test('playbook JSON export and import preserve resolved stage and module overrides', async () => {
  const service = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
  const source = await service.create('account-a', { description: 'portable', mode: 'fork', name: 'Source' }, true)
  const m15 = (await service.module('account-a', source.id, 'en', 'M15')).item
  await service.saveModule('account-a', source.id, { ...m15, body: 'portable module body' })
  const stage = await service.stage('account-a', source.id, 'en', 1)
  await service.saveStage('account-a', source.id, { ...stage, openingMessage: 'Describe your story or click Run.' })

  const exported = await service.export('account-a', source.id, 'en')
  const imported = await service.import('account-a', { ...exported, name: 'Imported' })

  expect((await service.module('account-a', imported.id, 'en', 'M15')).item.body).toBe('portable module body')
  expect((await service.stage('account-a', imported.id, 'en', 3)).steps).toHaveLength(6)
  expect((await service.stage('account-a', imported.id, 'en', 1)).openingMessage).toBe('Describe your story or click Run.')
})

test('module deletion protects stage references and supports initial and custom modules', async () => {
  const service = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
  const playbook = await service.create('account-a', { description: '', mode: 'fork', name: 'Editable copy' }, true)
  const linked = await service.stage('account-a', playbook.id, 'en', 4)
  await service.saveStage('account-a', playbook.id, { ...linked, steps: linked.steps.map(step => ({ ...step, modules: ['M41'] })) })
  await expect(service.deleteModule('account-a', playbook.id, 'en', 'M41'))
    .rejects.toMatchObject({ code: 'SCRIPT_PLAYBOOK_MODULE_IN_USE' })

  const stage = await service.stage('account-a', playbook.id, 'en', 4)
  await service.saveStage('account-a', playbook.id, {
    ...stage,
    steps: stage.steps.map((step) => ({
      ...step,
      modules: step.modules.filter((key) => key !== 'M41'),
      mayActivate: step.mayActivate.filter((key) => key !== 'M41'),
    })),
  })
  await service.deleteModule('account-a', playbook.id, 'en', 'M41')
  await expect(service.module('account-a', playbook.id, 'en', 'M41'))
    .rejects.toMatchObject({ code: 'SCRIPT_PLAYBOOK_MODULE_NOT_FOUND' })

  const imported = await service.import('account-a', { ...await service.export('account-a', playbook.id, 'en'), name: 'Disabled stays disabled' })
  await expect(service.module('account-a', imported.id, 'en', 'M41')).rejects.toMatchObject({ code: 'SCRIPT_PLAYBOOK_MODULE_NOT_FOUND' })

  const m40 = (await service.module('account-a', playbook.id, 'en', 'M40')).item
  await service.saveModule('account-a', playbook.id, {
    ...m40,
    key: 'X_custom_review',
    name: 'Custom review',
    source: 'custom',
  })
  await service.deleteModule('account-a', playbook.id, 'en', 'X_custom_review')
  await expect(service.module('account-a', playbook.id, 'en', 'X_custom_review'))
    .rejects.toMatchObject({ code: 'SCRIPT_PLAYBOOK_MODULE_NOT_FOUND' })
})

test('a user method round-trips arbitrary keys, prompts and stage order', async () => {
  const service = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
  const original = await service.create('account-a', { description: '', mode: 'fork', name: 'Editable copy' }, true)
  const resolved = await service.resolved('account-a', original.id)
  const body = '作者自定方法：用 ◎ 和 $schema 表达，保留任何人物属性；不需要平台字符。'
  const custom = { ...resolved.modules[0]!, key: '我的·方法✨', body, stage: 87, source: 'custom' as const }
  await service.saveModule('account-a', original.id, custom)
  const stages = [
    { ...resolved.stages[0]!, stage: 87, title: '人物先行', openingMessage: '先讨论人物，再整理故事。', instruction: body, steps: resolved.stages[0]!.steps.map(step => ({ ...step, modules: [custom.key], mayActivate: [] })) },
    ...resolved.stages.slice(-2),
  ]
  const current = await service.get('account-a', original.id)
  await service.saveWorkflow('account-a', original.id, { expectedRevision: current.revision, stages })
  const exported = await service.export('account-a', original.id, 'zh-Hans')
  expect(exported.format).toBe('mina.script-playbook.v4')
  const imported = await service.import('account-b', { ...exported, name: '自由方法副本' })
  const copy = await service.resolved('account-b', imported.id)
  expect(copy.stages.map(stage => stage.stage)).toEqual([87, 3, 4])
  expect(copy.stages[0]).toMatchObject({ instruction: body, openingMessage: '先讨论人物，再整理故事。' })
  expect(copy.modules.find(module => module.key === custom.key)).toMatchObject({ source: 'custom', body })
  // Stage order is the author's choice; a method without any stage is not a method.
  expect((await service.previewImport('account-b', { ...exported, name: '倒序也可以', stages: [...exported.stages].reverse() })).valid).toBe(true)
  expect((await service.previewImport('account-b', { ...exported, name: '空方法', stages: [] })).valid).toBe(false)
})

test('ordinary creation stays empty and requires explicit activation to replace the system method', async () => {
  const service = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
  expect(await service.list('a')).toEqual([])
  const systemId = await service.resolveForCreate('a')
  const own = await service.create('a', { name: 'Empty', description: '', mode: 'fork' })
  const resolved = await service.resolved('a', own.id)
  expect(resolved.promptSource).toBe('user')
  expect(resolved.modules).toEqual([])
  expect(resolved.stages.map(stage => stage.instruction)).toEqual([''])
  expect(resolved.stages.flatMap(stage => stage.steps).every(step => !step.instruction)).toBe(true)
  expect(await service.resolveForCreate('a')).toBe(systemId)
  await service.setDefault('a', own.id)
  expect(await service.resolveForCreate('a')).toBe(own.id)
  await service.deactivate('a', own.id)
  expect(await service.resolveForCreate('a')).toBe(systemId)
  expect((await service.resolved('a', systemId)).promptSource).toBe('system')
})

test('a new method starts blank for administrators too; building on the system method is an explicit copy', async () => {
  const service = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
  const systemId = await service.resolveForCreate('a')
  const blank = await service.create('a', { name: 'Blank', description: '', mode: 'blank' }, true)
  const empty = await service.resolved('a', blank.id)
  expect(empty.modules).toEqual([])
  expect(empty.stages).toHaveLength(1)
  const copy = await service.create('a', { name: 'Copy', description: '', mode: 'fork', sourceId: systemId }, true)
  const copied = await service.resolved('a', copy.id), system = await service.resolved('a', systemId)
  expect(copied.stages.map(stage => stage.steps.map(step => step.title))).toEqual(system.stages.map(stage => stage.steps.map(step => step.title)))
  const used = new Set(system.stages.flatMap(stage => stage.steps.flatMap(step => [...step.modules, ...step.mayActivate])))
  expect(copied.modules.map(module => module.key)).toEqual(system.modules.filter(module => used.has(module.key)).map(module => module.key))
})

test('system methods cannot be copied by users or mutated by any caller', async () => {
  const service = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
  const systemId = await service.resolveForCreate('a')
  const snapshot = await service.resolved('a', systemId)
  await expect(service.requireVisible('a', systemId)).rejects.toMatchObject({ status: 404 })
  await expect(service.create('a', { name: 'Steal', description: '', mode: 'fork', sourceId: systemId })).rejects.toMatchObject({ status: 404 })
  for (const write of [
    () => service.update('a', systemId, { name: 'Changed' }),
    () => service.delete('a', systemId),
    () => service.setDefault('a', systemId),
    () => service.deactivate('a', systemId),
    () => service.saveStage('a', systemId, snapshot.stages[0]!),
    () => service.resetStage('a', systemId, 'en', 1),
    () => service.saveWorkflow('a', systemId, { expectedRevision: 1, stages: snapshot.stages }),
    () => service.saveModule('a', systemId, snapshot.modules[0]!),
    () => service.deleteModule('a', systemId, 'en', snapshot.modules[0]!.key),
  ]) await expect(write()).rejects.toMatchObject({ status: 403 })
  expect(await service.resolved('a', systemId)).toEqual(snapshot)
})

test('blank import and reset never retrieve system modules or authored instructions', async () => {
  const service = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
  const own = await service.create('a', { name: 'Own', description: '', mode: 'blank' })
  const reset = await service.resetStage('a', own.id, 'en', 1)
  expect(reset.instruction).toBe('')
  expect(reset.steps).toHaveLength(1)
  expect(reset.episodic).toBeUndefined()
  const exported = await service.export('a', own.id, 'en')
  expect(exported.modules).toEqual([])
  await expect(service.import('a', { ...exported, stages: [] })).rejects.toMatchObject({ status: 400 })
  await expect(service.module('a', own.id, 'en', 'M01')).rejects.toMatchObject({ status: 404 })
})

test('existing scripts keep their bound method when the account default changes', async () => {
  const { FakeScreenwritingRepository } = await import('../../../test/doubles/screenwriting/fake-screenwriting.repository')
  const { ScriptsService } = await import('./scripts.service')
  const service = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
  const scripts = new ScriptsService(new FakeScreenwritingRepository(), undefined, service)
  const script = await scripts.create('a', undefined, { title: 'Existing', locale: 'en' })
  const record = await scripts.get('a', script.id)
  const captured = await service.resolve('a', record)
  const own = await service.create('a', { name: 'Personal', description: '', mode: 'blank' })
  await service.setDefault('a', own.id)
  expect((await service.resolve('a', record)).promptSource).toBe('system')
  expect(captured.promptSource).toBe('system')
  const next = await scripts.create('a', undefined, { title: 'New', locale: 'en' })
  expect((await service.resolve('a', await scripts.get('a', next.id))).promptSource).toBe('user')
  await service.deactivate('a', own.id)
  expect((await service.resolve('a', record)).promptSource).toBe('system')
})

test('an autosave from a stale revision is refused instead of overwriting the newer method', async () => {
  const service = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
  const playbook = await service.create('account-a', { description: '', mode: 'blank', name: 'Autosaved' })
  const before = await service.revision('account-a', playbook.id)
  const stage = await service.stage('account-a', playbook.id, 'zh-Hans', 1)
  await service.saveStage('account-a', playbook.id, { ...stage, instruction: '第一个窗口' }, before)
  await expect(service.saveStage('account-a', playbook.id, { ...stage, instruction: '第二个窗口' }, before))
    .rejects.toMatchObject({ code: 'SCRIPT_PLAYBOOK_VERSION_CONFLICT' })
  expect((await service.stage('account-a', playbook.id, 'zh-Hans', 1)).instruction).toBe('第一个窗口')
})

test('an incomplete step still saves; only running it waits for the missing condition', async () => {
  const service = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
  const playbook = await service.create('account-a', { description: '', mode: 'blank', name: 'Draft method' })
  await service.saveModule('account-a', playbook.id, { key: 'X_reskin', stage: 1, locale: 'zh-Hans', name: '换皮言情', activateWhen: [], params: {},
    body: '换皮方法', isEnabled: true, completeness: 'complete', version: 1, source: 'custom' })
  const stage = await service.stage('account-a', playbook.id, 'zh-Hans', 1)
  const saved = await service.saveStage('account-a', playbook.id, { ...stage, steps: stage.steps.map(step => ({ ...step, mayActivate: ['X_reskin'],
    context: { includeInitialInput: true, sources: [{ kind: 'stage_final' as const, stage: 9 }] } })) })
  expect(saved.steps[0]!.mayActivate).toEqual(['X_reskin'])
})

test('the editor reads module summaries; instructions are read one module at a time', async () => {
  const service = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
  const playbook = await service.create('account-a', { description: '', mode: 'fork', name: 'Lean' }, true)
  const workflow = await service.editorWorkflow('account-a', playbook.id)
  expect(workflow.modules.length).toBeGreaterThan(0)
  expect(workflow.modules.every(module => !('body' in module) && module.bodyLength > 0)).toBe(true)
  expect((await service.modules('account-a', playbook.id, 'zh-Hans')).every(module => !('body' in module))).toBe(true)
})

test('a copy carries only the modules its steps use; built-in references are imported as the method’s own copies', async () => {
  const service = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
  const source = await service.create('account-a', { description: '', mode: 'fork', name: 'Source' }, true)
  const stage = await service.stage('account-a', source.id, 'zh-Hans', 1)
  await service.saveStage('account-a', source.id, { ...stage, steps: stage.steps.map((step, index) => ({ ...step, modules: index === 0 ? ['M01'] : [], mayActivate: [] })) })
  for (const number of [2, 3, 4]) {
    const other = await service.stage('account-a', source.id, 'zh-Hans', number)
    await service.saveStage('account-a', source.id, { ...other, steps: other.steps.map(step => ({ ...step, modules: [], mayActivate: [] })) })
  }
  const copy = await service.create('account-a', { description: '', mode: 'fork', name: 'Copy', sourceId: source.id })
  expect((await service.modules('account-a', copy.id, 'zh-Hans')).map(module => module.key)).toEqual(['M01'])
  const catalogue = await service.builtinModules('account-a', copy.id)
  expect(catalogue.some(module => module.key === 'M01')).toBe(false)
  const imported = await service.importBuiltinModules('account-a', copy.id, ['M04'])
  expect(imported.items.map(module => module.key)).toEqual(['M04'])
  expect((await service.modules('account-a', copy.id, 'zh-Hans')).map(module => module.key)).toEqual(['M01', 'M04'])
  await expect(service.importBuiltinModules('account-a', copy.id, ['M99'])).rejects.toMatchObject({ code: 'SCRIPT_PLAYBOOK_MODULE_NOT_FOUND' })
})

test('a prompt preview shows the system message, then the step text, in reading order with modules by name, without calling a model', async () => {
  const service = new ScriptPlaybooksService(new FakeScreenwritingPlaybooksRepository())
  const playbook = await service.create('account-a', { description: '', mode: 'fork', name: 'Preview' }, true)
  const stage = await service.stage('account-a', playbook.id, 'zh-Hans', 1)
  await service.saveModule('account-a', playbook.id, { key: 'X_reskin', stage: 1, locale: 'zh-Hans', name: '换皮言情', activateWhen: ['作者选择换皮'], params: {},
    body: '换皮方法', isEnabled: true, completeness: 'complete', version: 1, source: 'custom' })
  await service.saveStage('account-a', playbook.id, { ...stage, steps: stage.steps.map((step, index) => index === 1 ? { ...step, mayActivate: ['X_reskin'], modelTier: 'fast' as const } : step) })
  const preview = await service.previewPrompt('account-a', playbook.id, 1, 2)
  const kinds = preview.sections.map(section => section.kind)
  expect(kinds[0]).toBe('system_protocol')
  expect(kinds.indexOf('module')).toBeLessThan(kinds.indexOf('step_constraint'))
  expect(kinds.indexOf('output_language')).toBeLessThan(kinds.indexOf('module'))
  expect(preview.sections.map(section => section.placement)).toEqual([...preview.sections].map(section => section.placement).sort((a, b) => (a === 'system' ? 0 : 1) - (b === 'system' ? 0 : 1)))
  expect(preview.sections.find(section => section.kind === 'module')?.placement).toBe('step')
  expect(preview.sections.filter(section => section.kind === 'module').every(section => section.text.includes(`## ${section.moduleName}`))).toBe(true)
  expect(preview.onDemand).toEqual([{ key: 'X_reskin', name: '换皮言情', activateWhen: ['作者选择换皮'] }])
  expect(preview.modelTier).toBe('fast')
  expect(preview.inputs.map(input => input.kind)).toContain('prior_requests')
})
