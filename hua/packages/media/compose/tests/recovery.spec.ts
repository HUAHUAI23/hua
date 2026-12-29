/** 在同一个 HUA_HOME 重开 SQLite、MED、TSK 与 CMP，覆盖终态提交两侧。 */
import { existsSync } from 'node:fs'
import fs, { mkdir, open, readdir, writeFile } from 'node:fs/promises'
import { dirname, join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import LocalSubprocessRuntime from '@deepseek-ai/dsh-subprocess-local'
import * as Compose from '@hua/compose'
import { TaskInitiatorSchema } from '@hua/contracts'
import * as Db from '@hua/db'
import { Config, type Ffmpeg } from '@hua/ffmpeg'
import { createPersistentLocalTasks, LOCAL_TASK_MIGRATIONS } from '@hua/gen-tasks'
import { newProjectId, uuidv7 } from '@hua/ids'
import * as Media from '@hua/media-store'
import { expect, it, onTestFinished, vi } from 'vitest'
import { execute } from '../../ffmpeg/src/process.ts'
import { managed } from '../../ffmpeg/tests/managed.ts'
import { createWorkspace, runInWorkspace } from '../src/workspace.ts'
import { project } from './fixture.ts'
import { sandbox } from './render-fixture.ts'

vi.mock(import('node:fs/promises'), async original => {
  const actual = await original()
  return { ...actual, open: vi.fn(actual.open) }
})

const agent = TaskInitiatorSchema.parse({ author: 'agent', sessionId: 'compose-session', callId: 'call' })

async function setup(service?: Ffmpeg, orphan?: string) {
  const home = await sandbox()
  vi.stubEnv('HUA_HOME', home)
  const root = join(home, 'tmp', 'compose')
  const projectId = newProjectId()
  const settled: string[] = []
  const imports: string[] = []
  let current: Context | undefined
  onTestFinished(async () => {
    try { await current?.fiber.dispose() } finally { vi.unstubAllEnvs() }
  })
  const ffmpeg: Ffmpeg = service ?? {
    resolve: () => ({ ffmpeg: '', ffprobe: '', version: 'test' }),
    async run(args) {
      const output = args.at(-1)!
      if (output !== '-') await writeFile(output, '0000ftypmp42-rendered')
      return ''
    },
    async probe() {
      return {
        format: { duration: '4.000000', format_name: 'mov,mp4,m4a,3gp,3g2,mj2' },
        streams: [
          { codec_name: 'h264', codec_type: 'video', width: 1920, height: 1080, avg_frame_rate: '30/1', pix_fmt: 'yuv420p' },
          { codec_name: 'aac', codec_type: 'audio', sample_rate: 48000, channels: 2 },
        ],
      }
    },
  }
  const run = vi.fn<Ffmpeg['run']>((args, options) => ffmpeg.run(args, options))
  async function boot(dispatch = false) {
    await current?.fiber.dispose()
    const ctx = new Context()
    current = ctx
    await ctx.plugin(LocalSubprocessRuntime).await()
    await ctx.plugin(Db, {}).await()
    ctx.provide('ffmpeg', { ...ffmpeg, run })
    await ctx.plugin(Media, {}).await()
    ctx.effect(() => ctx.mediaStore.registerOwnerKind('fixture', 'local'))
    ctx.effect(() => ctx.mediaStore.registerOwnerScope('fixture', () => projectId))
    ctx.effect(() => ctx.huaDb.registerMigrations('local_tasks', LOCAL_TASK_MIGRATIONS))
    ctx.on('hua/task/local-settled', event => { settled.push(event.status) })
    ctx.on('hua/media/imported', event => { if (event.purpose === 'compose_output') imports.push(event.id) })
    const tasks = createPersistentLocalTasks({
      database: ctx.huaDb, events: ctx, startJob: spec => ctx.jobs.start(spec),
      ...(dispatch ? { dispatch: { onError(error: unknown) { throw error } } } : {}),
    })
    ctx.effect(() => () => { tasks.dispose() })
    ctx.provide('localTasks', tasks)
    const composePlugin = await ctx.plugin(Compose, {}).await()
    return { ctx, tasks, composePlugin, compose: ctx.compose }
  }

  if (orphan) await mkdir(join(root, orphan, '1'), { recursive: true })
  const host = await boot()
  const source = join(home, 'source.mp4')
  if (service) await service.run(['-f', 'lavfi', '-i', 'color=s=320x180:d=4', '-c:v', 'h264', source])
  else await writeFile(source, '0000ftypmp42-original')
  const owner = { kind: 'fixture', id: uuidv7(), role: 'source' }
  const video = await host.ctx.mediaStore.importFile(source, { purpose: 'upload', owner })
  const edl = { ...project().edl, clips: [{ mediaId: video.id, inMs: 0, outMs: 4000, audio: 'keep' as const, dissolveMs: 0 }], tracks: [], captions: [] }
  const key = uuidv7()
  const submit = () => host.compose.create(projectId, edl, agent, key)
  const refs = () => current!.huaDb.read(db => db.all("SELECT media_id,role FROM media_runtime_refs WHERE owner_kind='compose_job'"))
  const receipts = () => current!.huaDb.read(db => db.all('SELECT task_id,state FROM local_task_deliveries'))
  return { ...host, boot, submit, refs, receipts, root, settled, imports, projectId, owner, video, edl, key, run }
}

it('首次启动先迁移 CMP，跳过没有合成记录的工作目录', async () => {
  const orphan = uuidv7()
  const { root, ctx } = await setup(undefined, orphan)
  expect(existsSync(join(root, orphan, '1'))).toBe(true)
  expect(ctx.huaDb.read(db => db.all('SELECT * FROM compose_jobs'))).toEqual([])
})

it('排队重启在调度前恢复输入权限，成功后再次启动不重复发布', async () => {
  const { ctx, submit, projectId, video, owner, refs, receipts, boot, settled, imports, root, edl, key } = await setup()
  await expect(ctx.compose.validate(newProjectId(), edl)).rejects.toMatchObject({ code: 'HUA_COMPOSE_MEDIA_UNAVAILABLE' })
  const { taskId } = await submit()
  ctx.mediaStore.unref(video.id, owner)
  ctx.mediaStore.unref(video.id, { kind: 'compose_job', id: taskId, role: 'input' })
  expect(ctx.mediaStore.projectAccess(projectId, video.id)).toBe(false)
  const restarted = await boot(true)
  await vi.waitFor(() => { expect(settled).toEqual(['succeeded']) })
  const result = restarted.compose.get(projectId, taskId)
  expect(result.outputMediaId).toBeDefined()
  expect(imports).toEqual([result.outputMediaId])
  await vi.waitFor(async () => { expect(await readdir(root)).toEqual([]) })
  const again = await boot()
  expect(await again.compose.create(projectId, edl, agent, key)).toEqual(result)
  expect(again.ctx.mediaStore.projectAccess(projectId, result.outputMediaId!)).toBe(true)
  expect(refs()).toEqual([{ media_id: result.outputMediaId, role: 'output' }])
  expect(receipts()).toEqual([{ task_id: taskId, state: 'pending' }])
  expect(settled).toEqual(['succeeded'])
  expect(imports).toHaveLength(1)
})

it('MED 导入后终态提交失败，重启两次只结算一次中断，保留未引用原件', async () => {
  const { ctx, tasks, submit, projectId, refs, receipts, boot, settled, imports, root, run, video } = await setup()
  const { taskId } = await submit()
  ctx.huaDb.transaction(db => {
    db.exec(`CREATE TRIGGER reject_success BEFORE UPDATE OF status ON local_tasks
      WHEN NEW.status='succeeded' BEGIN SELECT RAISE(ABORT, 'injected failure'); END;`)
  })
  await expect(tasks.run(projectId, taskId)).rejects.toThrow()
  expect(imports).toHaveLength(1)
  expect(settled).toEqual([])
  expect(refs()).toEqual([{ media_id: video.id, role: 'input' }])
  expect(receipts()).toEqual([])
  expect(existsSync(join(root, taskId, '1', 'output.mp4'))).toBe(true)
  run.mockClear()
  for (let i = 0; i < 2; i++) {
    const restored = await boot()
    expect(restored.compose.get(projectId, taskId)).toMatchObject({
      status: 'failed', error: { stage: 'import', code: 'HUA_COMPOSE_INTERRUPTED' },
    })
    expect(restored.ctx.huaDb.read(db => db.get('SELECT output_media_id FROM compose_jobs'))).toEqual({ output_media_id: null })
    expect(restored.ctx.huaDb.read(db => db.all('SELECT * FROM compose_job_inputs'))).toEqual([])
    expect(restored.ctx.huaDb.read(db => db.get("SELECT status FROM media_objects WHERE purpose='compose_output'"))).toEqual({ status: 'ready' })
    expect(refs()).toEqual([])
    expect(receipts()).toEqual([{ task_id: taskId, state: 'pending' }])
    expect(settled).toEqual(['failed'])
    expect(imports).toHaveLength(1)
    expect(run).not.toHaveBeenCalled()
    expect(await readdir(root)).toEqual([])
  }
})

it('恢复已落库的取消请求，只删除对应代次，重复启动不发布迟到结果', async () => {
  const { tasks, submit, projectId, refs, receipts, boot, settled, imports, root } = await setup()
  const { taskId } = await submit()
  tasks.claim(projectId, taskId)
  await tasks.cancel(projectId, taskId)
  const parent = join(root, taskId)
  await mkdir(join(parent, '1'), { recursive: true })
  await mkdir(join(parent, '2'))
  await writeFile(join(parent, '1', 'part.mp4'), 'partial')
  for (let i = 0; i < 2; i++) {
    const restored = await boot()
    expect(restored.compose.get(projectId, taskId).status).toBe('cancelled')
    expect(refs()).toEqual([])
    expect(receipts()).toEqual([{ task_id: taskId, state: 'pending' }])
    expect(settled).toEqual(['cancelled'])
    expect(imports).toEqual([])
    expect(await readdir(parent)).toEqual(['2'])
  }
})

async function checkFailure(fixture: Awaited<ReturnType<typeof setup>>, error: { stage: string; code: string; itemIndex?: number }) {
  const { tasks, submit, projectId, refs, receipts, boot, settled, imports, root, run } = fixture
  const { taskId } = await submit()
  const result = await tasks.run(projectId, taskId)
  expect(result).toMatchObject({ status: 'failed', error })
  run.mockClear()
  for (let i = 0; i <= 2; i++) {
    const host = i === 0 ? fixture : await boot()
    expect(host.tasks.get(projectId, taskId)).toEqual(result)
    const row = host.ctx.huaDb.read(db => db.get('SELECT error_json FROM local_tasks WHERE task_id=?', [taskId]))
    expect(JSON.parse(String(row?.error_json))).toEqual(error)
    expect(refs()).toEqual([])
    expect(receipts()).toEqual([{ task_id: taskId, state: 'pending' }])
    expect(settled).toEqual(['failed'])
    expect(imports).toEqual([])
    expect(run).not.toHaveBeenCalled()
    expect(await readdir(root)).toEqual([])
  }
}

const hasFullDevice = ['/usr/bin/ffmpeg', '/usr/bin/ffprobe', '/dev/full'].every(path => existsSync(path))

it.runIf(hasFullDevice).each([
  ['full', 'HUA_COMPOSE_NO_SPACE'],
  ['encoder', 'HUA_COMPOSE_RENDER_FAILED'],
])('真实转码失败 %s 只保存错误码与片段位置，两次重启不重复结算', { timeout: 30000 }, async (mode, code) => {
  const service = await managed(await sandbox())
  const fixture = await setup(service)
  const transcode = vi.fn<Ffmpeg['run']>((args, options) => {
    const output = mode === 'full' ? ['-y', '-f', 'mp4', '/dev/full'] : ['-c:v', 'missing_encoder', args.at(-1)!]
    return service.run([...args.slice(0, -1), ...output], options)
  })
  fixture.run.mockImplementation((args, options) => args.at(-1)?.endsWith('/normalized.mp4')
    ? transcode(args, options) : service.run(args, options))
  await checkFailure(fixture, { code, stage: 'transcode', itemIndex: 0 })
  expect(transcode).toHaveBeenCalledOnce()
})

it.each([
  ['EIO', 'HUA_COMPOSE_IMPORT_FAILED'],
  ['ENOSPC', 'HUA_COMPOSE_NO_SPACE'],
])('导入写入 %s 失败后两次重启均不再渲染或发布结果', async (errno, code) => {
  const fixture = await setup()
  const folder = join(dirname(fixture.root), 'media-imports')
  const write = vi.fn<() => Promise<void>>().mockRejectedValue(Object.assign(new Error('write failed'), { code: errno }))
  vi.mocked(open).mockImplementation(async (path, flags, mode) => {
    const handle = await fs.open(path, flags, mode)
    if (typeof path === 'string' && dirname(path) === folder && flags === 'wx') handle.writeFile = write
    return handle
  })
  onTestFinished(() => { vi.mocked(open).mockReset() })
  await checkFailure(fixture, { code, stage: 'import' })
  expect(write).toHaveBeenCalledOnce()
  expect(await readdir(folder)).toEqual([])
})

const resident = "require('node:fs').writeFileSync(process.argv[1], 'partial'); setInterval(() => {}, 1000)"

it('卸载中止提交预检，迟到的预检结果和旧服务都不能入队', async () => {
  const { composePlugin, submit, tasks, projectId, refs, run } = await setup()
  const started = Promise.withResolvers<AbortSignal>()
  run.mockImplementationOnce(async (_args, options) => {
    const signal = options!.signal!
    started.resolve(signal)
    await new Promise<void>(resolve => {
      signal.addEventListener('abort', () => { resolve() }, { once: true })
    })
    return ''
  })
  const request = expect(submit()).rejects.toMatchObject({ code: 'HUA_COMPOSE_INTERRUPTED' })
  const signal = await started.promise
  await composePlugin.dispose()
  expect(signal.aborted).toBe(true)
  await request
  await expect(submit()).rejects.toMatchObject({ code: 'HUA_COMPOSE_INTERRUPTED' })
  expect(tasks.list(projectId, 20)).toEqual([])
  expect(refs()).toEqual([])
})

it('导入完成时卸载，等待终态监听清理已保留的成片目录', async () => {
  const { ctx, composePlugin, tasks, submit, projectId, refs, receipts, settled, imports, root } = await setup()
  const { taskId } = await submit()
  let disposal: Promise<void> | undefined
  ctx.on('hua/task/local-updated', ({ progress }) => {
    if (progress.stage === 'import' && progress.completed === 1) disposal = composePlugin.dispose()
  })
  const result = await tasks.run(projectId, taskId)
  expect(disposal).toBeDefined()
  await disposal
  expect(result).toMatchObject({ status: 'failed', error: { code: 'HUA_COMPOSE_INTERRUPTED', stage: 'import' } })
  expect(imports).toHaveLength(1)
  expect(settled).toEqual(['failed'])
  expect(receipts()).toEqual([{ task_id: taskId, state: 'pending' }])
  expect(refs()).toEqual([])
  expect(await readdir(root)).toEqual([])
})

it('只卸载 CMP 会终止常驻转码并完成结算，同一 TSK 重载后不重复发布', async () => {
  const { ctx, composePlugin, tasks, submit, projectId, refs, receipts, settled, imports, root, run, edl, key } = await setup()
  const { taskId } = await submit()
  const part = join(root, taskId, '1', 'partial.mp4')
  const spawn = vi.spyOn(ctx.subprocess, 'spawn')
  const render = run.getMockImplementation()!
  let signal: AbortSignal | undefined
  run.mockImplementation((args, options) => {
    if (!args.at(-1)?.endsWith('normalized.mp4')) return render(args, options)
    signal = options?.signal
    return execute(ctx.subprocess, Config({ resourceRoot: root }), AbortSignal.timeout(15000),
      process.execPath, ['-e', resident, part], options ?? {})
  })
  const running = tasks.run(projectId, taskId)
  await vi.waitFor(() => { expect(existsSync(part)).toBe(true) }, { timeout: 5000 })
  const child = spawn.mock.results[0]
  if (child?.type !== 'return') throw new Error('Expected a managed child process')
  expect(signal?.aborted).toBe(false)
  await composePlugin.dispose()
  expect(signal?.aborted).toBe(true)
  expect(await child.value.waitForExit(AbortSignal.timeout(1000))).toBe(true)
  expect(settled).toEqual(['failed'])
  expect(refs()).toEqual([])
  expect(await readdir(root)).toEqual([])
  const result = await running
  expect(result).toMatchObject({ status: 'failed', error: { code: 'HUA_COMPOSE_INTERRUPTED', stage: 'transcode' } })
  run.mockClear()
  for (let i = 0; i < 2; i++) {
    const plugin = await ctx.plugin(Compose, {}).await()
    expect(await ctx.compose.create(projectId, edl, agent, key)).toMatchObject({ taskId, status: 'failed' })
    expect(tasks.get(projectId, taskId)).toEqual(result)
    expect(refs()).toEqual([])
    expect(receipts()).toEqual([{ task_id: taskId, state: 'pending' }])
    expect(settled).toEqual(['failed'])
    expect(imports).toEqual([])
    expect(run).not.toHaveBeenCalled()
    await plugin.dispose()
  }
})

it.skipIf(process.platform === 'win32')('恢复时终止本代次的常驻命令，确认退出后清理并只结算一次', async () => {
  const { tasks, submit, projectId, refs, receipts, boot, settled, root } = await setup()
  const { taskId } = await submit()
  tasks.claim(projectId, taskId)
  const directory = await createWorkspace(root, { taskId, generation: 1 })
  const part = join(directory, 'part.mp4')
  const previous = new Context()
  onTestFinished(() => previous.fiber.dispose())
  await previous.plugin(LocalSubprocessRuntime).await()
  const stop = new AbortController()
  const spawn = vi.spyOn(previous.subprocess, 'spawn')
  const command = runInWorkspace(directory, () => execute(previous.subprocess,
    Config({ resourceRoot: directory }), stop.signal, process.execPath, ['-e', resident, part], {}))
    .catch((error: unknown) => error)
  try {
    await vi.waitFor(() => { expect(existsSync(part)).toBe(true) }, { timeout: 5000 })
    const child = spawn.mock.results[0]
    if (child?.type !== 'return') throw new Error('Expected a managed child process')
    expect(await child.value.waitForExit(AbortSignal.timeout(50))).toBe(false)
    for (let i = 0; i < 2; i++) {
      const restored = await boot()
      expect(await child.value.waitForExit(AbortSignal.timeout(1000))).toBe(true)
      expect(await command).toMatchObject({ code: 'HUA_FFMPEG_FAILED' })
      expect(await readdir(root)).toEqual([])
      expect(restored.tasks.get(projectId, taskId)).toMatchObject({
        status: 'failed', error: { code: 'HUA_COMPOSE_INTERRUPTED' },
      })
      expect(settled).toEqual(['failed'])
      expect(receipts()).toEqual([{ task_id: taskId, state: 'pending' }])
      expect(refs()).toEqual([])
    }
  } finally {
    stop.abort()
    await command
  }
})

it.skipIf(process.platform === 'win32')('仅命令行匹配时不杀进程，不清理或结算未确认退出的任务', async () => {
  const { ctx, tasks, composePlugin, submit, projectId, refs, receipts, settled, root, video } = await setup()
  const { taskId } = await submit()
  tasks.claim(projectId, taskId)
  const directory = await createWorkspace(root, { taskId, generation: 1 })
  const part = join(directory, 'part.mp4')
  const child = ctx.subprocess.spawn({
    argv: [process.execPath, '-e', resident, part], cwd: root, graceMs: 1000,
    stdio: { stdin: 'ignore', stdout: { maxBytes: 1024 }, stderr: { maxBytes: 1024 } },
  })
  try {
    await vi.waitFor(() => { expect(existsSync(part)).toBe(true) }, { timeout: 5000 })
    await composePlugin.dispose()
    await expect(Compose.apply(ctx, { recoveryProbeTimeoutMs: 1000 })).rejects.toMatchObject({
      code: 'HUA_COMPOSE_PERSISTENCE_FAILED',
    })
    expect(await child.waitForExit(AbortSignal.timeout(50))).toBe(false)
    expect(existsSync(part)).toBe(true)
    expect(tasks.get(projectId, taskId)?.status).toBe('running')
    expect(refs()).toEqual([{ media_id: video.id, role: 'input' }])
    expect(receipts()).toEqual([])
    expect(settled).toEqual([])
  } finally {
    child.terminate()
    await child.done
  }
})
