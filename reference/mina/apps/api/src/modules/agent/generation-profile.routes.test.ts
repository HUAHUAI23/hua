import { describe, expect, test } from 'bun:test'
import {
  GenerationProfileLayerResponseSchema,
  GenerationProfileResponseSchema,
  getDefaultGenerationProfile,
} from '@mina/contracts/modules/agent/generation-profile'
import { WorkflowResponseSchema } from '@mina/contracts/modules/workflows'
import { ProjectResponseSchema } from '@mina/contracts/modules/projects'
import { createDefaultPricingRules } from '../pricing/pricing.repository'
import { VOLCENGINE_SEEDANCE_2_5_MODEL, VolcengineSeedance25ParamsSchema } from '@mina/contracts/modules/tasks/video-model-params'

import { createTestApp } from '../../test/app'
import { FakeSystemSettingsRepository } from '../../test/doubles/system-settings/fake-system-settings.repository'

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
      email: `generation-profile-${crypto.randomUUID()}@example.com`,
      password: 'correct horse battery staple',
      username: `generation_profile_${crypto.randomUUID().slice(0, 8)}`,
    }),
    headers: { 'Content-Type': 'application/json' },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return readAuthToken(await response.json())
}

const createProject = async (app: ReturnType<typeof createTestApp>, token: string, name = 'Generation profile project') => {
  const response = await app.request('/api/projects', {
    body: JSON.stringify({ name, workflowIds: [] }),
    headers: {
      Authorization: `Bearer ${token}`,
      'Content-Type': 'application/json',
    },
    method: 'POST',
  })
  expect(response.status).toBe(201)
  return ProjectResponseSchema.parse(await response.json()).item
}


