/** Hua's generation services must be present in the shipped profile composition. */

import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished } from 'vitest'
import { composeEntries, loadOverlayPatches } from '../src/index.ts'
import * as connections from '../../../../hua/packages/connections/connections/src/index.ts'
import { openTestDatabase } from '../../../../hua/packages/foundation/db/src/index.ts'
import * as promptPacks from '../../../../hua/packages/content/prompt-packs/src/index.ts'
import * as generation from '../../../../hua/packages/generation/generation/src/index.ts'
import * as generationRoute from '../../../../hua/packages/generation/generation-route/src/index.ts'
import * as usage from '../../../../hua/packages/generation/usage/src/index.ts'
import * as images from '../../../../hua/packages/generation/generation-openai-images/src/index.ts'
import * as google from '../../../../hua/packages/generation/generation-google-genai/src/index.ts'
import * as ark from '../../../../hua/packages/generation/generation-volcengine-ark/src/index.ts'
import * as modelCatalog from '../../../../hua/packages/model-catalog/model-catalog/src/index.ts'

const HUA_BASE_PATCH = fileURLToPath(new URL('../../../../hua/bundle/hua-base/cordis.patch.yml', import.meta.url))

it('composes and mounts the generation services from the Hua base profile', async () => {
  const patches = loadOverlayPatches('hua-profile-test', HUA_BASE_PATCH)
  const entries = composeEntries([patches])
  expect(entries.filter(entry => entry.id?.startsWith('hua-')).map(entry => [entry.id, entry.name])).toEqual([
    ['hua-cua-provider-registry', '@deepseek-ai/dsh-computer-use'],
    ['hua-cua-macos', '@deepseek-ai/dsh-cua-macos'],
    ['hua-cua-windows', '@deepseek-ai/dsh-cua-windows'],
    ['hua-ui-cua', '@deepseek-ai/dsh-cua'],
    ['hua-desktop-cli', '@hua/cli-run/desktop'],
    ['hua-restart-guard', '@hua/restart-guard'],
    ['hua-db', '@hua/db'],
    ['hua-ffmpeg', '@hua/ffmpeg'],
    ['hua-media-store', '@hua/media-store'],
    ['hua-attachments-media', '@hua/attachments-media'],
    ['hua-story-assets', '@hua/story-assets'],
    ['hua-hello', '@hua/hello'],
    ['hua-account-platform', '@hua/account-platform'],
    ['hua-account', '@hua/account'],
    ['hua-entitlement', '@hua/entitlement'],
    ['hua-ui-account', '@hua/ui-account'],
    ['hua-ui-settings-models', '@hua/ui-settings-models'],
    ['hua-ui-hello', '@hua/ui-hello'],
    ['hua-canvas-yjs', '@hua/canvas-yjs'],
    ['hua-ui-layout-host', '@hua/ui-layout-host'],
    ['hua-ui-layout', '@hua/ui-layout'],
    ['hua-ui-canvas', '@hua/ui-canvas'],
    ['hua-ui-cards', '@hua/ui-cards'],
    ['hua-ui-kit', '@hua/ui-kit'],
    ['hua-ui-media', '@hua/ui-media'],
    ['hua-ui-reference', '@hua/ui-reference'],
    ['hua-ui-assets', '@hua/ui-assets'],
    ['hua-ui-documents', '@hua/ui-documents'],
    ['hua-ui-knowledge', '@hua/ui-knowledge'],
    ['hua-ui-playbooks', '@hua/ui-playbooks'],
    ['hua-ui-tasks', '@hua/ui-tasks'],
    ['hua-ui-brand', '@hua/ui-brand'],
    ['hua-prompt-packs', '@hua/prompt-packs'],
    ['hua-agent-kit', '@hua/agent-kit'],
    ['hua-policy', '@hua/policy'],
    ['hua-documents', '@hua/documents'],
    ['hua-knowledge', '@hua/knowledge'],
    ['hua-generation', '@hua/generation'],
    ['hua-model-catalog', '@hua/model-catalog'],
    ['hua-connections', '@hua/connections'],
    ['hua-llm-cloud', '@hua/llm-cloud'],
    ['hua-generation-cloud', '@hua/generation-cloud'],
    ['hua-generation-vendor-google-genai', '@hua/generation-google-genai'],
    ['hua-generation-vendor-openai-images', '@hua/generation-openai-images'],
    ['hua-generation-vendor-volcengine-ark', '@hua/generation-volcengine-ark'],
    ['hua-generation-route', '@hua/generation-route'],
    ['hua-media-review', '@hua/media-review'],
    ['hua-media-review-volcengine', '@hua/media-review-volcengine'],
    ['hua-gen-tasks', '@hua/gen-tasks'],
    ['hua-usage', '@hua/usage'],
    ['hua-flows', '@hua/flows'],
    ['hua-compose', '@hua/compose'],
    ['hua-compose-planner', '@hua/compose-planner'],
    ['hua-style-profiles', '@hua/style-profiles'],
    ['hua-chains', '@hua/chains'],
    ['hua-playbooks', '@hua/playbooks'],
    ['hua-reference-host', '@hua/tool-reference/host'],
    ['hua-preset-general', '@hua/preset-general'],
  ])
  expect(entries.find(entry => entry.id === 'hua-media-review')?.disabled).toBeFalsy()
  expect(entries.find(entry => entry.id === 'hua-media-review-volcengine')?.disabled).toBeFalsy()

  const context = new Context()
  const database = openTestDatabase()
  onTestFinished(async () => {
    try {
      await context.fiber.dispose()
    } finally {
      database.cleanup()
    }
  })
  context.provide('huaDb', database.database)
  await context.plugin(generation)
  await context.plugin(modelCatalog)
  await context.plugin(connections)
  await context.plugin(google)
  await context.plugin(images)
  await context.plugin(ark)
  await context.plugin(usage)
  await context.plugin(promptPacks)
  context.provide('credentials', { resolve: async () => undefined })
  await context.plugin(generationRoute)
  expect(context.generationRouteResolver).toBeDefined()
  expect(context.generation).toBeDefined()
  expect(context.huaUsage.summary({})).toEqual({ groups: [] })
  const initialModules = context.promptPacks.list('writing.screenplay', 'zh-Hans')
  expect(initialModules.length).toBeGreaterThan(0)
  const targetModule = initialModules[0]!
  const savedModule = context.promptPacks.save(
    'writing.screenplay',
    'zh-Hans',
    targetModule.key,
    { content: `${targetModule.content}\n自定义补充`, isEnabled: false },
    targetModule,
  )
  expect(savedModule).toMatchObject({ key: targetModule.key, source: 'override', isEnabled: false, rev: 1 })
  const resetModule = context.promptPacks.reset('writing.screenplay', 'zh-Hans', targetModule.key, savedModule)
  expect(resetModule).toMatchObject({ key: targetModule.key, source: 'default', content: targetModule.content, rev: 2 })
  for (const kind of ['image', 'video'] as const) {
    const expectedKeys = [images.openAIImageSpec, ...google.GOOGLE_GENAI_MODEL_SPECS, ...ark.VOLCENGINE_ARK_MODEL_SPECS]
      .filter(entry => entry.kind === kind)
      .map(entry => entry.key)
      .sort((left, right) => left.localeCompare(right))
    expect(context.modelCatalog.list(kind).map(entry => entry.key)).toEqual(expectedKeys)
  }
  expect(context.connections.list()).toEqual([])
})

