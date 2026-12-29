/** 在同一个临时数据库中运行 TSK、MED 和 CMP。 */
import { createHash } from 'node:crypto'
import { dirname } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { createComposeResultSettlement, providePersistentCompose, type ComposeTaskId, type EditList } from '@hua/compose'
import { openTestDatabase } from '@hua/db'
import { createPersistentLocalTasks, LOCAL_TASK_MIGRATIONS, type LocalTaskOutcome, type LocalTaskScope } from '@hua/gen-tasks'
import { newCanvasId, newMediaObjectId, newNodeId, uuidv7 } from '@hua/ids'
import { Config, MEDIA_MIGRATIONS } from '@hua/media-store'
import { describe, expect, it, onTestFinished } from 'vitest'
import { Store } from '../../media-store/src/store.ts'
import { composeContract } from './contract.ts'
import { project } from './fixture.ts'

const person = { author: 'person' } as const

function setup(onSettled?: () => void) {
  const ctx = new Context()
  const { database, path, cleanup } = openTestDatabase()
  onTestFinished(async () => {
    try { await ctx.fiber.dispose() } finally { cleanup() }
  })
  database.registerMigrations('media', MEDIA_MIGRATIONS)
  database.registerMigrations('local_tasks', LOCAL_TASK_MIGRATIONS)
  database.registerBackupTable({ table: 'media_objects', entityType: 'media_object' })
  const primary = project()
  const other = project()
  const projects = new Map<LocalTaskScope, typeof primary>([primary, other].map(item => [item.projectId, item]))
  database.transaction(db => {
    for (const { video, audio } of projects.values()) {
      for (const [id, mime] of [[video, 'video/mp4'], [audio, 'audio/wav']] as const) {
        db.writeSyncable('media_objects', {
          id, mime, sha256: createHash('sha256').update(id).digest('hex'), bytes: 100,
          duration_ms: 6000, purpose: 'upload', source_kind: 'file', status: 'ready',
        })
      }
    }
  })

  let time = 100
  const tasks = createPersistentLocalTasks({ database, events: ctx, startJob: spec => ctx.jobs.start(spec), now: () => time })
  ctx.effect(() => () => { tasks.dispose() })
  ctx.provide('huaDb', database)
  ctx.provide('localTasks', tasks)
  ctx.provide('mediaStore', new Store(database, dirname(path), Config({})))
  const pending = Promise.withResolvers<LocalTaskOutcome>()
  const executed: EditList[] = []
  providePersistentCompose(ctx, {
    media(projectId, id) {
      const assets = projects.get(projectId)
      if (id === assets?.video) return { kind: 'video', durationMs: 6000 }
      if (id === assets?.audio) return { kind: 'audio', durationMs: 6000 }
      return undefined
    },
  }, {
    run(execution, edl) {
      executed.push(edl)
      execution.reportProgress({ stage: 'transcode', completed: 1, total: edl.clips.length })
      return pending.promise
    },
    onSettled() { onSettled?.() },
  })

  let running: ReturnType<typeof tasks.run> | undefined
  return {
    ctx, database, compose: ctx.compose, ...primary, otherProjectId: other.projectId, otherEdl: other.edl,
    projects, executed, tasks,
    setTime: (value: number) => { time = value },
    inputs: () => database.read(db => db.all('SELECT task_id,media_id FROM compose_job_inputs ORDER BY task_id,media_id')),
    refs: () => database.read(db => db.all('SELECT media_id,owner_kind,owner_id,role FROM media_runtime_refs ORDER BY owner_id,role,media_id')),
    start: (id: ComposeTaskId) => { running = tasks.run(primary.projectId, id) },
    finish: async (id: ComposeTaskId, status: 'succeeded' | 'failed') => {
      pending.resolve(status === 'succeeded'
        ? { status, outputMediaId: newMediaObjectId() }
        : { status, error: { stage: 'mix', code: 'HUA_COMPOSE_RENDER_FAILED', itemIndex: 0 } })
      await running
      expect(ctx.compose.get(primary.projectId, id).status).not.toBe('running')
    },
  }
}

