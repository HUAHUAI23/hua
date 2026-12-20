/** 验证执行器复查、逐段进度、故障定位和临时文件生命周期。 */
import { mkdir, readdir, writeFile } from 'node:fs/promises'
import { join } from 'node:path'
import { createComposeExecutor, createPersistentComposeExecutor, preflightCompose } from '@hua/compose'
import type { Ffmpeg } from '@hua/ffmpeg'
import { LocalTaskError } from '@hua/gen-tasks'
import { newMediaObjectId } from '@hua/ids'
import { expect, it, vi } from 'vitest'
import { sample, sandbox } from './render-fixture.ts'

async function setup() {
  const home = await sandbox()
  const run = vi.fn<Ffmpeg['run']>(async args => {
    await writeFile(args.at(-1)!, 'rendered')
    return ''
  })
  const probe = vi.fn<Ffmpeg['probe']>(async path => ({
    format: { duration: path.endsWith('/output.mp4') ? '8.000000' : '4.000000', format_name: 'mov,mp4,m4a,3gp,3g2,mj2' },
    streams: [
      { codec_name: 'h264', codec_type: 'video', width: 1920, height: 1080, avg_frame_rate: '30/1', pix_fmt: 'yuv420p' },
      { codec_name: 'aac', codec_type: 'audio', sample_rate: 48000, channels: 2 },
    ],
  }))
  const fixture = sample(home, { run, probe, resolve: () => ({ ffmpeg: '', ffprobe: '', version: 'test' }) })
  const clip = fixture.edl.clips[1]!
  const edl = { ...fixture.edl, clips: [clip, clip] }
  const finish = vi.fn<Parameters<typeof createComposeExecutor>[1]>().mockResolvedValue({ status: 'succeeded', outputMediaId: newMediaObjectId() })
  return { ...fixture, edl, home, run, probe, finish }
}

it('入队后空间不足时复查失败，不再启动任何进程', async () => {
  const { options, execution, edl, finish, run } = await setup()
  const availableBytes = vi.fn(options.availableBytes)
  const input = { ...options, availableBytes }
  await preflightCompose(input, execution.projectId, edl)
  run.mockClear()
  availableBytes.mockReturnValue(0)
  expect(await createComposeExecutor(input, finish).run(execution, edl)).toEqual({
    status: 'failed', error: { code: 'HUA_COMPOSE_NO_SPACE', stage: 'check' },
  })
  expect(availableBytes).toHaveBeenCalledTimes(2)
  expect(run).not.toHaveBeenCalled()
  expect(finish).not.toHaveBeenCalled()
})

it('同一配方只生成一次，重复片段仍逐段报告，空字幕跳过烧录，后续阶段结束时清理文件', async () => {
  const { options, execution, edl, finish, run, home } = await setup()
  const result = await createComposeExecutor(options, finish).run(execution, edl)
  expect(result.status).toBe('succeeded')
  expect(run).toHaveBeenCalledTimes(5)
  const pictures = finish.mock.calls[0]![2]
  expect(pictures.normalized).toEqual([pictures.normalized[0], pictures.normalized[0]])
  expect(pictures.audio).toContain('/audio.m4a')
  expect(pictures.output).toContain('/output.mp4')
  expect(pictures.probe).toMatchObject({ width: 1920, height: 1080, durationMs: 8000, videoCodec: 'h264', audioCodec: 'aac' })
  expect(execution.reportProgress.mock.calls.map(([p]) => p)).toEqual([
    { stage: 'check', completed: 1, total: 1 },
    { stage: 'transcode', completed: 0, total: 2 }, { stage: 'transcode', completed: 1, total: 2 },
    { stage: 'transcode', completed: 2, total: 2 },
    { stage: 'join', completed: 0, total: 1 }, { stage: 'join', completed: 1, total: 1 },
    { stage: 'mix', completed: 0, total: 1 }, { stage: 'mix', completed: 1, total: 1 },
    { stage: 'mux', completed: 0, total: 1 }, { stage: 'mux', completed: 1, total: 1 },
    { stage: 'import', completed: 0, total: 1 }, { stage: 'import', completed: 1, total: 1 },
  ])
  expect(await readdir(home)).toEqual([])
})

