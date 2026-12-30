import { describe, expect, test } from 'bun:test'
import {
  ChainCatalogResponseSchema,
  type ChainKey,
} from '@mina/contracts/modules/agent/chain'
import {
  PromptPackageExportResponseSchema,
  PromptPackageListResponseSchema,
  PromptPackageModuleListResponseSchema,
  PromptPackagePreviewResponseSchema,
  PromptPackageResponseSchema,
} from '@mina/contracts/modules/agent/prompt-package'

import { createTestApp } from '../../test/app'
import { chainRegistry } from './chains'
import { assemblePrompt } from './core/prompting/assemble-prompt'

const readAuthToken = (value: unknown): string => {
  if (
    value &&
    typeof value === 'object' &&
    'session' in value &&
    value.session &&
    typeof value.session === 'object' &&
    'token' in value.session &&
    typeof value.session.token === 'string'
  ) {
    return value.session.token
  }
  throw new Error('Registration response did not include a session token.')
}

const register = async (app: ReturnType<typeof createTestApp>) => {
  const response = await app.request('/api/auth/register', {
    body: JSON.stringify({
      email: `prompt-modules-${crypto.randomUUID()}@example.com`,
      password: 'correct horse battery staple',
      username: `prompt_modules_${crypto.randomUUID().slice(0, 8)}`,
    }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  const payload = await response.json() as { user: { id: string } }
  await app.adminUsersRepository.updateUserRole({ userId: payload.user.id, role: 'admin', updatedAt: new Date().toISOString() })
  return readAuthToken(payload)
}

const authHeaders = (token: string): Record<string, string> => ({
  Authorization: `Bearer ${token}`,
})

const listPackages = async (app: ReturnType<typeof createTestApp>, token: string) => {
  const response = await app.request('/api/agent/prompt-packages', {
    headers: authHeaders(token),
  })
  expect(response.status).toBe(200)
  return PromptPackageListResponseSchema.parse(await response.json()).items
}

const activePackageId = async (app: ReturnType<typeof createTestApp>, token: string): Promise<string> => {
  const active = (await listPackages(app, token)).find((item) => item.isActive && !item.isSystem)
  if (active) return active.id
  const created = await app.request('/api/agent/prompt-packages', {
    method: 'POST', headers: { ...authHeaders(token), 'Content-Type': 'application/json' },
    body: JSON.stringify({ name: 'Editable copy' }),
  })
  expect(created.status).toBe(201)
  const item = PromptPackageResponseSchema.parse(await created.json()).item
  expect((await app.request(`/api/agent/prompt-packages/${item.id}/activate`, { method: 'POST', headers: authHeaders(token) })).status).toBe(200)
  return item.id
}

const getModules = async (
  app: ReturnType<typeof createTestApp>,
  token: string,
  packageId: string,
  chainKey: ChainKey,
  locale?: 'en' | 'zh-Hans',
) => {
  const response = await app.request(`/api/agent/prompt-packages/${packageId}/chains/${chainKey}/prompt-modules`, {
    headers: {
      ...authHeaders(token),
      ...(locale ? { 'X-Mina-Locale': locale } : {}),
    },
  })
  expect(response.status).toBe(200)
  return PromptPackageModuleListResponseSchema.parse(await response.json()).items
}

describe('agent chain and prompt package routes', () => {
  test('lists the chain catalog from the registry', async () => {
    const app = createTestApp()
    const token = await register(app)

    const response = await app.request('/api/agent/chains', {
      headers: authHeaders(token),
    })

    expect(response.status).toBe(200)
    const catalog = ChainCatalogResponseSchema.parse(await response.json())
    expect(catalog.items.map((item) => item.key)).toEqual([
      'conversation.general',
      'writing.novel',
      'writing.screenplay',
      'writing.storyboard',
      'writing.episode_breakdown',
      'writing.episode_plan',
      'assets.curation',
      'assets.extract',
      'style.bind',
      'production.single_shot',
      'production.node_form_revise',
      'production.storyboard_to_video',
      'reference.analyze',
      'production.review',
      'production.watch',
    ])
  })

  test('shows administrators the read-only system default', async () => {
    const app = createTestApp()
    const token = await register(app)

    const packages = await listPackages(app, token)

    expect(packages).toHaveLength(1)
    expect(packages[0]?.isActive).toBe(true)
    expect(packages[0]?.name).toBe('Default prompt package')
  })

  test('returns default modules before the first package write', async () => {
    const app = createTestApp()
    const token = await register(app)
    const packageId = await activePackageId(app, token)

    const modules = await getModules(app, token, packageId, 'production.storyboard_to_video')
    const zhModules = await getModules(app, token, packageId, 'production.storyboard_to_video', 'zh-Hans')

    expect(modules.length).toBeGreaterThan(0)
    expect(modules.every((module) => !module.id.startsWith('default_prompt_module_'))).toBe(true)
    expect(modules.every((module) => module.packageId === packageId)).toBe(true)
    expect(modules.map((module) => module.name)).toContain('Evidence of continuity')
    expect(zhModules.map((module) => module.name)).toContain('连续性的依据')
  })

  test('appends a confirmed systemic revision rule to the active package', async () => {
    const app = createTestApp()
    const token = await register(app)
    const packageId = await activePackageId(app, token)
    const before = await getModules(app, token, packageId, 'production.storyboard_to_video', 'zh-Hans')

    const response = await app.request('/api/agent/prompt-module-suggestions', {
      body: JSON.stringify({
        chainKey: 'production.storyboard_to_video',
        content: '除非分镜明确要求，人物不得持续正对镜头。',
        name: '避免持续正对镜头',
      }),
      headers: {
        ...authHeaders(token),
        'Content-Type': 'application/json',
        'X-Mina-Locale': 'zh-Hans',
      },
      method: 'POST',
    })

    expect(response.status).toBe(200)
    const items = PromptPackageModuleListResponseSchema.parse(await response.json()).items
    expect(items).toHaveLength(before.length + 1)
    expect(items.at(-1)).toMatchObject({
      chainKey: 'production.storyboard_to_video',
      content: '除非分镜明确要求，人物不得持续正对镜头。',
      isEnabled: true,
      name: '避免持续正对镜头',
      packageId,
    })
  })

  test('forks defaults on first write and replaces package modules as an ordered set', async () => {
    const app = createTestApp()
    const token = await register(app)
    const packageId = await activePackageId(app, token)
    const defaultModules = await getModules(app, token, packageId, 'writing.storyboard')

    const response = await app.request(`/api/agent/prompt-packages/${packageId}/chains/writing.storyboard/prompt-modules`, {
      body: JSON.stringify({
        items: [
          {
            ...defaultModules[1],
            content: 'Always output concise storyboard shots.',
            name: 'Edited rhythm',
          },
          {
            content: 'Use grounded commercial pacing when the source is an ad.',
            isEnabled: false,
            name: 'Commercial pacing',
          },
        ],
      }),
      headers: {
        ...authHeaders(token),
        'Content-Type': 'application/json',
      },
      method: 'PUT',
    })

    expect(response.status).toBe(200)
    const replaced = PromptPackageModuleListResponseSchema.parse(await response.json()).items
    expect(replaced).toHaveLength(2)
    expect(replaced.map((module) => module.sortOrder)).toEqual([0, 1])
    expect(replaced.map((module) => module.name)).toEqual(['Edited rhythm', 'Commercial pacing'])
    expect(replaced.every((module) => !module.id.startsWith('default_prompt_module_'))).toBe(true)

    const listedAgain = await getModules(app, token, packageId, 'writing.storyboard')
    expect(listedAgain.map((module) => module.id)).toEqual(replaced.map((module) => module.id))
  })

  test('allows an empty personal module set without falling back to system prompts', async () => {
    const app = createTestApp()
    const token = await register(app)
    const packageId = await activePackageId(app, token)

    const response = await app.request(`/api/agent/prompt-packages/${packageId}/chains/writing.storyboard/prompt-modules`, {
      body: JSON.stringify({ items: [] }),
      headers: {
        ...authHeaders(token),
        'Content-Type': 'application/json',
      },
      method: 'PUT',
    })

    expect(response.status).toBe(200)
    expect(await getModules(app, token, packageId, 'writing.storyboard')).toEqual([])
  })

  test('stores custom prompt modules per locale inside a package', async () => {
    const app = createTestApp()
    const token = await register(app)
    const packageId = await activePackageId(app, token)
    const chainKey = 'writing.storyboard'
    const zhDefaults = await getModules(app, token, packageId, chainKey, 'zh-Hans')

    const response = await app.request(`/api/agent/prompt-packages/${packageId}/chains/${chainKey}/prompt-modules`, {
      body: JSON.stringify({
        items: [{
          ...zhDefaults[0],
          content: '中文自定义连续性策略。',
          name: '中文连续性',
        }],
      }),
      headers: {
        ...authHeaders(token),
        'Content-Type': 'application/json',
        'X-Mina-Locale': 'zh-Hans',
      },
      method: 'PUT',
    })

    expect(response.status).toBe(200)
    const zhListed = await getModules(app, token, packageId, chainKey, 'zh-Hans')
    const enListed = await getModules(app, token, packageId, chainKey, 'en')
    expect(zhListed.map((module) => module.name)).toEqual(['中文连续性'])
    expect(enListed.map((module) => module.name)).toContain('Evidence of continuity')
    expect(enListed.map((module) => module.name)).not.toContain('中文连续性')
  })

  test('administrator creation copies the system package even when a personal package is active', async () => {
    const app = createTestApp()
    const token = await register(app)
    const activeId = await activePackageId(app, token)
    const zhDefaults = await getModules(app, token, activeId, 'writing.storyboard', 'zh-Hans')

    const writeResponse = await app.request(`/api/agent/prompt-packages/${activeId}/chains/writing.storyboard/prompt-modules`, {
      body: JSON.stringify({
        items: [{
          ...zhDefaults[0],
          content: '复制包时必须带走这个中文定制模块。',
          name: '中文定制模块',
        }],
      }),
      headers: {
        ...authHeaders(token),
        'Content-Type': 'application/json',
        'X-Mina-Locale': 'zh-Hans',
      },
      method: 'PUT',
    })
    expect(writeResponse.status).toBe(200)

    const createResponse = await app.request('/api/agent/prompt-packages', {
      body: JSON.stringify({
        description: 'Snapshot copy',
        mode: 'copy_active',
        name: 'Snapshot package',
      }),
      headers: {
        ...authHeaders(token),
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(createResponse.status).toBe(201)
    const copied = PromptPackageResponseSchema.parse(await createResponse.json()).item
    expect(copied.isActive).toBe(false)
    expect(copied.moduleCount).toBeGreaterThan(chainRegistry.list().length)

    const copiedZh = await getModules(app, token, copied.id, 'writing.storyboard', 'zh-Hans')
    const copiedUntouchedDefaults = await getModules(app, token, copied.id, 'production.storyboard_to_video', 'en')
    expect(copiedZh.map((module) => module.name)).not.toContain('中文定制模块')
    expect(copiedZh.length).toBeGreaterThan(0)
    expect(copiedUntouchedDefaults.every((module) => module.packageId === copied.id)).toBe(true)
    expect(copiedUntouchedDefaults.every((module) => !module.id.startsWith('default_prompt_module_'))).toBe(true)
  })

  test('activation switches the runtime-visible prompt package', async () => {
    const app = createTestApp()
    const token = await register(app)
    const defaultPackageId = await activePackageId(app, token)
    const createResponse = await app.request('/api/agent/prompt-packages', {
      body: JSON.stringify({
        description: 'Ad prompts',
        mode: 'system_default',
        name: 'Advertising package',
      }),
      headers: {
        ...authHeaders(token),
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(createResponse.status).toBe(201)
    const created = PromptPackageResponseSchema.parse(await createResponse.json()).item

    const writeResponse = await app.request(`/api/agent/prompt-packages/${created.id}/chains/conversation.general/prompt-modules`, {
      body: JSON.stringify({
        items: [{ content: 'Answer as an advertising strategist.', isEnabled: true, name: 'Ad strategy' }],
      }),
      headers: {
        ...authHeaders(token),
        'Content-Type': 'application/json',
      },
      method: 'PUT',
    })
    expect(writeResponse.status).toBe(200)

    const activateResponse = await app.request(`/api/agent/prompt-packages/${created.id}/activate`, {
      headers: authHeaders(token),
      method: 'POST',
    })
    expect(activateResponse.status).toBe(200)
    const packages = await listPackages(app, token)
    expect(packages.find((item) => item.id === created.id)?.isActive).toBe(true)
    expect(packages.find((item) => item.id === defaultPackageId)?.isActive).toBe(false)

    const previewResponse = await app.request(`/api/agent/prompt-packages/${created.id}/chains/conversation.general/prompt-preview`, {
      headers: authHeaders(token),
    })
    const preview = PromptPackagePreviewResponseSchema.parse(await previewResponse.json())
    expect(preview.prompt).toContain('Ad strategy')
    expect(preview.prompt).toContain('Answer as an advertising strategist.')
  })

  test('preview uses the same assembler as chain execution will use', async () => {
    const app = createTestApp()
    const token = await register(app)
    const packageId = await activePackageId(app, token)
    const chainKey = 'production.single_shot'
    const modules = await getModules(app, token, packageId, chainKey, 'zh-Hans')

    const response = await app.request(`/api/agent/prompt-packages/${packageId}/chains/${chainKey}/prompt-preview`, {
      headers: {
        ...authHeaders(token),
        'X-Mina-Locale': 'zh-Hans',
      },
    })

    expect(response.status).toBe(200)
    const preview = PromptPackagePreviewResponseSchema.parse(await response.json())
    expect(preview.prompt).toBe(assemblePrompt({ locale: 'zh-Hans', modules, prompts: chainRegistry.get(chainKey).prompts }))
    expect(preview.prompt).toContain('# Mina 智能体提示词')
    expect(preview.prompt).toContain('最终面向用户的创意输出必须使用简体中文')
  })

  test('exports and imports a self-contained prompt package', async () => {
    const app = createTestApp()
    const token = await register(app)
    const packageId = await activePackageId(app, token)

    const exportResponse = await app.request(`/api/agent/prompt-packages/${packageId}/export`, {
      headers: authHeaders(token),
    })
    expect(exportResponse.status).toBe(200)
    const exported = PromptPackageExportResponseSchema.parse(await exportResponse.json()).data
    expect(exported.version).toBe('mina.prompt-package.v1')
    expect(exported.chains).toHaveLength(chainRegistry.packChains().length)
    expect(exported.chains.find((item) => item.chainKey === 'writing.storyboard')?.locales['zh-Hans'].length).toBeGreaterThan(0)

    const importResponse = await app.request('/api/agent/prompt-packages/import', {
      body: JSON.stringify({ activate: true, data: exported }),
      headers: {
        ...authHeaders(token),
        'Content-Type': 'application/json',
      },
      method: 'POST',
    })
    expect(importResponse.status).toBe(201)
    const imported = PromptPackageResponseSchema.parse(await importResponse.json()).item
    expect(imported.isActive).toBe(true)
    expect(imported.moduleCount).toBeGreaterThan(0)
    const packages = await listPackages(app, token)
    expect(packages.find((item) => item.id === imported.id)?.isActive).toBe(true)
    expect(packages.find((item) => item.id === packageId)?.isActive).toBe(false)
  })
})