it('mounts document tools inside hua-general only', () => {
  const base = fileURLToPath(new URL('../../../bundle/base/cordis.patch.yml', import.meta.url))
  const entries = composeEntries([
    loadOverlayPatches('base', base),
    loadOverlayPatches('hua-profile-test', HUA_BASE_PATCH),
  ])
  expect(entries.some(entry => entry.name === '@hua/tool-documents')).toBe(false)
  expect(entries.find(entry => entry.id === 'agent-preset-registry')).toHaveProperty('config.default', 'hua-general')
  expect(entries.filter(entry => entry.name === '@hua/preset-general')).toHaveLength(1)
  for (const entry of entries.filter(entry => entry.name === '@deepseek-ai/dsh-agent-preset')) {
    expect(entry).not.toHaveProperty('config.id', 'hua-general')
  }
  const preset = entries.find(entry => entry.id === 'hua-preset-general')
  expect(preset).not.toHaveProperty('config.directorPlugins')
  expect(preset).toHaveProperty('config.plugins', expect.arrayContaining([
    expect.objectContaining({ name: '@hua/tool-documents' }),
    expect.objectContaining({ name: '@hua/skills' }),
    expect.objectContaining({ name: '@hua/preset-general/media-access' }),
    expect.objectContaining({ name: '@hua/tool-playbooks' }),
  ]))
})

it('keeps plugin creation available through the Hua assistant without optional upstream recommendations', () => {
  const layers = ['packages/bundle/base', 'packages/bundle/web-app', 'hua/bundle/hua-base'].map(directory =>
    loadOverlayPatches('hua-profile-test', fileURLToPath(new URL(`../../../../${directory}/cordis.patch.yml`, import.meta.url))))
  const entries = composeEntries(layers)
  const row = (id: string) => entries.find(entry => entry.id === id)
  for (const id of ['entry-customization', 'creation-recommendations', 'plugin-recommendations',
    'client-ui-creation-recommendations', 'client-ui-plugin-recommendations', 'client-ui-action-cards']) {
    expect(row(id), id).toBeDefined()
    expect(row(id)?.disabled, id).toBeFalsy()
  }
  expect(row('entry-customization')?.config).toEqual({ agentPreset: 'hua-general', pluginsPage: true })
  expect(row('creation-recommendations')?.config).toEqual({ agentPreset: 'hua-general' })
  expect(row('plugin-recommendations')?.config).toEqual({ offered: [] })
  expect(row('client-ui-action-cards')?.config).toEqual({ hiddenActions: ['enable_official_plugin'] })
})
