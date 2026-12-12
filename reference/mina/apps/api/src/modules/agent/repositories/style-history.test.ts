import { expect, test } from 'bun:test'
import { FakeStyleProfilesRepository } from '../../../test/doubles/agent/fake-style-profiles.repository'
const scope = { type: 'project' as const, id: 'project_1' }
const input = { accountId: 'account_1', scope, id: 'style_1', summary: '自然电影感', image: { prompt: '暖色柔光' }, video: { prompt: '缓慢推进' }, referenceNotes: ['真实材质'], timestamp: new Date().toISOString() }

test('style history records each incremental edit, retains immutable snapshots and checks stale writes', async () => {
  const repository = new FakeStyleProfilesRepository()
  const first = await repository.upsertByScope({ ...input, expectedVersion: 0, actor: 'ai', sourceMessageId: 'm1' })
  const second = await repository.upsertByScope({ ...input, image: { prompt: '冷色柔光' }, expectedVersion: first.version, actor: 'ai', sourceMessageId: 'm2' })
  const third = await repository.upsertByScope({ ...input, image: second.image, video: { prompt: '固定镜头' }, expectedVersion: second.version, actor: 'human' })
  const history = await repository.history({ accountId: input.accountId, scope })
  expect(history.map(revision => revision.changed)).toEqual([['videoPrompt'], ['imagePrompt'], ['summary', 'imagePrompt', 'imageNegative', 'videoPrompt', 'videoNegative', 'referenceNotes']])
  expect(history[0]!.before?.image.prompt).toBe('冷色柔光')
  expect(history[1]!.before?.image.prompt).toBe('暖色柔光')
  expect(history[0]!.after.video.prompt).toBe('固定镜头')
  await expect(repository.upsertByScope({ ...input, expectedVersion: 1 })).rejects.toMatchObject({ code: 'STYLE_PROFILE_VERSION_CONFLICT' })
  expect((await repository.findByScope({ accountId: input.accountId, scope }))?.version).toBe(third.version)
  expect(await repository.history({ accountId: 'other', scope })).toEqual([])
  // Retrying a completed AI save does not duplicate history or replace later edits.
  const retry = await repository.upsertByScope({ ...input, image: second.image, expectedVersion: first.version, actor: 'ai', sourceMessageId: 'm2' })
  expect(retry.version).toBe(second.version)
  expect(await repository.history({ accountId: input.accountId, scope })).toHaveLength(3)
  expect((await repository.findByScope({ accountId: input.accountId, scope }))?.video.prompt).toBe('固定镜头')
})

test('history exposes the known legacy snapshot without inventing a creation diff or writing on read', async () => {
  const { StyleProfileService } = await import('../services/style-profile.service')
  const { FakeProjectRepository } = await import('../../../test/doubles/projects/fake-project.repository')
  const { FakeWorkflowDefinitionRepository } = await import('../../../test/doubles/workflows/fake-workflow-definition.repository')
  const workflows = new FakeWorkflowDefinitionRepository(), projects = new FakeProjectRepository(workflows)
  await projects.create({ id: scope.id, accountId: input.accountId, name: 'Style test', timestamp: input.timestamp, workflowIds: [] })
  const repository = new FakeStyleProfilesRepository()
  const current = await repository.upsertByScope(input)
  // Emulate a profile written before immutable revision tracking existed.
  repository.history = async () => []
  const service = new StyleProfileService(repository, projects, workflows)
  const history = await service.history(input.accountId, scope)
  expect(history).toHaveLength(1)
  expect(history[0]).toMatchObject({ version: current.version, baseline: true, actor: 'system', changed: [], after: { summary: input.summary } })
  expect(history[0]!.before).toBeUndefined()
  expect(await service.history(input.accountId, scope)).toEqual(history)
  expect(await repository.findByScope({ accountId: input.accountId, scope })).toEqual(current)
  await expect(service.history('other_account', scope)).rejects.toMatchObject({ code: 'PROJECT_NOT_FOUND' })
})