it('导入核验成片后才返回成功，并在导入失败时返回稳定错误并清理临时目录', async () => {
  const { options, execution, edl, home, first } = await setup()
  const outputMediaId = newMediaObjectId()
  const importFile = vi.fn(async () => ({ ...first, id: outputMediaId }))
  const ref = vi.fn()
  const executor = createPersistentComposeExecutor(options, { importFile, ref })
  expect(await executor.run(execution, edl)).toEqual({ status: 'succeeded', outputMediaId })
  expect(importFile).toHaveBeenCalledWith(expect.stringMatching(/\/output\.mp4$/), {
    purpose: 'compose_output', signal: execution.signal,
  })
  expect(execution.reportProgress.mock.calls.map(([progress]) => progress.stage)).toContain('import')
  expect(await readdir(home)).toEqual([])

  const failing = await setup()
  const failed = createPersistentComposeExecutor(failing.options, {
    importFile: vi.fn(async () => { throw new Error('private import detail') }),
    ref: vi.fn(),
  })
  expect(await failed.run(failing.execution, failing.edl)).toEqual({
    status: 'failed', error: { code: 'HUA_COMPOSE_IMPORT_FAILED', stage: 'import' },
  })
  expect(await readdir(failing.home)).toEqual([])
})

it('清理时保留同任务其他代次，拒绝复用已有工作目录', async () => {
  const { options, execution, edl, home, finish } = await setup()
  const parent = join(home, execution.taskId)
  await mkdir(join(parent, '2'), { recursive: true })
  const executor = createComposeExecutor(options, finish)
  expect(await executor.run(execution, edl)).toMatchObject({ status: 'succeeded' })
  expect(finish.mock.calls[0]![2].directory).toBe(join(parent, '1'))
  expect(await readdir(parent)).toEqual(['2'])
  expect(await executor.run({ ...execution, generation: 2 }, edl)).toMatchObject({ status: 'failed' })
  expect(await readdir(parent)).toEqual(['2'])
  expect(finish).toHaveBeenCalledTimes(1)
})

it('导入写满时停止发布并清理文件', async () => {
  const { options, execution, edl, home } = await setup()
  const executor = createPersistentComposeExecutor(options, {
    async importFile() { throw Object.assign(new Error('disk full'), { code: 'ENOSPC' }) },
    ref: vi.fn(),
  })
  expect(await executor.run(execution, edl)).toEqual({
    status: 'failed', error: { code: 'HUA_COMPOSE_NO_SPACE', stage: 'import' },
  })
  expect(await readdir(home)).toEqual([])
})

it('导入期间收到取消时不返回可发布的输出并等待临时目录清理', async () => {
  const { options, execution, edl, controller, home } = await setup()
  const executor = createPersistentComposeExecutor(options, {
    async importFile() {
      controller.abort()
      throw new DOMException('cancelled', 'AbortError')
    },
    ref: vi.fn(),
  })
  expect(await executor.run(execution, edl)).toEqual({ status: 'cancelled' })
  expect(await readdir(home)).toEqual([])
})

it.each([
  ['unavailable', 'HUA_COMPOSE_MEDIA_UNAVAILABLE'],
  ['timeout', 'HUA_COMPOSE_TIMEOUT'],
  ['full', 'HUA_COMPOSE_NO_SPACE'],
  ['failure', 'HUA_COMPOSE_RENDER_FAILED'],
])('规范化失败时保留错误码与片段序号并清理 %s', async (mode, code) => {
  const { options, execution, edl, finish, run, home } = await setup()
  if (mode === 'unavailable') vi.spyOn(options.mediaStore, 'get').mockReturnValue(undefined)
  const error = mode === 'timeout' ? new DOMException('deadline', 'TimeoutError')
    : Object.assign(new Error('private detail'), { code: mode === 'full' ? 'ENOSPC' : 'EIO' })
  run.mockResolvedValueOnce('').mockRejectedValueOnce(error)
  expect(await createComposeExecutor(options, finish).run(execution, edl)).toEqual({
    status: 'failed', error: { code, stage: 'transcode', itemIndex: 0 },
  })
  expect(finish).not.toHaveBeenCalled()
  expect(await readdir(home)).toEqual([])
})