describe('ctx.compose SQLite 服务契约', () => {
  composeContract(setup)
})

it('原子提交规范化快照与去重的运行态引用，重放跳过预检，执行时读取原快照', async () => {
  const { ctx, database, compose, projectId, edl, projects, inputs, refs, executed, start, finish } = setup()
  edl.canvasId = newCanvasId()
  edl.clips.forEach((clip, index) => {
    clip.nodeId = newNodeId()
    clip.title = '镜头 ' + String(index + 1)
  })
  const original = structuredClone(edl)
  const key = uuidv7()
  const events: string[] = []
  ctx.on('hua/task/local-updated', event => { events.push(event.status) })
  const pending = compose.create(projectId, edl, person, key)
  edl.captions[0]!.text = '提交后修改'
  const queued = await pending
  const { taskId } = queued
  const row = database.read(db => db.get('SELECT * FROM compose_jobs WHERE task_id=?', [taskId]))
  const json = String(row?.edl_json)
  const hash = createHash('sha256').update(json).digest('hex')
  expect(JSON.parse(json)).toEqual(original)
  expect(compose.edl(projectId, taskId)).toEqual(original)
  expect(row).toMatchObject({ project_id: projectId, edl_hash: hash, duration_ms: 8000, output_media_id: null })
  expect(database.read(db => db.get('SELECT input_digest FROM local_tasks WHERE task_id=?', [taskId]))).toEqual({ input_digest: hash })
  const ids = [edl.clips[0]!.mediaId, edl.tracks[0]!.mediaId].sort()
  expect(inputs()).toEqual(ids.map(media_id => ({ task_id: taskId, media_id })))
  expect(refs()).toEqual(ids.map(media_id => ({ media_id, owner_kind: 'compose_job', owner_id: taskId, role: 'input' })))
  expect(database.read(db => db.all('SELECT * FROM media_refs'))).toEqual([])
  projects.delete(projectId)
  const output = { format: original.output.format, fps: original.output.fps, size: original.output.size }
  expect(await compose.create(projectId, { ...original, output }, person, key)).toEqual(queued)
  expect(events).toEqual(['queued'])
  start(taskId)
  expect(executed).toEqual([original])
  expect(compose.list(projectId, 1)[0]?.progress).toEqual({ stage: 'transcode', completed: 1, total: 2 })
  await finish(taskId, 'failed')
  expect(inputs()).toEqual([])
  expect(refs()).toEqual([])
})

it('成片复用上传视频时只按输出任务归属列出成片，独立画布不借用项目标题', async () => {
  const { ctx, database, compose, projectId, video, edl, projects, tasks } = setup()
  const canvasId = newCanvasId()
  const scope = `canvas:${canvasId}` as const
  projects.set(scope, projects.get(projectId)!)
  const store = ctx.mediaStore
  database.transaction(db => db.run(`INSERT INTO media_local_state(media_id,availability,created_at,updated_at)
    VALUES(?,'available',1,1)`, [video]))
  store.registerOwnerKind('library_upload', 'local')
  store.registerOwnerScope('library_upload', () => projectId)
  store.ref(video, { kind: 'library_upload', id: projectId, role: 'input.mp4' })
  const task = await compose.create(scope, edl, person, uuidv7())
  expect(store.list({ canvasId }).items).toEqual([])
  const settle = createComposeResultSettlement(store)
  const local = tasks.get(scope, task.taskId)
  database.transaction(db => { settle(db, { ...local, status: 'succeeded', outputMediaId: video }) })
  expect(store.list({}).items).toMatchObject([{ id: video, kind: 'movie', source: 'generated', title: '' }])
  expect(store.list({ projectId }).items).toMatchObject([{ id: video, kind: 'video', source: 'upload', title: 'input.mp4' }])
  expect(store.list({ canvasId, kind: 'movie' }).items).toMatchObject([{ id: video, title: '', canvasIds: [canvasId], projectIds: [] }])
  expect(store.list({ canvasId, search: 'input' }).items).toEqual([])
  expect(store.list({ projectId, canvasId }).items).toEqual([])
  expect(store.list({ kind: 'video' }).items).toMatchObject([{ id: video, source: 'upload' }])
})

