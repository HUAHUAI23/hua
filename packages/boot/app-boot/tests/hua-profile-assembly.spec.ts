/** Hua's generation services must be present in the shipped profile composition. */

import { fileURLToPath } from 'node:url'
import { Context } from '@deepseek-ai/cordis'
import { expect, it, onTestFinished } from 'vitest'
import { composeEntries, loadOverlayPatches } from '../src/index.ts'
import * as connections from '../../../../hua/packages/connections/connections/src/index.ts'
import { openTestDatabase } from '../../../../hua/packages/foundation/db/src/index.ts'
import * as generation from '../../../../hua/packages/generation/generation/src/index.ts'
import * as generationRoute from '../../../../hua/packages/generation/generation-route/src/index.ts'
import * as usage from '../../../../hua/packages/generation/usage/src/index.ts'
import * as modelCatalog from '../../../../hua/packages/model-catalog/model-catalog/src/index.ts'

const HUA_BASE_PATCH = fileURLToPath(new URL('../../../../hua/bundle/hua-base/cordis.patch.yml', import.meta.url))

it('composes and mounts the generation services from the Hua base profile', async () => {
  const patches = loadOverlayPatches('hua-profile-test', HUA_BASE_PATCH)
  const entries = composeEntries([patches])
  expect(entries.filter(entry => entry.id?.startsWith('hua-')).map(entry => [entry.id, entry.name])).toEqual([
    ['hua-db', '@hua/db'],
    ['hua-ffmpeg', '@hua/ffmpeg'],
    ['hua-media-store', '@hua/media-store'],
    ['hua-attachments-media', '@hua/attachments-media'],
    ['hua-story-assets', '@hua/story-assets'],
    ['hua-hello', '@hua/hello'],
    ['hua-account-typert', '@hua/account/typert'],
    ['hua-account-platform', '@hua/account-platform'],
    ['hua-account', '@hua/account'],
    ['hua-ui-account', '@hua/ui-account'],
    ['hua-ui-settings-models', '@hua/ui-settings-models'],
    ['hua-ui-hello', '@hua/ui-hello'],
    ['hua-canvas-yjs', '@hua/canvas-yjs'],
    ['hua-facts', '@hua/facts'],
    ['hua-ui-layout-host', '@hua/ui-layout-host'],
    ['hua-ui-layout', '@hua/ui-layout'],
    ['hua-ui-canvas', '@hua/ui-canvas'],
    ['hua-ui-cards', '@hua/ui-cards'],
    ['hua-ui-media', '@hua/ui-media'],
    ['hua-ui-assets', '@hua/ui-assets'],
    ['hua-ui-documents', '@hua/ui-documents'],
    ['hua-ui-brand', '@hua/ui-brand'],
    ['hua-prompt-presets', '@hua/prompt-presets'],
    ['hua-agent-kit', '@hua/agent-kit'],
    ['hua-documents', '@hua/documents'],
    ['hua-knowledge', '@hua/knowledge'],
    ['hua-tool-canvas', '@hua/tool-canvas'],
    ['hua-tool-media', '@hua/tool-media'],
    ['hua-generation', '@hua/generation'],
    ['hua-model-catalog', '@hua/model-catalog'],
    ['hua-connections', '@hua/connections'],
    ['hua-generation-google-genai', '@hua/generation-google-genai'],
    ['hua-generation-openai-images', '@hua/generation-openai-images'],
    ['hua-generation-volcengine-ark', '@hua/generation-volcengine-ark'],
    ['hua-generation-route', '@hua/generation-route'],
    ['hua-gen-tasks', '@hua/gen-tasks'],
    ['hua-usage', '@hua/usage'],
    ['hua-agent-wake', '@hua/agent-wake'],
    ['hua-tool-generate', '@hua/tool-generate'],
    ['hua-tool-assets', '@hua/tool-assets'],
    ['hua-flows', '@hua/flows'],
  ])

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
  await context.plugin(usage)
  context.provide('credentials', { resolve: async () => undefined })
  await context.plugin(generationRoute)
  expect(context.generationRouteResolver).toBeDefined()
  expect(context.generation).toBeDefined()
  expect(context.huaUsage.summary({})).toEqual({ groups: [] })
  for (const kind of ['image', 'video'] as const) {
    const expectedKeys = modelCatalog.BUILT_IN_CATALOG
      .filter(entry => entry.kind === kind)
      .map(entry => entry.key)
      .sort((left, right) => left.localeCompare(right))
    expect(context.modelCatalog.list(kind).map(entry => entry.key)).toEqual(expectedKeys)
  }
  expect(context.connections.list()).toEqual([])
})

it('mounts document tools inside hua-general only', () => {
  const entries = composeEntries([loadOverlayPatches('hua-profile-test', HUA_BASE_PATCH)])
  expect(entries.some(entry => entry.name === '@hua/tool-documents')).toBe(false)
  const preset = entries.find(entry => entry.id === 'preset-hua-general')
  expect(preset).toMatchObject({
    name: '@deepseek-ai/dsh-agent-preset',
    config: { id: 'hua-general' },
  })
  expect(preset).toHaveProperty('config.plugins', expect.arrayContaining([
    expect.objectContaining({ name: '@hua/tool-documents' }),
  ]))
})
