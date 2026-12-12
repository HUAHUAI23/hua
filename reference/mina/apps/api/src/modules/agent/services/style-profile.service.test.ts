import { describe, expect, test } from 'bun:test'
import type { AssetScope } from '@mina/contracts/modules/story-assets'

import {
  FakeProjectRepository,
  FakeStyleProfilesRepository,
  FakeWorkflowDefinitionRepository,
} from '../../../test/doubles'
import type { StyleProfileWorkflowEventPublisher } from '../style-profile-workflow-event-publisher'
import { StyleProfileService } from './style-profile.service'

const accountId = 'account_1'
const timestamp = '2026-06-18T00:00:00.000Z'

const styleInput = {
  image: { prompt: 'soft light' },
  referenceNotes: ['keep the palette warm'],
  summary: 'Warm, hand-drawn',
  video: { prompt: 'slow push in' },
}

const createHarness = async () => {
  const workflowDefinitions = new FakeWorkflowDefinitionRepository()
  const projects = new FakeProjectRepository(workflowDefinitions)
  const styleProfiles = new FakeStyleProfilesRepository()
  const published: Array<{ scope: AssetScope; styleProfileId?: string | undefined }> = []
  const eventPublisher: StyleProfileWorkflowEventPublisher = {
    publishChanged: async (input) => {
      published.push({ scope: input.scope, styleProfileId: input.styleProfileId })
    },
  }
  const project = await projects.create({
    accountId,
    id: 'project_1',
    name: 'Series',
    timestamp,
    workflowIds: [],
  })
  return {
    project,
    published,
    service: new StyleProfileService(styleProfiles, projects, workflowDefinitions, eventPublisher),
  }
}

describe('StyleProfileService change events', () => {
  test('restores an earlier snapshot as a new version and rejects stale restores', async () => {
    const { project, service } = await createHarness()
    const scope: AssetScope = { id: project.id, type: 'project' }
    const first = await service.upsert(accountId, scope, styleInput)
    const second = await service.upsert(accountId, scope, { ...styleInput, summary: 'Cool, hand-drawn', expectedVersion: first.version })

    const restored = await service.restore(accountId, scope, first.version!, second.version!)
    expect(restored.version).toBe(3)
    expect(restored.summary).toBe(first.summary)
    expect((await service.history(accountId, scope)).map(item => item.version)).toEqual([3, 2, 1])
    await expect(service.restore(accountId, scope, first.version!, second.version!)).rejects.toMatchObject({ code: 'STYLE_PROFILE_VERSION_CONFLICT' })
  })

  test('saving the profile announces it with the row that was written', async () => {
    const { project, published, service } = await createHarness()
    const scope: AssetScope = { id: project.id, type: 'project' }

    const saved = await service.upsert(accountId, scope, styleInput)

    expect(published).toEqual([{ scope, styleProfileId: saved.id }])
  })

  test('deleting the profile announces it without a row id', async () => {
    const { project, published, service } = await createHarness()
    const scope: AssetScope = { id: project.id, type: 'project' }
    await service.upsert(accountId, scope, styleInput)

    await service.remove(accountId, scope)

    expect(published).toHaveLength(2)
    expect(published[1]).toEqual({ scope, styleProfileId: undefined })
  })

  test('reading the profile announces nothing', async () => {
    const { project, published, service } = await createHarness()

    await service.find(accountId, { id: project.id, type: 'project' })

    expect(published).toEqual([])
  })
})