it('成功终态在同一事务记录结果 ID 并登记结果引用', async () => {
  const { ctx, database, compose, projectId, otherProjectId, edl, tasks } = setup()
  const task = await compose.create(projectId, edl, person, uuidv7())
  const local = tasks.get(projectId, task.taskId)
  const outputMediaId = newMediaObjectId()
  database.transaction(db => {
    db.writeSyncable('media_objects', {
      id: outputMediaId, mime: 'video/mp4', sha256: 'f'.repeat(64), bytes: 1,
      purpose: 'compose_output', source_kind: 'file', status: 'ready',
    })
    db.run(`INSERT INTO media_local_state(media_id,availability,created_at,updated_at)
      VALUES(?,'available',1,1)`, [outputMediaId])
  })
  const settle = createComposeResultSettlement(ctx.mediaStore)
  database.transaction(db => {
    settle(db, { ...local, status: 'succeeded', outputMediaId })
  })
  expect(database.read(db => db.get('SELECT output_media_id FROM compose_jobs WHERE task_id=?', [task.taskId])))
    .toEqual({ output_media_id: outputMediaId })
  expect(database.read(db => db.all('SELECT media_id,owner_kind,owner_id,role FROM media_runtime_refs WHERE owner_id=?', [task.taskId])))
    .toContainEqual({ media_id: outputMediaId, owner_kind: 'compose_job', owner_id: task.taskId, role: 'output' })
  ctx.mediaStore.registerOwnerKind('library_upload', 'local')
  ctx.mediaStore.registerOwnerScope('library_upload', () => otherProjectId)
  ctx.mediaStore.ref(outputMediaId, { kind: 'library_upload', id: otherProjectId, role: 'copy.mp4' })
  expect(ctx.mediaStore.list({ projectId }).items).toMatchObject([{ id: outputMediaId, kind: 'movie', title: '' }])
  expect(ctx.mediaStore.list({ projectId: otherProjectId }).items)
    .toMatchObject([{ id: outputMediaId, kind: 'video', source: 'upload', title: 'copy.mp4' }])
})

it('第二条运行态引用失败回滚任务、清单和第一条引用，不发事件且允许原键重试', async () => {
  const { ctx, database, compose, projectId, edl, inputs, refs } = setup()
  const events: string[] = []
  ctx.on('hua/task/local-updated', event => { events.push(event.status) })
  database.transaction(db => {
    db.exec(`
      CREATE TRIGGER reject_second BEFORE INSERT ON media_runtime_refs
      WHEN EXISTS (SELECT 1 FROM media_runtime_refs WHERE owner_id=NEW.owner_id)
      BEGIN SELECT RAISE(ABORT, 'injected failure'); END;`)
  })
  const key = uuidv7()
  const submit = () => compose.create(projectId, edl, person, key)
  await expect(submit()).rejects.toMatchObject({ code: 'HUA_COMPOSE_PERSISTENCE_FAILED' })
  expect(database.read(db => db.all('SELECT * FROM local_tasks'))).toEqual([])
  expect(database.read(db => db.all('SELECT * FROM compose_jobs'))).toEqual([])
  expect(inputs()).toEqual([])
  expect(refs()).toEqual([])
  expect(events).toEqual([])
  database.transaction(db => { db.exec('DROP TRIGGER reject_second') })
  const task = await submit()
  expect(events).toEqual(['queued'])
  expect(refs()).toHaveLength(2)
  await compose.cancel(projectId, task.taskId)
  expect(inputs()).toEqual([])
  expect(refs()).toEqual([])
})

