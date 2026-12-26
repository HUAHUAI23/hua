/** 离线视频供应商返回三段不同颜色的素材，由真实 FLW、TSK、MED 和 CMP 接续。 */
import { mkdir, statfs } from 'node:fs/promises'
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import * as flows from '@hua/flows'
import { createPersistentComposeExecutor, projectComposeMedia, providePersistentCompose } from '@hua/compose'
import {
  createPersistentLocalTasks, GEN_TASK_MIGRATIONS, GenTasksService, LOCAL_TASK_MIGRATIONS, taskProjectScope,
} from '@hua/gen-tasks'
import { newProjectId, uuidv7, type NodeId } from '@hua/ids'
import { Config, MEDIA_MIGRATIONS } from '@hua/media-store'
import { expect, onTestFinished, vi } from 'vitest'
import { createManagedFfmpeg } from '../../compose-fixtures/index.ts'
import { binding, validate } from '../../../packages/generation/gen-tasks/tests/fixture.ts'
import { Store } from '../../../packages/media/media-store/src/store.ts'
import { Derivatives } from '../../../packages/media/media-store/src/derive.ts'
import { video } from './samples.mts'

export const origin = { author: 'person', clientId: 'workbench' } as const

export async function movieHost(ctx: Context, home: string) {
  const { ffmpeg, dispose } = await createManagedFfmpeg({ timeoutMs: 120000 })
  onTestFinished(dispose)
  const database = ctx.huaDb
  database.registerMigrations('media', MEDIA_MIGRATIONS)
  database.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
  database.registerBackupTable({ table: 'media_refs', entityType: 'media_ref' })
  database.registerMigrations('gen_tasks', GEN_TASK_MIGRATIONS)
  database.registerMigrations('local_tasks', LOCAL_TASK_MIGRATIONS)
  const store = new Store(database, home, Config({}), ffmpeg)
  store.registerOwnerKind('task', 'local')
  store.registerOwnerScope('task', taskProjectScope(database, ctx.canvas))
  const derive = new Derivatives(store, () => {})
  ctx.effect(() => () => derive.dispose())
  ctx.provide('mediaStore', store)
  ctx.provide('mediaDerive', derive)
  const connection = { ...binding, kind: 'video' as const, models: [video.model] }
  const colors = ['red', 'green', 'blue', 'yellow']
  const tasks = new GenTasksService({
    database, mediaStore: store,
    validate: draft => ({ ...validate(draft), kind: 'video', params: draft.params ?? {} }),
    estimate: () => ({ amount: 0, currency: 'CNY', metrics: {} }),
    quoteCloud: async () => { throw new Error('离线三镜验收不使用云端报价') },
    selectConnection: () => connection, listConnections: () => [connection],
    releaseConnection() {}, reportConnectionFailure() {}, reportConnectionSuccess() {},
    resolveRoute: async ({ id, format, source }, taskId, submissionToken, signal) => ({
      taskId, submissionToken, connectionId: id, format, source, signal,
      transport: { request: async () => { throw new Error('离线验收禁止联网') } },
    }),
    async submit() {
      const color = colors.shift()
      if (!color) throw new Error('重复派发')
      const path = join(home, color + '.mp4')
      await ffmpeg.run(['-f', 'lavfi', '-i', `color=c=${color}:s=320x180:r=24:d=4`, '-c:v', 'h264', path], {})
      const media = await store.importFile(path, { purpose: 'generation_output' })
      return { status: 'succeeded', outputs: [{ mediaObjectId: media.id }] }
    },
    resolveCaller: () => ({ format: connection.format, key: video.model, start: async () => ({ status: 'running' }) }),
    startJob: spec => ctx.jobs.start(spec),
    emit: (event, task, previous) => ctx.emit(event, task, previous),
  })
  ctx.effect(() => () => tasks.dispose())
  ctx.provide('genTasks', tasks)
  Object.assign(ctx.connections, { resolveSource: () => 'byok' })
  await ctx.plugin(flows)
  const local = createPersistentLocalTasks({ database, events: ctx, startJob: spec => ctx.jobs.start(spec) })
  ctx.effect(() => () => local.dispose())
  ctx.provide('localTasks', local)
  const workRoot = join(home, 'compose')
  await mkdir(workRoot)
  const options = {
    workRoot, mediaStore: store, media: projectComposeMedia(store), ffmpeg,
    async availableBytes() {
      const { bavail, bsize } = await statfs(workRoot)
      return bavail * bsize
    },
  }
  providePersistentCompose(ctx, options, createPersistentComposeExecutor(options, store))
  const projectId = newProjectId()
  const { id: canvasId } = ctx.canvas.create({ title: '回家', projectId })
  async function render(nodes: NodeId[], redo?: NodeId) {
    const clips = []
    for (const nodeId of nodes) {
      if (!redo || redo === nodeId) {
        const run = ctx.flows.run(canvasId, { nodeId }, origin)
        await vi.waitFor(() => expect(ctx.flows.status(run.id).status).toBe('succeeded'), { timeout: 10000 })
        const taskId = ctx.flows.status(run.id).nodes[0]!.genTaskId!
        expect(tasks.get(taskId)).toMatchObject({ status: 'succeeded', resources: [{ mediaId: ctx.flows.effectiveOutput(canvasId, nodeId)?.[0] }] })
      }
      const mediaId = ctx.flows.effectiveOutput(canvasId, nodeId)?.[0]
      if (!mediaId) throw new Error('缺少视频')
      clips.push({ mediaId, inMs: 0, outMs: 4000, audio: 'mute' as const, dissolveMs: 0 })
    }
    expect(new Set(clips.map(clip => clip.mediaId)).size).toBe(3)
    const edl = {
      version: 1, clips, captions: [], tracks: [], output: { size: '1920x1080', fps: 30, format: 'mp4' },
    } as const
    const submit = () => ctx.compose.create(projectId, edl, { author: 'person' }, uuidv7())
    if (redo) {
      const cancelled = await submit()
      expect(await ctx.compose.cancel(projectId, cancelled.taskId)).toMatchObject({ status: 'cancelled' })
    }
    const { taskId } = await submit()
    await local.run(projectId, taskId)
    const result = ctx.compose.get(projectId, taskId)
    expect(result).toMatchObject({ status: 'succeeded' })
    const mediaObjectId = result.outputMediaId!
    expect(store.get(mediaObjectId)?.durationMs).toBe(12000)
    ctx.canvas.apply(canvasId, [{ op: 'add_node', node: {
      nodeType: 'local_upload', title: '成片', media: { mediaObjectId, kind: 'video', mimeType: 'video/mp4' },
    } }], origin)
    return mediaObjectId
  }
  return { canvasId, render }
}
