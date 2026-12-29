/** 工作台 Remote 权限、选版和清单预检。 */
import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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
  Object.defineProperty(ctx, 'invocation', { value: { peer: { principal: { kind: 'owner' } } } })
  expect(controller.plan(scope)).toEqual({ kind: 'planned', draft: edl, jianyingConnected: false })
  expect(plan).toHaveBeenCalledWith({ scope: { kind: 'project', id: projectId }, canvasId: scope.canvasId })
  plan.mockImplementationOnce(() => { throw { code: 'HUA_COMPOSE_PLANNER_INVALID_INPUT', issues: [
    { itemIndex: 1, reason: 'missing_output' },
  ] } })
  expect(controller.plan(scope)).toMatchObject({ kind: 'invalid', issues: [{ index: 1, code: 'missing_output' }] })
  const otherCanvas = newCanvasId()
  const canvas = { get: (id: string) => ({ id, projectId }) }
  ctx.provide('canvas', canvas)
  const input = { ...scope, draft: edl }
  expect(await controller.validate(input)).toMatchObject({ kind: 'validated', durationMs: 8000 })
  expect(await controller.validate({ ...input, projectId: newProjectId() })).toMatchObject({
    kind: 'invalid', issues: [{ section: 'clips', index: 0, code: 'HUA_COMPOSE_MEDIA_UNAVAILABLE' }],
  })
  expect(await controller.validate({ projectId, draft: {
    ...edl, tracks: edl.tracks.map(track => ({ ...track, outMs: 6000 })),
  } })).toMatchObject({ kind: 'invalid', issues: [{ section: 'tracks', index: 0 }] })
  expect(await controller.validate({ projectId, draft: {
    ...edl, captions: [{ startMs: 0, endMs: 1, text: '' }, { startMs: 2, endMs: 3, text: '' }],
  } })).toMatchObject({ kind: 'invalid', issues: [{ index: 0 }, { index: 1 }] })
  const key = uuidv7()
  const reply = await controller.create(input, key)
  const task = await fake.create(projectId, { ...edl, canvasId: scope.canvasId }, { author: 'person' }, key)
  expect(reply).toEqual({ kind: 'submitted', taskId: task.taskId })

  const abort = new AbortController()
  const stream = controller.watch({ projectId }, abort.signal)[Symbol.asyncIterator]()
  expect((await stream.next()).value).toMatchObject([{ status: 'queued' }])
  const list = vi.spyOn(fake, 'list')
  const next = stream.next()
  ctx.emit('hua/task/local-updated', { kind: 'compose', projectId: newProjectId(), ...task, status: 'queued' })
  await Promise.resolve()
  expect(list).not.toHaveBeenCalled()
  await expect(controller.cancel({ projectId: newProjectId(), taskId: task.taskId })).rejects.toThrow('HUA_COMPOSE_NOT_FOUND')
  await expect(controller.save({ projectId, taskId: task.taskId }, abort.signal)).rejects.toThrow('HUA_COMPOSE_NOT_FOUND')
  expect(await controller.cancel({ projectId, taskId: task.taskId })).toBe('cancelled')
  ctx.emit('hua/task/local-settled', {
    kind: 'compose', projectId, ...fake.get(projectId, task.taskId), status: 'cancelled', initiator: { author: 'person' },
  })
  expect((await next).value).toMatchObject([{ status: 'cancelled' }])
  const end = stream.next()
  abort.abort()
  expect((await end).done).toBe(true)

  const dir = await mkdtemp(join(tmpdir(), 'hua-controller-materials-'))
  onTestFinished(() => rm(dir, { recursive: true, force: true }))
  await writeFile(join(dir, 'v.mp4'), 'video')
  await writeFile(join(dir, 'a.wav'), 'audio')
  const exportCtx = new Context()
  onTestFinished(async () => { await exportCtx.fiber.dispose() })
  Object.defineProperty(exportCtx, 'invocation', { value: { peer: { principal: { kind: 'owner' } } } })
  exportCtx.provide('compose', fake)
  exportCtx.provide('canvas', canvas)
  exportCtx.provide('mediaStore', {
    get: (id: typeof video) => id === video
      ? { id, status: 'ready', mime: 'video/mp4', bytes: 5, durationMs: 6000 }
      : { id, status: 'ready', mime: 'audio/wav', bytes: 5, durationMs: 5000 },
    pathFor: (id: typeof video) => join(dir, id === video ? 'v.mp4' : 'a.wav'),
  })
  const exportController = new ComposeController(
    exportCtx,
    plan,
    id => ({ canvasTitle: id === scope.canvasId ? '第二集' : '其他画布', labels: new Map([[video, [{ title: '海面镜头' }]], [audio, [{ title: '海浪声' }]]]) }),
    async () => join(dir, 'picked'),
  )
  const signal = new AbortController().signal
  const saved = await exportController.exportMaterials({ projectId, canvasId: otherCanvas, taskId: task.taskId }, signal)
  expect(saved).toEqual({ kind: 'saved', totalItems: edl.clips.length + edl.tracks.length, hasSubtitles: edl.captions.length > 0, jianyingConnected: false })
  const manifest: unknown = JSON.parse(await readFile(join(dir, 'picked', 'manifest.json'), 'utf8'))
  expect(manifest).toMatchObject({ canvasId: scope.canvasId, canvasTitle: '第二集' })
  const unbound = await fake.create(projectId, edl, { author: 'person' }, uuidv7())
  await exportController.exportMaterials({ projectId, canvasId: otherCanvas, taskId: unbound.taskId }, signal)
  const [folder] = await readdir(join(dir, 'picked'), { withFileTypes: true }).then(items => items.filter(item => item.isDirectory()))
  const unboundManifest: unknown = JSON.parse(await readFile(join(dir, 'picked', folder!.name, 'manifest.json'), 'utf8'))
  expect(unboundManifest).not.toHaveProperty('canvasId')
  expect(unboundManifest).not.toHaveProperty('canvasTitle')
  expect(JSON.stringify(unboundManifest)).not.toContain('海面镜头')
})