it('排队取消结算失败时保留输入和引用，重试只释放本任务持有的共享素材', async () => {
  let reject = true
  const { compose, projectId, edl, inputs, refs } = setup(() => {
    if (reject) throw new Error('injected settlement failure')
  })
  const first = await compose.create(projectId, edl, person, uuidv7())
  const second = await compose.create(projectId, edl, person, uuidv7())
  const queuedInputs = inputs()
  const queuedRefs = refs()
  expect(queuedInputs).toHaveLength(4)
  expect(queuedRefs).toHaveLength(4)
  await expect(compose.cancel(projectId, first.taskId)).rejects.toMatchObject({ code: 'HUA_COMPOSE_PERSISTENCE_FAILED' })
  expect(compose.get(projectId, first.taskId)).toEqual(first)
  expect(inputs()).toEqual(queuedInputs)
  expect(refs()).toEqual(queuedRefs)
  reject = false
  await compose.cancel(projectId, first.taskId)
  expect(inputs()).toEqual(queuedInputs.filter(row => row.task_id === second.taskId))
  expect(refs()).toEqual(queuedRefs.filter(row => row.owner_id === second.taskId))
})

it('以 TSK 创建时间和同毫秒的任务 ID 倒序取项目最近 1 至 20 项', async () => {
  const { compose, projectId, edl, setTime } = setup()
  const submit = () => compose.create(projectId, edl, person, uuidv7())
  const newest = await submit()
  setTime(99)
  const rest = await Promise.all(Array.from({ length: 21 }, submit))
  rest.sort((a, b) => b.taskId.localeCompare(a.taskId))
  expect(compose.list(projectId, 100)).toEqual([newest, ...rest.slice(0, 19)])
  expect(compose.list(projectId, 0)).toEqual([newest])
})

it('快照损坏时拒绝执行，终态事务仍能释放全部输入', async () => {
  const { compose, projectId, edl, database, tasks, inputs, refs, executed } = setup()
  const { taskId } = await compose.create(projectId, edl, person, uuidv7())
  database.transaction(db => db.run("UPDATE compose_jobs SET edl_json='{}' WHERE task_id=?", [taskId]))
  await tasks.run(projectId, taskId)
  expect(executed).toEqual([])
  expect(compose.get(projectId, taskId)).toMatchObject({
    status: 'failed', error: { code: 'HUA_COMPOSE_PERSISTENCE_FAILED', stage: 'check' },
  })
  expect(inputs()).toEqual([])
  expect(refs()).toEqual([])
})

it('合成任务持有输入期间，MED 只把素材访问权授予任务所属项目', async () => {
  const { ctx, compose, projectId, otherProjectId, edl, video, start, finish } = setup()
  expect(ctx.mediaStore.projectAccess(projectId, video)).toBe(false)
  const { taskId } = await compose.create(projectId, edl, person, uuidv7())
  expect(ctx.mediaStore.projectAccess(projectId, video)).toBe(true)
  expect(ctx.mediaStore.projectAccess(otherProjectId, video)).toBe(false)
  start(taskId)
  await finish(taskId, 'succeeded')
  expect(ctx.mediaStore.projectAccess(projectId, video)).toBe(false)
})

it('项目与独立画布分别保存同一提交键的任务，跨画布不可读写', async () => {
  const { compose, projects, projectId, edl } = setup()
  const scope = `canvas:${newCanvasId()}` as const
  const other = `canvas:${newCanvasId()}` as const
  projects.set(scope, projects.get(projectId)!)
  const key = uuidv7()
  const first = await compose.create(projectId, edl, person, key)
  const next = await compose.create(scope, edl, person, key)
  expect(first.taskId).not.toBe(next.taskId)
  expect(compose.list(scope, 10)).toEqual([next])
  expect(compose.list(projectId, 10)).toEqual([first])
  expect(compose.list(other, 10)).toEqual([])
  await expect(compose.cancel(other, next.taskId)).rejects.toMatchObject({ code: 'HUA_COMPOSE_NOT_FOUND' })
  expect((await compose.cancel(scope, next.taskId)).status).toBe('cancelled')
})