it('过期代次上报冲突后停止，不执行拼接', async () => {
  const { options, execution, edl, finish, run, home } = await setup()
  const conflict = new LocalTaskError('HUA_TASK_STATE_CONFLICT')
  execution.reportProgress.mockImplementation(progress => {
    if (progress.stage === 'transcode' && progress.completed) throw conflict
  })
  await expect(createComposeExecutor(options, finish).run(execution, edl)).rejects.toBe(conflict)
  expect(run).toHaveBeenCalledTimes(2)
  expect(await readdir(home)).toEqual([])
})

it('拒绝零字节拼接结果', async () => {
  const { options, execution, edl, finish, run, home } = await setup()
  run.mockImplementation(async args => {
    await writeFile(args.at(-1)!, args.includes('-an') ? '' : 'clip')
    return ''
  })
  expect(await createComposeExecutor(options, finish).run(execution, edl)).toEqual({
    status: 'failed', error: { code: 'HUA_COMPOSE_INVALID_OUTPUT', stage: 'join' },
  })
  expect(finish).not.toHaveBeenCalled()
  expect(await readdir(home)).toEqual([])
})

it('字幕清单缺少随包字体时在开工预检失败并阻止后续渲染', async () => {
  const { options, execution, edl, finish, run, home } = await setup()
  const captioned = { ...edl, captions: [{ startMs: 0, endMs: 2000, text: '中文字幕' }] }
  expect(await createComposeExecutor(options, finish).run(execution, captioned)).toEqual({
    status: 'failed', error: { code: 'HUA_COMPOSE_UNSUPPORTED', stage: 'check' },
  })
  expect(run).not.toHaveBeenCalled()
  expect(finish).not.toHaveBeenCalled()
  expect(await readdir(home)).toEqual([])
})

it('封装产出零字节或探测偏差超过一帧时拒绝导入并清理临时目录', async () => {
  const emptySetup = await setup()
  emptySetup.run.mockImplementation(async args => {
    const target = args.at(-1)!
    await writeFile(target, target.endsWith('/output.mp4') ? '' : 'ok')
    return ''
  })
  expect(await createComposeExecutor(emptySetup.options, emptySetup.finish).run(emptySetup.execution, emptySetup.edl)).toEqual({
    status: 'failed', error: { code: 'HUA_COMPOSE_INVALID_OUTPUT', stage: 'mux' },
  })
  expect(emptySetup.finish).not.toHaveBeenCalled()
  expect(await readdir(emptySetup.home)).toEqual([])

  const driftSetup = await setup()
  driftSetup.probe.mockImplementation(async path => ({
    format: { duration: path.endsWith('/output.mp4') ? '8.200000' : '4.000000', format_name: 'mov,mp4,m4a,3gp,3g2,mj2' },
    streams: [
      { codec_name: 'h264', codec_type: 'video', width: 1920, height: 1080, avg_frame_rate: '30/1', pix_fmt: 'yuv420p' },
      { codec_name: 'aac', codec_type: 'audio', sample_rate: 48000, channels: 2 },
    ],
  }))
  expect(await createComposeExecutor(driftSetup.options, driftSetup.finish).run(driftSetup.execution, driftSetup.edl)).toEqual({
    status: 'failed', error: { code: 'HUA_COMPOSE_INVALID_OUTPUT', stage: 'mux' },
  })
  expect(driftSetup.finish).not.toHaveBeenCalled()
  expect(await readdir(driftSetup.home)).toEqual([])
})
