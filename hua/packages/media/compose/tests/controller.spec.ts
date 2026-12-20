/** 工作台 Remote 权限、选版和清单预检。 */
import { Context } from '@deepseek-ai/cordis'
import { ComposeController, createFakeCompose } from '@hua/compose'
import { newCanvasId, newProjectId, uuidv7 } from '@hua/ids'
import { expect, it, onTestFinished, vi } from 'vitest'
import { project } from './fixture.ts'

it('仅本人可按当前项目选版，逐行报告问题并以人工身份入队', async () => {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const { projectId, edl, video, audio } = project()
  const scope = { projectId, canvasId: newCanvasId() }
  const fake = createFakeCompose({
    media(id, mediaId) {
      if (id !== projectId) return undefined
      if (mediaId === video) return { kind: 'video', durationMs: 6000 }
      if (mediaId === audio) return { kind: 'audio', durationMs: 5000 }
      return undefined
    },
  })
  ctx.provide('compose', fake)
  const plan = vi.fn(() => ({ edl }))
  const controller = new ComposeController(ctx, plan)
  expect(() => controller.plan(scope)).toThrow('HUA_COMPOSE_NOT_FOUND')
  const owner = Object.create(ctx, { invocation: { value: { peer: { principal: { kind: 'owner' } } } } })
  const remote: ComposeController = Object.create(controller, { ctx: { value: owner } })
  expect(remote.plan(scope)).toEqual({ kind: 'planned', draft: edl })
  expect(plan).toHaveBeenCalledWith({ scope: { kind: 'project', id: projectId }, canvasId: scope.canvasId })
  plan.mockImplementationOnce(() => { throw { code: 'HUA_COMPOSE_PLANNER_INVALID_INPUT', issues: [
    { itemIndex: 1, reason: 'missing_output' },
  ] } })
  expect(remote.plan(scope)).toMatchObject({ kind: 'invalid', issues: [{ index: 1, code: 'missing_output' }] })
  const input = { projectId, draft: edl }
  expect(await remote.validate(input)).toMatchObject({ kind: 'validated', durationMs: 8000 })
  expect(await remote.validate({ ...input, projectId: newProjectId() })).toMatchObject({
    kind: 'invalid', issues: [{ section: 'clips', index: 0, code: 'HUA_COMPOSE_MEDIA_UNAVAILABLE' }],
  })
  expect(await remote.validate({ projectId, draft: {
    ...edl, tracks: edl.tracks.map(track => ({ ...track, outMs: 6000 })),
  } })).toMatchObject({ kind: 'invalid', issues: [{ section: 'tracks', index: 0 }] })
  expect(await remote.validate({ projectId, draft: {
    ...edl, captions: [{ startMs: 0, endMs: 1, text: '' }, { startMs: 2, endMs: 3, text: '' }],
  } })).toMatchObject({ kind: 'invalid', issues: [{ index: 0 }, { index: 1 }] })
  const key = uuidv7()
  const reply = await remote.create(input, key)
  const task = await fake.create(projectId, edl, { author: 'person' }, key)
  expect(reply).toEqual({ kind: 'submitted', taskId: task.taskId })
})
