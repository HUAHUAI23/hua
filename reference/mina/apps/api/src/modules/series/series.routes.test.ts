import { WorkflowListResponseSchema, WorkflowResponseSchema } from '@mina/contracts/modules/workflows'
import { ProjectsOverviewResponseSchema } from '@mina/contracts/modules/projects'
import { describe, expect, test } from 'bun:test'
import {
  EpisodeListResponseSchema,
  EpisodeResponseSchema,
} from '@mina/contracts/modules/series/episode'
import {
  StoryDocumentDiffResponseSchema,
  StoryDocumentHistoryResponseSchema,
  StoryDocumentResponseSchema,
  StoryDocumentRevisionListResponseSchema,
} from '@mina/contracts/modules/series/story-document'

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
      email: `series-${crypto.randomUUID()}@example.com`,
      password: 'correct horse battery staple',
      username: `series_${crypto.randomUUID().slice(0, 8)}`,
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

const createProject = async (app: ReturnType<typeof createTestApp>, token: string): Promise<string> => {
  const response = await app.request('/api/projects', authed(token, {
    body: JSON.stringify({ name: 'Series project', workflowIds: [] }),
    method: 'POST',
  }))
  expect(response.status).toBe(201)
  const payload = await response.json() as { item: { id: string } }
  return payload.item.id
}

const createEpisode = async (
  app: ReturnType<typeof createTestApp>,
  token: string,
  projectId: string,
  title = 'Episode one',
) => {
  const response = await app.request(`/api/projects/${projectId}/episodes`, authed(token, {
    body: JSON.stringify({ title }),
    method: 'POST',
  }))
  expect(response.status).toBe(201)
  return EpisodeResponseSchema.parse(await response.json()).item
}

