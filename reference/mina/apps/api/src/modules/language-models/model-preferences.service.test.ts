import { describe, expect, test } from 'bun:test'
import { SystemProviderConfigSchema } from '@mina/contracts/modules/admin'
import { LanguageModelPreferencesSchema, UpdateLanguageModelPreferencesSchema, type LanguageModelEntry, type LanguageModelPreferences, type LanguageModelPreferenceScope } from '@mina/contracts/modules/language-models'
import type { CapabilityBindingMember, AiCredentialResolver } from '../ai-credentials/credential-resolver'
import type { ModelPreferencesRepository } from './model-preferences.repository'
import { ModelPreferencesService } from './model-preferences.service'
import { PlatformLanguageModelsService } from './platform-language-models.service'

const entry = (id: string, patch: Partial<LanguageModelEntry> = {}): LanguageModelEntry => ({
  id, origin: 'builtin', position: 0, updatedAt: new Date().toISOString(), enabled: true, platform: true,
  relayNames: {}, defaultFor: [], vision: true, ...patch,
})

function setup() {
  const records = new Map<string, LanguageModelPreferences>()
  const key = (account: string, scope?: LanguageModelPreferenceScope) => `${account}/${scope?.type ?? 'account'}/${scope?.id ?? account}`
  const repository: ModelPreferencesRepository = {
    find: async (account, scope) => records.get(key(account, scope)),
    save: async (account, values, scope) => { records.set(key(account, scope), { ...LanguageModelPreferencesSchema.parse({}), ...records.get(key(account, scope)), ...values }) },
  }
  const catalogue = [entry('official-a', { pick: 'allround', relayNames: { mogu: 'relay-a' } }), entry('official-b'),
    entry('text-only', { vision: false }), entry('unserved', { relayNames: { mogu: null } }), entry('disabled', { enabled: false })]
  const state: { source: 'system' | 'user'; members: CapabilityBindingMember[] } = {
    source: 'user', members: [{ credentialId: 'mogu', provider: 'openai_compatible', upstream: 'mogu', allowedModels: [] }],
  }
  const config = SystemProviderConfigSchema.parse({ mainModel: 'official-b', chatModel: 'official-a' })
  const settings = { resolve: async () => config }
  const platform = new PlatformLanguageModelsService({ catalogue: { catalog: async () => catalogue }, settings,
    pricing: { estimate: async () => ({ estimatedCost: 1 }) as never }, source: async () => state.source })
  const service = new ModelPreferencesService({
    repository, catalogue: { catalog: async () => catalogue }, settings, platform,
    credentials: { describe: async () => ({ llm: { capability: 'llm', source: state.source, billingMode: state.source === 'user' ? 'byok' : 'platform_credit', members: state.members, usable: true } }) } as unknown as AiCredentialResolver,
    connections: { list: async () => [] },
    projects: { findById: async (account, id) => account === 'account' && id === 'project' ? { id, accountId: account } as never : undefined,
      findWorkflowMembership: async () => ({ projectId: 'project' }) as never },
    workflows: { findById: async id => id === 'workflow' ? { id, accountId: 'account' } as never : undefined },
  })
  return { service, repository, records, state, config }
}

