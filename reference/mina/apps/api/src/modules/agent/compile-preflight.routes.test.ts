import { describe, expect, test } from 'bun:test'
import { CompilePreflightResponseSchema } from '@mina/contracts/modules/agent/compile-preflight'
import { EpisodeResponseSchema } from '@mina/contracts/modules/series/episode'

import { createTestApp } from '../../test/app'

const readAuthToken = (value: unknown): string => {
  if (
    value && typeof value === 'object' && 'session' in value &&
    value.session && typeof value.session === 'object' &&
    'token' in value.session && typeof value.session.token === 'string'
  ) {
    return value.session.token
  }
  throw new Error('Registration response did not include a session token.')
}

const register = async (app: ReturnType<typeof createTestApp>) => {
  const response = await app.request('/api/auth/register', {
    body: JSON.stringify({
      email: `preflight-${crypto.randomUUID()}@example.com`,
      password: 'correct horse battery staple',
      username: `preflight_${crypto.randomUUID().slice(0, 8)}`,
    }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return readAuthToken(await response.json())
}

const authed = (token: string, init: RequestInit = {}): RequestInit => ({
  ...init,
  headers: {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
    ...(init.headers ?? {}),
  },
})

describe('compile preflight route', () => {
  test('uses compiler reference resolution for character, scene, and prop gaps and honors target ids', async () => {
    const app = createTestApp()
    const token = await register(app)
    const projectResponse = await app.request('/api/projects', authed(token, {
      body: JSON.stringify({ name: 'Preflight project', workflowIds: [] }),
      method: 'POST',
    }))
    const projectId = (await projectResponse.json() as { item: { id: string } }).item.id
    const episodeResponse = await app.request(`/api/projects/${projectId}/episodes`, authed(token, {
      body: JSON.stringify({ title: 'Pilot' }),
      method: 'POST',
    }))
    const episode = EpisodeResponseSchema.parse(await episodeResponse.json()).item

    const createAsset = async (assetType: 'character' | 'prop' | 'scene', name: string) => {
      const response = await app.request(`/api/projects/${projectId}/story-assets`, authed(token, {
        body: JSON.stringify({ assetType, name }),
        method: 'POST',
      }))
      expect(response.status).toBe(201)
      const asset = (await response.json() as { item: { id: string; refKey: string } }).item
      expect((await app.request(`/api/episodes/${episode.id}/assets/${asset.id}`, authed(token, { method: 'PUT' }))).status)
        .toBe(200)
      return asset
    }
    const hero = await createAsset('character', 'Hero')
    const street = await createAsset('scene', 'Street')
    const key = await createAsset('prop', 'Key')
    expect([hero.refKey, street.refKey, key.refKey]).toEqual(['char_hero', 'scene_street', 'prop_key'])

    const storyboard = [
      '#shot 1 [sh_a1b2]',
      '---',
      'Hero @char_hero enters Street @scene_street.',
      '',
      '#shot 2 [sh_c3d4]',
      '---',
      'Hero @char_hero lifts Key @prop_key.',
      '',
      '#shot 3 [sh_e5f6]',
      '---',
      'Do not show Hero, Street or Key. They are mentioned in dialogue only.',
    ].join('\n')
    const documentResponse = await app.request('/api/story-documents', authed(token, {
      body: JSON.stringify({
        content: storyboard,
        docType: 'storyboard',
        episodeId: episode.id,
        format: 'storyboard',
        scope: { id: projectId, type: 'project' },
        title: 'Pilot storyboard',
      }),
      method: 'POST',
    }))
    expect(documentResponse.status).toBe(201)

    const fullResponse = await app.request('/api/agent/compile-preflight', authed(token, {
      body: JSON.stringify({ workflowId: episode.workflowId }),
      method: 'POST',
    }))
    expect(fullResponse.status).toBe(200)
    const full = CompilePreflightResponseSchema.parse(await fullResponse.json())
    expect(full).toMatchObject({ estimatedModelCalls: 3, shotCount: 3, staleAfterRun: 0 })
    expect(full.imagelessAssets.map((item) => item.refKey).sort()).toEqual([
      'char_hero',
      'prop_key',
      'scene_street',
    ])

    const targetedResponse = await app.request('/api/agent/compile-preflight', authed(token, {
      body: JSON.stringify({ targetIds: ['sh_c3d4'], workflowId: episode.workflowId }),
      method: 'POST',
    }))
    const targeted = CompilePreflightResponseSchema.parse(await targetedResponse.json())
    expect(targeted).toMatchObject({ estimatedModelCalls: 1, shotCount: 1 })
    expect(targeted.imagelessAssets.map((item) => item.refKey).sort()).toEqual(['char_hero', 'prop_key'])

    const mentionedOnly = await app.request('/api/agent/compile-preflight', authed(token, {
      body: JSON.stringify({ targetIds: ['sh_e5f6'], workflowId: episode.workflowId }), method: 'POST',
    }))
    expect(mentionedOnly.status).toBe(200)
    expect(CompilePreflightResponseSchema.parse(await mentionedOnly.json())).toMatchObject({
      estimatedModelCalls: 1, shotCount: 1, imagelessAssets: [],
    })
  })

  test('does not disclose another account workflow', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const stranger = await register(app)
    const workflow = await app.request('/api/workflows', authed(owner, {
      body: JSON.stringify({ edges: [], name: 'Private', nodes: [] }),
      method: 'POST',
    }))
    const workflowId = (await workflow.json() as { item: { id: string } }).item.id

    const response = await app.request('/api/agent/compile-preflight', authed(stranger, {
      body: JSON.stringify({ workflowId }),
      method: 'POST',
    }))

    expect(response.status).toBe(404)
  })
})