const authJson = (token: string) => ({ Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' })

const putLayer = async (app: ReturnType<typeof createTestApp>, token: string, body: unknown) => {
  const response = await app.request('/api/agent/generation-profile/layer', { body: JSON.stringify(body), headers: authJson(token), method: 'PUT' })
  expect(response.status).toBe(200)
  return GenerationProfileLayerResponseSchema.parse(await response.json())
}

const getLayer = async (app: ReturnType<typeof createTestApp>, token: string, query: string) => {
  const response = await app.request(`/api/agent/generation-profile/layer?${query}`, { headers: authJson(token) })
  expect(response.status).toBe(200)
  return GenerationProfileLayerResponseSchema.parse(await response.json())
}

const getResolved = async (app: ReturnType<typeof createTestApp>, token: string, query: string) => {
  const response = await app.request(`/api/agent/generation-profile?${query}`, { headers: authJson(token) })
  expect(response.status).toBe(200)
  return GenerationProfileResponseSchema.parse(await response.json()).item
}

const createProjectCanvas = async (app: ReturnType<typeof createTestApp>, token: string, projectId: string) => {
  const created = await app.request('/api/workflows', {
    body: JSON.stringify({ name: 'Canvas', nodes: [], edges: [] }), headers: authJson(token), method: 'POST',
  })
  expect(created.status).toBe(201)
  const workflowId = WorkflowResponseSchema.parse(await created.json()).item.id
  const added = await app.request(`/api/projects/${projectId}/workflows`, {
    body: JSON.stringify({ workflowId }), headers: authJson(token), method: 'POST',
  })
  expect(added.status).toBeLessThan(300)
  return workflowId
}

const devProfilePayload = () => ({
  imageDefaults: {
    providerName: 'dev',
    model: 'dev-image',
    size: '1024x1024',
    params: {
      count: 2,
      size: '1024x1024',
    },
  },
  videoDefaults: {
    providerName: 'dev',
    model: 'dev-video',
    resolution: '720p',
    defaultDurationSeconds: 6,
    characterImageFallback: true,
    params: {
      durationSeconds: 6,
      resolution: '720p',
    },
  },
})

describe('generation profile routes', () => {
  test('project and canvas layers inherit the configured platform defaults below their own overrides', async () => {
    const repository = new FakeSystemSettingsRepository()
    const builtin = getDefaultGenerationProfile()
    const platformImage = { ...builtin.imageDefaults, size: '2848x1600', params: { count: 1, size: '2848x1600' } }
    repository.accountGenerationDefaults = { config: { platformImageDefaults: platformImage, platformVideoDefaults: null, imageDefaults: null, videoDefaults: null }, revision: 1, updatedAt: new Date().toISOString() }
    const app = createTestApp({ accountGenerationDefaultsRepository: repository })
    const token = await register(app)
    const project = await createProject(app, token)
    const workflowId = await createProjectCanvas(app, token, project.id)
    const inherited = await getLayer(app, token, `scopeType=workflow&scopeId=${workflowId}`)
    expect(inherited.inherited.imageSource).toBe('platform')
    expect(inherited.inherited.imageDefaults).toEqual(platformImage)
    await putLayer(app, token, { scope: { type: 'project', id: project.id }, imageDefaults: null, videoDefaults: { ...builtin.videoDefaults, defaultDurationSeconds: 8 } })
    const resolved = await getResolved(app, token, `workflowId=${workflowId}`)
    expect(resolved.imageDefaults).toEqual(platformImage)
    expect(resolved.videoDefaults.defaultDurationSeconds).toBe(8)
    const projectBase = await getLayer(app, token, `scopeType=workflow&scopeId=${workflowId}`)
    expect(projectBase.inherited.videoSource).toBe('project')
    expect(projectBase.inherited.imageSource).toBe('platform')
  })

  test('saves Seedance 2.5 defaults without injecting an unsupported aspectRatio parameter', async () => {
    const app = createTestApp()
    const token = await register(app)
    const defaults = getDefaultGenerationProfile()
    const response = await app.request('/api/agent/generation-profile', {
      method: 'PUT', headers: { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json' },
      body: JSON.stringify({ ...defaults, videoDefaults: { ...defaults.videoDefaults, model: VOLCENGINE_SEEDANCE_2_5_MODEL, aspectRatio: 'adaptive', defaultDurationSeconds: 30, params: VolcengineSeedance25ParamsSchema.parse({ durationSeconds: 30, outputFormat: 'mov' }) } }),
    })
    expect(response.status).toBe(200)
    const saved = GenerationProfileResponseSchema.parse(await response.json()).item.videoDefaults
    expect(saved.params).toMatchObject({ ratio: 'adaptive', durationSeconds: 30, outputFormat: 'mov' })
    expect(saved.params).not.toHaveProperty('aspectRatio')
  })

  test('resolves default, account, and project generation profiles in order', async () => {
    const app = createTestApp()
    const token = await register(app)
    const project = await createProject(app, token)

    const defaultResponse = await app.request('/api/agent/generation-profile', {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(defaultResponse.status).toBe(200)
    const defaultProfile = GenerationProfileResponseSchema.parse(await defaultResponse.json()).item
    expect(defaultProfile).toEqual(getDefaultGenerationProfile())

    const accountPutResponse = await app.request('/api/agent/generation-profile', {
      body: JSON.stringify(devProfilePayload()),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'PUT',
    })
    expect(accountPutResponse.status).toBe(200)
    const accountProfile = GenerationProfileResponseSchema.parse(await accountPutResponse.json()).item
    expect(accountProfile.accountId).toBeDefined()
    expect(accountProfile.projectId).toBeUndefined()
    expect(accountProfile.imageDefaults.model).toBe('dev-image')
    expect(accountProfile.videoDefaults.params.durationSeconds).toBe(6)

    const projectFallbackResponse = await app.request(`/api/agent/generation-profile?projectId=${project.id}`, {
      headers: { Authorization: `Bearer ${token}` },
    })
    expect(projectFallbackResponse.status).toBe(200)
    const projectFallback = GenerationProfileResponseSchema.parse(await projectFallbackResponse.json()).item
    expect(projectFallback.id).toBe(accountProfile.id)

    // The project pins only its video; images keep following the account.
    const projectLayer = await putLayer(app, token, {
      scope: { id: project.id, type: 'project' },
      imageDefaults: null,
      videoDefaults: { ...devProfilePayload().videoDefaults, defaultDurationSeconds: 9, params: { durationSeconds: 9, resolution: '720p' } },
    })
    expect(projectLayer.item.imageDefaults).toBeNull()
    expect(projectLayer.inherited).toMatchObject({ imageSource: 'account', videoSource: 'account' })

    const resolvedProject = await getResolved(app, token, `projectId=${project.id}`)
    expect(resolvedProject.videoDefaults.params.durationSeconds).toBe(9)
    expect(resolvedProject.imageDefaults.params.count).toBe(2)

    // A canvas in the project inherits the project's video and can pin its own image.
    const workflowId = await createProjectCanvas(app, token, project.id)
    const canvasInherited = await getLayer(app, token, `scopeType=workflow&scopeId=${workflowId}`)
    expect(canvasInherited.item).toMatchObject({ imageDefaults: null, videoDefaults: null })
    expect(canvasInherited.inherited).toMatchObject({ imageSource: 'account', videoSource: 'project' })
    expect(canvasInherited.inherited.videoDefaults.defaultDurationSeconds).toBe(9)

    await putLayer(app, token, {
      scope: { id: workflowId, type: 'workflow' },
      imageDefaults: { ...devProfilePayload().imageDefaults, params: { count: 3, size: '1024x1024' } },
      videoDefaults: null,
    })
    const resolvedCanvas = await getResolved(app, token, `workflowId=${workflowId}`)
    expect(resolvedCanvas.imageDefaults.params.count).toBe(3)
    expect(resolvedCanvas.videoDefaults.params.durationSeconds).toBe(9)

    // Clearing the project layer drops the canvas back to the account for video.
    await putLayer(app, token, { scope: { id: project.id, type: 'project' }, imageDefaults: null, videoDefaults: null })
    const afterClear = await getResolved(app, token, `workflowId=${workflowId}`)
    expect(afterClear.videoDefaults.params.durationSeconds).toBe(6)
    expect(afterClear.imageDefaults.params.count).toBe(3)
  })

  test('unavailable saved models remain selected and do not block repairing another media kind', async () => {
    const app = createTestApp()
    const token = await register(app)
    const project = await createProject(app, token)
    await putLayer(app, token, {
      scope: { id: project.id, type: 'project' },
      imageDefaults: devProfilePayload().imageDefaults,
      videoDefaults: null,
    })
    expect((await getResolved(app, token, `projectId=${project.id}`)).imageDefaults.model).toBe('dev-image')

    const withdrawn = createTestApp({
      pricingRules: createDefaultPricingRules().filter((rule) => rule.model !== 'dev-image'),
    })
    const withdrawnToken = await register(withdrawn)
    const withdrawnProject = await createProject(withdrawn, withdrawnToken)
    const rejected = await withdrawn.request('/api/agent/generation-profile/layer', {
      body: JSON.stringify({ scope: { id: withdrawnProject.id, type: 'project' }, imageDefaults: devProfilePayload().imageDefaults, videoDefaults: null }),
      headers: { Authorization: `Bearer ${withdrawnToken}`, 'Content-Type': 'application/json' },
      method: 'PUT',
    })
    expect(rejected.status).toBe(422)
    // Simulate a model saved while its price/connection was still available.
    const timestamp = new Date().toISOString()
    await withdrawn.generationProfilesRepository.upsertLayer({ accountId: withdrawnProject.accountId,
      id: 'legacy-layer', scope: { type: 'project', id: withdrawnProject.id }, timestamp,
      imageDefaults: devProfilePayload().imageDefaults, videoDefaults: null,
    })
    expect((await getResolved(withdrawn, withdrawnToken, `projectId=${withdrawnProject.id}`)).imageDefaults.model).toBe('dev-image')
    await withdrawn.generationProfilesRepository.upsertProfile({ accountId: withdrawnProject.accountId,
      id: 'legacy-account', timestamp, ...devProfilePayload(),
    })
    const repaired = await withdrawn.request('/api/agent/generation-profile', {
      method: 'PUT', headers: authJson(withdrawnToken),
      body: JSON.stringify({ videoDefaults: { ...devProfilePayload().videoDefaults, defaultDurationSeconds: 7, params: { durationSeconds: 7, resolution: '720p' } } }),
    })
    expect(repaired.status).toBe(200)
    const profile = GenerationProfileResponseSchema.parse(await repaired.json()).item
    expect(profile.imageDefaults.model).toBe('dev-image')
    expect(profile.videoDefaults.defaultDurationSeconds).toBe(7)
  })

  test('layers are scoped to the account that owns the project or canvas', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const stranger = await register(app)
    const project = await createProject(app, owner)
    const response = await app.request(`/api/agent/generation-profile/layer?scopeType=project&scopeId=${project.id}`, {
      headers: { Authorization: `Bearer ${stranger}` },
    })
    expect(response.status).toBe(404)
    const resolved = await getResolved(app, stranger, `projectId=${project.id}`)
    expect(resolved).toEqual(getDefaultGenerationProfile())
  })

  test('rejects unknown models with a generation profile error code', async () => {
    const app = createTestApp()
    const token = await register(app)

    const response = await app.request('/api/agent/generation-profile', {
      body: JSON.stringify({
        ...devProfilePayload(),
        videoDefaults: {
          ...devProfilePayload().videoDefaults,
          model: 'missing-video-model',
        },
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'PUT',
    })

    expect(response.status).toBe(422)
    expect((await response.json() as { error: { code: string } }).error.code).toBe('GENERATION_PROFILE_MODEL_UNKNOWN')
  })

  test('rejects registered models without an active pricing rule', async () => {
    const app = createTestApp({
      pricingRules: createDefaultPricingRules().filter((rule) => rule.provider === 'dev'),
    })
    const token = await register(app)

    const response = await app.request('/api/agent/generation-profile', {
      body: JSON.stringify({
        ...devProfilePayload(),
        imageDefaults: {
          providerName: 'google',
          model: 'gemini-3.1-flash-image-preview',
          size: '2K',
          params: {
            count: 1,
            imageSize: '2K',
          },
        },
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'PUT',
    })

    expect(response.status).toBe(422)
    expect((await response.json() as { error: { code: string } }).error.code).toBe('GENERATION_PROFILE_MODEL_UNKNOWN')
  })

  test('rejects model parameters through the registered model spec', async () => {
    const app = createTestApp()
    const token = await register(app)

    const response = await app.request('/api/agent/generation-profile', {
      body: JSON.stringify({
        ...devProfilePayload(),
        imageDefaults: {
          ...devProfilePayload().imageDefaults,
          params: {
            count: 100,
            size: '1024x1024',
          },
        },
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'PUT',
    })

    expect(response.status).toBe(422)
    expect((await response.json() as { error: { code: string } }).error.code).toBe('GENERATION_PROFILE_MODEL_UNKNOWN')
  })

  test('normalizes image size and aspect ratio for models that use imageSize', async () => {
    const app = createTestApp()
    const token = await register(app)

    const response = await app.request('/api/agent/generation-profile', {
      body: JSON.stringify({
        ...devProfilePayload(),
        imageDefaults: {
          providerName: 'google',
          model: 'gemini-3.1-flash-image-preview',
          aspectRatio: '16:9',
          size: '2K',
          params: {
            count: 1,
          },
        },
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'PUT',
    })

    expect(response.status).toBe(200)
    const profile = GenerationProfileResponseSchema.parse(await response.json()).item
    expect(profile.imageDefaults.params).toMatchObject({
      aspectRatio: '16:9',
      imageSize: '2K',
    })
  })

  test('keeps size-only image model size unchanged when character fallback is enabled', async () => {
    const app = createTestApp()
    const token = await register(app)

    const response = await app.request('/api/agent/generation-profile', {
      body: JSON.stringify({
        ...devProfilePayload(),
        imageDefaults: {
          providerName: 'volcengine',
          model: 'doubao-seedream-5-0-pro-260628',
          aspectRatio: '16:9',
          resolution: '2848x1600',
          size: '2048x2048',
          params: {
            count: 1,
          },
        },
        videoDefaults: {
          providerName: 'volcengine',
          model: 'doubao-seedance-2-0-260128',
          aspectRatio: '16:9',
          resolution: '720p',
          defaultDurationSeconds: 5,
          characterImageFallback: true,
          params: {
            durationSeconds: 5,
            ratio: '16:9',
            resolution: '720p',
          },
        },
      }),
      headers: {
        Authorization: `Bearer ${token}`,
        'Content-Type': 'application/json',
      },
      method: 'PUT',
    })

    expect(response.status).toBe(200)
    const profile = GenerationProfileResponseSchema.parse(await response.json()).item
    expect(profile.imageDefaults.aspectRatio).toBeUndefined()
    expect(profile.imageDefaults.resolution).toBeUndefined()
    expect(profile.imageDefaults.size).toBe('2048x2048')
    expect(profile.imageDefaults.params).toMatchObject({
      size: '2048x2048',
    })
    expect(profile.videoDefaults.characterImageFallback).toBe(true)
  })

  test('rejects project-scoped profile writes for another account', async () => {
    const app = createTestApp()
    const firstToken = await register(app)
    const secondToken = await register(app)
    const firstProject = await createProject(app, firstToken, 'Foreign profile project')

    const response = await app.request('/api/agent/generation-profile/layer', {
      body: JSON.stringify({ ...devProfilePayload(), scope: { id: firstProject.id, type: 'project' } }),
      headers: {
        Authorization: `Bearer ${secondToken}`,
        'Content-Type': 'application/json',
      },
      method: 'PUT',
    })

    expect(response.status).toBe(404)
    expect((await response.json() as { error: { code: string } }).error.code).toBe('PROJECT_NOT_FOUND')
  })
})