describe('series routes', () => {
  test('episode creation allocates numbers, creates a project canvas, and lists with facts', async () => {
    const app = createTestApp()
    const token = await register(app)
    const projectId = await createProject(app, token)

    const first = await createEpisode(app, token, projectId, 'Pilot')
    expect(first.episodeNumber).toBe(1)
    expect(first.workflowId.length).toBeGreaterThan(0)
    expect(first.hasScript).toBe(false)

    const second = await createEpisode(app, token, projectId, 'Second')
    expect(second.episodeNumber).toBe(2)

    // An episode canvas is a project member, but it belongs to its
    // episode: the project board never lists it as a loose canvas, and
    // the project is flagged as a series.
    const project = await app.request(`/api/projects/${projectId}`, authed(token))
    const projectPayload = await project.json() as {
      item: { isSeries?: boolean; workflows: Array<{ id: string }> }
    }
    expect(projectPayload.item.workflows.map((workflow) => workflow.id)).not.toContain(first.workflowId)
    expect(projectPayload.item.isSeries).toBe(true)

    const list = await app.request(`/api/projects/${projectId}/episodes`, authed(token))
    expect(list.status).toBe(200)
    const items = EpisodeListResponseSchema.parse(await list.json()).items
    expect(items.map((item) => item.episodeNumber)).toEqual([1, 2])
  })

  test('canvas listings exclude episode canvases while episode and canvas details remain accessible', async () => {
    const app = createTestApp()
    const token = await register(app)
    const projectId = await createProject(app, token)
    const episode = await createEpisode(app, token, projectId)
    const created = await app.request('/api/workflows', authed(token, {
      method: 'POST', body: JSON.stringify({ name: 'Independent canvas', nodes: [], edges: [] }),
    }))
    expect(created.status).toBe(201)
    const standalone = WorkflowResponseSchema.parse(await created.json()).item
    const listed = await app.request('/api/workflows', authed(token))
    expect(listed.status).toBe(200)
    expect(WorkflowListResponseSchema.parse(await listed.json()).items.map(workflow => workflow.id)).toEqual([standalone.id])
    const overview = await app.request('/api/projects/overview', authed(token))
    expect(overview.status).toBe(200)
    const board = ProjectsOverviewResponseSchema.parse(await overview.json())
    expect(board.ungroupedWorkflows.map(workflow => workflow.id)).toEqual([standalone.id])
    expect(board.projects.flatMap(project => project.workflows)).toEqual([])
    expect((await app.request(`/api/workflows/${episode.workflowId}`, authed(token))).status).toBe(200)
    expect((await app.request(`/api/episodes/${episode.id}`, authed(token))).status).toBe(200)
  })

  test('duplicate explicit episode numbers conflict', async () => {
    const app = createTestApp()
    const token = await register(app)
    const projectId = await createProject(app, token)
    await createEpisode(app, token, projectId)
    const response = await app.request(`/api/projects/${projectId}/episodes`, authed(token, {
      body: JSON.stringify({ episodeNumber: 1, title: 'Clash' }),
      method: 'POST',
    }))
    expect(response.status).toBe(409)
  })

  test('another account cannot see or mutate episodes (404, not 403)', async () => {
    const app = createTestApp()
    const owner = await register(app)
    const stranger = await register(app)
    const projectId = await createProject(app, owner)
    const episode = await createEpisode(app, owner, projectId)

    expect((await app.request(`/api/projects/${projectId}/episodes`, authed(stranger))).status).toBe(404)
    expect((await app.request(`/api/episodes/${episode.id}`, authed(stranger))).status).toBe(404)
    expect((await app.request(`/api/episodes/${episode.id}`, authed(stranger, {
      body: JSON.stringify({ title: 'Hijack' }),
      method: 'PATCH',
    }))).status).toBe(404)
  })

  test('story documents: slot uniqueness, optimistic concurrency, revisions', async () => {
    const app = createTestApp()
    const token = await register(app)
    const projectId = await createProject(app, token)
    const episode = await createEpisode(app, token, projectId)

    const create = await app.request('/api/story-documents', authed(token, {
      body: JSON.stringify({
        content: 'Draft one.',
        docType: 'episode_script',
        episodeId: episode.id,
        format: 'screenplay',
        scope: { id: projectId, type: 'project' },
        title: 'Episode one script',
      }),
      method: 'POST',
    }))
    expect(create.status).toBe(201)
    const document = StoryDocumentResponseSchema.parse(await create.json()).item
    expect(document.version).toBe(1)

    // Slot uniqueness: a second current document for the same slot conflicts.
    const duplicate = await app.request('/api/story-documents', authed(token, {
      body: JSON.stringify({
        content: 'Another.',
        docType: 'episode_script',
        episodeId: episode.id,
        format: 'screenplay',
        scope: { id: projectId, type: 'project' },
        title: 'Duplicate',
      }),
      method: 'POST',
    }))
    expect(duplicate.status).toBe(409)

    // Save with matching expectedVersion bumps the version.
    const save = await app.request(`/api/story-documents/${document.id}`, authed(token, {
      body: JSON.stringify({ content: 'Draft two.', expectedVersion: 1 }),
      method: 'PUT',
    }))
    expect(save.status).toBe(200)
    const saved = StoryDocumentResponseSchema.parse(await save.json()).item
    expect(saved.version).toBe(2)

    // Stale expectedVersion conflicts.
    const stale = await app.request(`/api/story-documents/${document.id}`, authed(token, {
      body: JSON.stringify({ content: 'Stale write.', expectedVersion: 1 }),
      method: 'PUT',
    }))
    expect(stale.status).toBe(409)

    // The replaced content landed as a revision.
    const revisions = await app.request(`/api/story-documents/${document.id}/revisions`, authed(token))
    expect(revisions.status).toBe(200)
    const revisionItems = StoryDocumentRevisionListResponseSchema.parse(await revisions.json()).items
    expect(revisionItems).toHaveLength(1)
    expect(revisionItems[0]).toMatchObject({ content: 'Draft one.', version: 1 })

    // Listing by scope + type finds the current document.
    const list = await app.request(
      `/api/story-documents?scopeType=project&scopeId=${projectId}&docType=episode_script&episodeId=${episode.id}`,
      authed(token),
    )
    expect(list.status).toBe(200)
    const listed = await list.json() as { items: Array<{ id: string; version: number }> }
    expect(listed.items).toHaveLength(1)
    expect(listed.items[0]).toMatchObject({ id: document.id, version: 2 })
  })

  test('master script creation is read-only and storyboard slots may be scope-backed without an episode', async () => {
    const app = createTestApp()
    const token = await register(app)
    const projectId = await createProject(app, token)
    const episode = await createEpisode(app, token, projectId)

    const invalidMaster = await app.request('/api/story-documents', authed(token, {
      body: JSON.stringify({
        content: 'x',
        docType: 'master_script',
        episodeId: episode.id,
        format: 'screenplay',
        scope: { id: projectId, type: 'project' },
        title: 'Wrong',
      }),
      method: 'POST',
    }))
    expect(invalidMaster.status).toBe(409)

    const scopeBacked = await app.request('/api/story-documents', authed(token, {
      body: JSON.stringify({
        content: 'x',
        docType: 'storyboard',
        format: 'storyboard',
        scope: { id: projectId, type: 'project' },
        title: 'Project storyboard',
      }),
      method: 'POST',
    }))
    expect(scopeBacked.status).toBe(201)
    expect(StoryDocumentResponseSchema.parse(await scopeBacked.json()).item).toMatchObject({
      docType: 'storyboard',
      scope: { id: projectId, type: 'project' },
    })
  })

  test('pinning a canvas storyboard uses the canvas asset scope', async () => {
    const app = createTestApp()
    const token = await register(app)
    const createWorkflow = async (name: string) => {
      const response = await app.request('/api/workflows', authed(token, {
        body: JSON.stringify({ edges: [], name, nodes: [] }),
        method: 'POST',
      }))
      expect(response.status).toBe(201)
      return (await response.json() as { item: { id: string } }).item.id
    }

    const standaloneId = await createWorkflow('Standalone')
    const standalone = await app.request(`/api/workflows/${standaloneId}/story-documents`, authed(token, {
      body: JSON.stringify({ content: '#shot 1 {#sh_a1b2}\n---\nOpening.' }),
      method: 'POST',
    }))
    expect(standalone.status).toBe(201)
    expect(StoryDocumentResponseSchema.parse(await standalone.json()).item.scope).toEqual({
      id: standaloneId,
      type: 'workflow',
    })

    const projectWorkflowId = await createWorkflow('Project canvas')
    const projectResponse = await app.request('/api/projects', authed(token, {
      body: JSON.stringify({ name: 'Project canvas host', workflowIds: [projectWorkflowId] }),
      method: 'POST',
    }))
    expect(projectResponse.status).toBe(201)
    const projectId = (await projectResponse.json() as { item: { id: string } }).item.id
    const projectBacked = await app.request(`/api/workflows/${projectWorkflowId}/story-documents`, authed(token, {
      body: JSON.stringify({ content: '#shot 1 {#sh_c3d4}\n---\nProject opening.' }),
      method: 'POST',
    }))
    expect(projectBacked.status).toBe(201)
    expect(StoryDocumentResponseSchema.parse(await projectBacked.json()).item.scope).toEqual({
      id: projectId,
      type: 'project',
    })
  })

  test('episode asset membership add/list/remove over project-scope assets', async () => {
    const app = createTestApp()
    const token = await register(app)
    const projectId = await createProject(app, token)
    const episode = await createEpisode(app, token, projectId)
    const otherEpisode = await createEpisode(app, token, projectId, 'Episode two')

    const assetResponse = await app.request(`/api/projects/${projectId}/story-assets`, authed(token, {
      body: JSON.stringify({ assetType: 'character', name: 'Xiao Hong' }),
      method: 'POST',
    }))
    expect(assetResponse.status).toBe(201)
    const asset = (await assetResponse.json() as { item: { id: string; variants: Array<{ id: string }> } }).item

    const variantResponse = await app.request(`/api/story-assets/${asset.id}/variants`, authed(token, {
      body: JSON.stringify({ stateKey: 'winter', title: 'Winter Coat' }),
      method: 'POST',
    }))
    expect(variantResponse.status).toBe(201)
    const winterVariant = (await variantResponse.json() as {
      item: { variants: Array<{ id: string; stateKey: string }> }
    }).item.variants.find((variant) => variant.stateKey === 'winter')
    expect(winterVariant).toBeDefined()

    const add = await app.request(`/api/episodes/${episode.id}/assets/${asset.id}`, authed(token, { method: 'PUT' }))
    expect(add.status).toBe(200)

    const list = await app.request(`/api/episodes/${episode.id}/assets`, authed(token))
    expect(list.status).toBe(200)
    const items = (await list.json() as { items: Array<{ asset: { id: string }; source: string }> }).items
    expect(items).toHaveLength(1)
    expect(items[0]).toMatchObject({ source: 'manual' })
    expect(items[0]?.asset.id).toBe(asset.id)
    const otherEpisodeList = await app.request(`/api/episodes/${otherEpisode.id}/assets`, authed(token))
    expect((await otherEpisodeList.json() as { items: unknown[] }).items).toEqual([])

    const recordUsage = await app.request(`/api/episodes/${episode.id}/assets/${asset.id}/usages`, authed(token, {
      body: JSON.stringify({ usages: [{ variantId: winterVariant?.id }] }),
      method: 'PUT',
    }))
    expect(recordUsage.status).toBe(200)
    const withUsage = await app.request(`/api/episodes/${episode.id}/assets`, authed(token))
    expect((await withUsage.json() as { items: Array<{ usages?: Array<{ variantId: string }> }> }).items[0]?.usages)
      .toEqual([{ variantId: winterVariant!.id }])
    // The episode-level default-state binding is gone; usage records are the only state choice.
    expect((await app.request(`/api/episodes/${episode.id}/assets/${asset.id}/variant`, authed(token, {
      body: JSON.stringify({ variantId: winterVariant?.id }), method: 'PUT',
    }))).status).toBe(404)

    // Membership shows up in the timeline facts.
    const episodes = await app.request(`/api/projects/${projectId}/episodes`, authed(token))
    const facts = EpisodeListResponseSchema.parse(await episodes.json()).items
    expect(facts[0]?.assetCount).toBe(1)

    const remove = await app.request(`/api/episodes/${episode.id}/assets/${asset.id}`, authed(token, { method: 'DELETE' }))
    expect(remove.status).toBe(200)
    const removedList = await app.request(`/api/episodes/${episode.id}/assets`, authed(token))
    expect((await removedList.json() as { items: unknown[] }).items).toHaveLength(0)
  })

  test('episode deletion removes the episode and its one-to-one canvas', async () => {
    const app = createTestApp()
    const token = await register(app)
    const projectId = await createProject(app, token)
    const episode = await createEpisode(app, token, projectId)

    const remove = await app.request(`/api/episodes/${episode.id}`, authed(token, { method: 'DELETE' }))
    expect(remove.status).toBe(200)
    expect((await app.request(`/api/episodes/${episode.id}`, authed(token))).status).toBe(404)

    const deletedCanvas = await app.request(`/api/workflows/${episode.workflowId}`, authed(token))
    expect(deletedCanvas.status).toBe(404)

    const project = await app.request(`/api/projects/${projectId}`, authed(token))
    const projectPayload = await project.json() as {
      item: { isSeries?: boolean; workflows: Array<{ id: string }> }
    }
    expect(projectPayload.item.workflows.map((workflow) => workflow.id)).not.toContain(episode.workflowId)
    expect(projectPayload.item.isSeries).toBeUndefined()
  })

  test('finalizing records the accepted version and later edits show as drift', async () => {
    const app = createTestApp()
    const token = await register(app)
    const projectId = await createProject(app, token)
    const episode = await createEpisode(app, token, projectId)

    const create = await app.request('/api/story-documents', authed(token, {
      body: JSON.stringify({
        content: 'Draft one.',
        docType: 'episode_script',
        episodeId: episode.id,
        format: 'screenplay',
        scope: { id: projectId, type: 'project' },
        title: 'Episode script',
      }),
      method: 'POST',
    }))
    const document = StoryDocumentResponseSchema.parse(await create.json()).item
    expect(document.finalizedVersion).toBeUndefined()

    const finalize = await app.request(`/api/story-documents/${document.id}/finalize`, authed(token, {
      method: 'POST',
    }))
    expect(finalize.status).toBe(200)
    expect(StoryDocumentResponseSchema.parse(await finalize.json()).item.finalizedVersion).toBe(1)

    // Editing past the accepted version leaves the marker behind.
    const save = await app.request(`/api/story-documents/${document.id}`, authed(token, {
      body: JSON.stringify({ content: 'Draft two.', expectedVersion: 1 }),
      method: 'PUT',
    }))
    const saved = StoryDocumentResponseSchema.parse(await save.json()).item
    expect(saved.version).toBe(2)
    expect(saved.finalizedVersion).toBe(1)
  })

  test('a canvas resolves to its episode, and a plain canvas does not', async () => {
    const app = createTestApp()
    const token = await register(app)
    const projectId = await createProject(app, token)
    const episode = await createEpisode(app, token, projectId)

    const found = await app.request(`/api/workflows/${episode.workflowId}/episode`, authed(token))
    expect(found.status).toBe(200)
    expect(EpisodeResponseSchema.parse(await found.json()).item.id).toBe(episode.id)

    const plainCanvas = await app.request('/api/workflows', authed(token, {
      body: JSON.stringify({ edges: [], name: 'Plain canvas', nodes: [] }),
      method: 'POST',
    }))
    const plainId = (await plainCanvas.json() as { item: { id: string } }).item.id
    const missing = await app.request(`/api/workflows/${plainId}/episode`, authed(token))
    // A plain canvas belongs to no episode: an answer, not a failed request.
    expect(missing.status).toBe(200)
    expect(await missing.json()).toEqual({ item: null })
  })

  test('document history compares immutable versions and restore creates a new version', async () => {
    const app = createTestApp()
    const token = await register(app)
    const projectId = await createProject(app, token)
    const episode = await createEpisode(app, token, projectId)
    const createdResponse = await app.request('/api/story-documents', authed(token, {
      body: JSON.stringify({
        content: '# Scene\nOld line.',
        docType: 'episode_script',
        episodeId: episode.id,
        format: 'screenplay',
        scope: { id: projectId, type: 'project' },
        title: 'Episode script',
      }),
      method: 'POST',
    }))
    const created = StoryDocumentResponseSchema.parse(await createdResponse.json()).item
    const savedResponse = await app.request(`/api/story-documents/${created.id}`, authed(token, {
      body: JSON.stringify({ content: '# Scene\nNew line.', expectedVersion: 1 }),
      method: 'PUT',
    }))
    expect(StoryDocumentResponseSchema.parse(await savedResponse.json()).item.version).toBe(2)

    const history = StoryDocumentHistoryResponseSchema.parse(await (await app.request(
      `/api/story-documents/${created.id}/history`,
      authed(token),
    )).json())
    expect(history.items.map((item) => item.version)).toEqual([2, 1])
    expect(history.items[0]).toMatchObject({ actorType: 'human', changeKind: 'manual', isCurrent: true })

    const diff = StoryDocumentDiffResponseSchema.parse(await (await app.request(
      `/api/story-documents/${created.id}/diff?fromVersion=1&toVersion=2`,
      authed(token),
    )).json()).item
    expect(diff.stats.hunkCount).toBe(1)
    expect(diff.hunks[0]?.afterText).toContain('New line')

    const restoredResponse = await app.request(`/api/story-documents/${created.id}/restore`, authed(token, {
      body: JSON.stringify({ expectedCurrentVersion: 2, sourceVersion: 1 }),
      method: 'POST',
    }))
    const restored = StoryDocumentResponseSchema.parse(await restoredResponse.json()).item
    expect(restored).toMatchObject({ changeKind: 'restore', content: '# Scene\nOld line.', version: 3 })
    expect(restored.cause).toEqual({ documentId: created.id, version: 1 })
  })

  test('episode export returns 413 when the item count exceeds the service limit', async () => {
    const app = createTestApp()
    const token = await register(app)
    const projectId = await createProject(app, token)
    const episode = await createEpisode(app, token, projectId)
    const response = await app.request(`/api/episodes/${episode.id}/exports`, authed(token, {
      body: JSON.stringify({
        items: Array.from({ length: 501 }, (_unused, index) => ({
          filename: `${index}.mp4`,
          mediaObjectId: `media_${index}`,
        })),
      }),
      method: 'POST',
    }))
    expect(response.status).toBe(413)
  })

  test('story asset production recipe snapshot round-trips', async () => {
    const app = createTestApp()
    const token = await register(app)
    const projectId = await createProject(app, token)
    const assetResponse = await app.request(`/api/projects/${projectId}/story-assets`, authed(token, {
      body: JSON.stringify({ assetType: 'character', name: 'Hero' }),
      method: 'POST',
    }))
    const asset = (await assetResponse.json() as { item: { id: string } }).item

    const patch = await app.request(`/api/story-assets/${asset.id}/production-recipe`, authed(token, {
      body: JSON.stringify({
        recipe: {
          referenceMediaObjectIds: [],
          taskDraft: {
            kind: 'image_generation',
            model: 'dev-image',
            params: {},
            prompt: 'Three-view character sheet.',
            provider: 'dev',
          },
        },
      }),
      method: 'PATCH',
    }))
    expect(patch.status).toBe(200)
    const updated = await patch.json() as { item: { productionRecipe?: { taskDraft: { prompt: string } } } }
    expect(updated.item.productionRecipe?.taskDraft.prompt).toBe('Three-view character sheet.')
  })
})