describe('model preferences', () => {
  test('custom ids survive reload, route by connection restrictions, and cannot bypass catalogue restrictions', async () => {
    const { service, state } = setup()
    state.members[0]!.allowedModels = ['official-a']
    state.members.push({ credentialId: 'custom', provider: 'openai_compatible', allowedModels: ['My-Custom-Model'] })
    const saved = await service.update('account', { values: { assistant: 'My-Custom-Model' } })
    expect(saved.items.find(item => item.id === 'My-Custom-Model')?.connections.map(connection => connection.id)).toEqual(['custom'])
    expect((await service.view('account')).effective.assistant).toMatchObject({ model: 'My-Custom-Model', available: true })
    await expect(service.assertSelectable('account', 'My-Custom-Model', 'assistant')).resolves.toBeUndefined()
    for (const id of ['unserved', 'disabled', 'relay-a', 'another-custom-model']) {
      await expect(service.update('account', { values: { assistant: id } })).rejects.toMatchObject({ code: 'LANGUAGE_MODEL_UNAVAILABLE' })
    }
    state.members.pop()
    expect((await service.view('account')).effective.assistant.available).toBe(false)
    state.source = 'system'
    await expect(service.update('account', { values: { assistant: 'My-Custom-Model' } })).rejects.toMatchObject({ code: 'LANGUAGE_MODEL_UNAVAILABLE' })
  })

  test('administrator defaults are inherited per role, remain live and yield to account and workspace choices', async () => {
    const { service, config } = setup()
    const defaults = { assistant: 'admin-custom' as string | null, script: 'official-a', fast: null, review: 'official-b', video: null, audio: null }
    config.accountModelDefaults = defaults
    const inherited = await service.view('account')
    expect(inherited.effective.assistant).toEqual({ model: 'admin-custom', source: 'platform', available: true })
    expect(inherited.effective.script.model).toBe('official-a')
    expect(inherited.effective.fast.model).toBe('official-b')
    await service.update('account', { values: { assistant: 'official-a' } })
    defaults.assistant = 'official-b'
    expect((await service.view('account')).effective.assistant.model).toBe('official-a')
    await service.update('account', { values: { assistant: null } })
    expect((await service.view('account', { workflowId: 'workflow' })).effective.assistant.model).toBe('official-b')
    defaults.assistant = null
    expect((await service.view('account')).effective.assistant.model).toBe('official-a')
  })

  test('unions enabled connections by canonical id, excludes unsupported/disabled models, and enforces roles', async () => {
    const { service, state } = setup()
    state.members.push({ credentialId: 'other', provider: 'openai_compatible', upstream: 'mogu', allowedModels: ['official-a'] })
    const view = await service.view('account')
    expect(view.items.map(item => item.id)).toEqual(['official-a', 'official-b', 'text-only'])
    expect(view.items.find(item => item.id === 'official-a')?.connections).toHaveLength(2)
    await expect(service.update('account', { values: { assistant: 'relay-a' } })).rejects.toMatchObject({ code: 'LANGUAGE_MODEL_UNAVAILABLE' })
    await expect(service.update('account', { values: { assistant: 'text-only' } })).rejects.toMatchObject({ code: 'LANGUAGE_MODEL_UNAVAILABLE' })
    await expect(service.update('account', { values: { script: 'text-only' } })).resolves.toMatchObject({ item: { script: 'text-only' } })
  })

  test('account, project and canvas choices do not overwrite each other; reset inherits the parent', async () => {
    const { service, repository } = setup()
    await service.update('account', { values: { assistant: 'official-a', script: 'official-b', review: 'official-b' } })
    await service.update('account', UpdateLanguageModelPreferencesSchema.parse({ scope: { type: 'project', id: 'project' }, values: { assistant: 'official-b' } }))
    expect((await service.view('account', { workflowId: 'workflow' })).effective.assistant).toMatchObject({ model: 'official-b', source: 'project' })
    await service.update('account', { scope: { type: 'workflow', id: 'workflow' }, values: { assistant: 'official-a' } })
    const canvas = await service.view('account', { workflowId: 'workflow' })
    expect(canvas.effective.assistant).toMatchObject({ model: 'official-a', source: 'workflow' })
    expect(canvas.inherited.assistant).toMatchObject({ model: 'official-b', source: 'project' })
    expect(canvas.effective.review).toMatchObject({ model: 'official-b', source: 'account' })
    await service.update('account', { scope: { type: 'workflow', id: 'workflow' }, values: { assistant: null } })
    expect((await service.view('account', { workflowId: 'workflow' })).effective.assistant.source).toBe('project')
    expect(await repository.find('account')).toMatchObject({ assistant: 'official-a', script: 'official-b' })
    await expect(service.update('account', { scope: { type: 'project', id: 'project' }, values: { review: 'official-a' } })).rejects.toMatchObject({ code: 'LANGUAGE_MODEL_SCOPE_INVALID' })
    await expect(service.view('stranger', { workflowId: 'workflow' })).rejects.toMatchObject({ status: 404 })
  })

  test('source or support changes retain saved choices, and one invalid default does not block fixing another', async () => {
    const { service, state, repository } = setup()
    await service.update('account', { values: { assistant: 'official-a', script: 'official-b' } })
    state.members[0]!.allowedModels = ['official-b']
    expect((await service.view('account')).effective.assistant).toMatchObject({ model: 'official-a', source: 'account', available: false })
    await service.update('account', UpdateLanguageModelPreferencesSchema.parse({ values: { fast: 'official-b' } }))
    expect(await repository.find('account')).toMatchObject({ assistant: 'official-a', fast: 'official-b' })
    state.source = 'system'
    expect((await service.view('account')).effective.assistant.available).toBe(true)
    expect((await service.view('account')).item.assistant).toBe('official-a')
    state.source = 'user'
    expect((await service.view('account')).effective.assistant.available).toBe(false)
  })

  test('an unsupported system default is shown as unavailable rather than replaced by a connection default', async () => {
    const { service, state } = setup()
    state.members[0]!.allowedModels = ['official-b']
    const view = await service.view('account')
    expect(view.item.assistant).toBeNull()
    expect(view.effective.assistant).toMatchObject({ model: 'official-a', source: 'platform', available: false })
    await expect(service.assertSelectable('account', 'official-a', 'assistant')).rejects.toMatchObject({ code: 'LANGUAGE_MODEL_UNAVAILABLE' })
  })
})
