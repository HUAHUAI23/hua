import { describe, expect, test } from 'bun:test'

import { FakeGenerationProfilesRepository } from '../../../test/doubles/agent/fake-generation-profiles.repository'
import { FakeProjectRepository } from '../../../test/doubles/projects/fake-project.repository'
import { FakeWorkflowDefinitionRepository } from '../../../test/doubles/workflows/fake-workflow-definition.repository'
import { ModelRegistry } from '../../tasks/models/model-registry'
import { registerTaskModels } from '../../tasks/models/register-models'
import { GenerationProfileService } from './generation-profile.service'

const setup = async (realPersonAvailable = true) => {
  const profiles = new FakeGenerationProfilesRepository()
  const workflows = new FakeWorkflowDefinitionRepository()
  await workflows.create({ accountId: 'acct', id: 'wf', name: 'Canvas', timestamp: new Date().toISOString(), version: 1 })
  // No connection serves any model: the frame is still a setting the canvas can hold.
  const service = new GenerationProfileService(profiles, registerTaskModels(new ModelRegistry()), new FakeProjectRepository(workflows), workflows,
    { listAvailableModelKeys: async () => new Set<string>() }, { forAccount: async () => ({ available: realPersonAvailable }) })
  return { service }
}

describe('the video frame of a canvas', () => {
  test('is set without a usable connection and keeps the model the canvas resolves to', async () => {
    const { service } = await setup()
    const before = await service.resolve('acct', { workflowId: 'wf' })
    await service.setVideoFrame('acct', 'wf', '9:16')
    const after = await service.resolve('acct', { workflowId: 'wf' })
    expect(after.videoDefaults).toMatchObject({ model: before.videoDefaults.model, aspectRatio: '9:16' })
    expect(after.imageDefaults).toEqual(before.imageDefaults)
  })

  test('a frame the model does not take is refused', async () => {
    const { service } = await setup()
    await expect(service.setVideoFrame('acct', 'wf', '7:3')).rejects.toMatchObject({ code: 'GENERATION_PROFILE_MODEL_UNKNOWN' })
  })
})

describe('real-person mode of a canvas', () => {
  test('is switched alone: the canvas keeps its frame and models', async () => {
    const { service } = await setup()
    await service.setVideoFrame('acct', 'wf', '9:16')
    await service.setRealPersonMode('acct', 'wf', true)
    expect(await service.realPersonMode('acct', 'wf')).toBe(true)
    expect((await service.resolve('acct', { workflowId: 'wf' })).videoDefaults.aspectRatio).toBe('9:16')
    await service.setRealPersonMode('acct', 'wf', false)
    expect(await service.realPersonMode('acct', 'wf')).toBe(false)
  })

  test('is not switched on while no video connection can register media; switching it off always works', async () => {
    const { service } = await setup(false)
    expect(await service.realPersonAvailable('acct')).toBe(false)
    await expect(service.setRealPersonMode('acct', 'wf', true)).rejects.toMatchObject({ code: 'REAL_PERSON_UNAVAILABLE' })
    await service.setRealPersonMode('acct', 'wf', false)
  })
})

describe('AI quality review switch of a canvas', () => {
  test('follows the project, then on; a canvas choice wins and other switches keep it', async () => {
    const { service } = await setup()
    expect(await service.qualityReview('acct', 'wf')).toBe(true)
    await service.upsertLayer('acct', { scope: { type: 'workflow', id: 'wf' }, imageDefaults: null, videoDefaults: null, qualityReview: false })
    expect(await service.qualityReview('acct', 'wf')).toBe(false)
    // Switching something else on the canvas leaves the review switch as it is.
    await service.setShotContinuity('acct', 'wf', false)
    await service.setRealPersonMode('acct', 'wf', true)
    await service.setVideoFrame('acct', 'wf', '9:16')
    expect(await service.qualityReview('acct', 'wf')).toBe(false)
    expect((await service.findLayer('acct', { type: 'workflow', id: 'wf' })).item.qualityReview).toBe(false)
    // An edit that leaves the switch out keeps it.
    await service.upsertLayer('acct', { scope: { type: 'workflow', id: 'wf' }, imageDefaults: null, videoDefaults: null })
    expect(await service.qualityReview('acct', 'wf')).toBe(false)
    await service.upsertLayer('acct', { scope: { type: 'workflow', id: 'wf' }, imageDefaults: null, videoDefaults: null, qualityReview: null })
    expect(await service.qualityReview('acct', 'wf')).toBe(true)
  })

  test('what following shows is off and unavailable while the platform has review switched off', async () => {
    const profiles = new FakeGenerationProfilesRepository()
    const workflows = new FakeWorkflowDefinitionRepository()
    await workflows.create({ accountId: 'acct', id: 'wf', name: 'Canvas', timestamp: new Date().toISOString(), version: 1 })
    const service = new GenerationProfileService(profiles, registerTaskModels(new ModelRegistry()), new FakeProjectRepository(workflows), workflows,
      { listAvailableModelKeys: async () => new Set<string>() }, undefined, undefined, { enabled: async () => false })
    const layer = await service.findLayer('acct', { type: 'workflow', id: 'wf' })
    expect(layer.inherited).toMatchObject({ qualityReview: false, qualityReviewAvailable: false, qualityReviewSource: 'platform' })
  })
})
