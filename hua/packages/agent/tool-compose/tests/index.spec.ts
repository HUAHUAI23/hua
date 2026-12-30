import { mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { JobId } from '@deepseek-ai/dsh-jobs'
import { ToolCallId } from '@deepseek-ai/dsh-llm'
import { SessionId } from '@deepseek-ai/dsh-session'
import { executeModelToolFixture } from '@deepseek-ai/dsh-tool-testkit'
import * as agentKit from '@hua/agent-kit'
import type { CanvasService } from '@hua/canvas'
import { ComposeError, createFakeCompose, exportComposeMaterials, type EditList } from '@hua/compose'
import { ComposePlannerError, type ComposePlanner } from '@hua/compose-planner'
import { LocalTaskError, type LocalTask, type LocalTasks } from '@hua/gen-tasks'
import { ProjectIdSchema, ShotIdSchema } from '@hua/contracts'
import { newDocumentId } from '@hua/documents'
import { newCanvasId, newMediaObjectId, newNodeId, uuidv7 } from '@hua/ids'
import { describe, expect, it, onTestFinished, vi } from 'vitest'
import * as plugin from '../src/index.ts'

const sessionId = SessionId('compose-session')
const callId = ToolCallId('compose-call')
const canvasId = newCanvasId()
const projectId = ProjectIdSchema.parse('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b101')
const jobId = JobId('hua-compose-job')
const shotId = ShotIdSchema.parse('A1')
const shotNode = newNodeId()
const clip = { mediaId: newMediaObjectId(), inMs: 0, outMs: 8_000, audio: 'keep', dissolveMs: 0 } as const
const edl: EditList = {
  version: 1, output: { size: '1920x1080', fps: 30, format: 'mp4' }, clips: [clip], tracks: [], captions: [],
}

function localTask(taskId: LocalTask['taskId'], owner = sessionId): LocalTask {
  return {
    kind: 'compose', projectId, initiator: { author: 'agent', sessionId: owner, callId },
    idempotencyKey: `${owner}:${callId}`, inputDigest: 'digest', taskId,
    statusVersion: 1, generation: 1, cancelRequested: false,
    progress: { stage: 'check', completed: 0, total: 2 }, status: 'queued',
  }
}

async function setup(options: { attachFails?: boolean; cwd?: string } = {}) {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(agentKit)
  const canvas: CanvasService = {
    canvasForSession: vi.fn(() => canvasId),
    get: vi.fn<CanvasService['get']>(id => ({ id, title: 'Canvas', ...(id === canvasId && { projectId }), createdAt: 1, updatedAt: 1 })),
    read: vi.fn(), manage: vi.fn(), create: vi.fn(), list: vi.fn(), bindSession: vi.fn(), apply: vi.fn(),
    undo: vi.fn(), redo: vi.fn(), canUndoAgentCall: vi.fn(), undoAgentCall: vi.fn(), redoAgentCall: vi.fn(),
    fingerprint: vi.fn(), describeChanges: vi.fn(),
  }
  const plan = vi.fn<ComposePlanner['plan']>(() => ({
    documentId: newDocumentId(), documentVersion: 1, canvasId, canvasSeq: 3,
    edl, durationMs: 8_000, seams: [],
    shots: [{ itemIndex: 0, shotIndex: 1, shotId, nodeId: shotNode, mediaId: clip.mediaId,
      selected: true, sourceDurationMs: 8_000, sourceFps: 30, cut: clip }],
  }))
  const audioMediaId = newMediaObjectId()
  const compose = createFakeCompose({
    media: (_, id) => id === audioMediaId ? { kind: 'audio', durationMs: 8_000 } : { kind: 'video', durationMs: 8_000 },
  })
  const create = vi.spyOn(compose, 'create')
  const query = vi.spyOn(compose, 'get')
  const cancel = vi.spyOn(compose, 'cancel')
  const tasks = new Map<LocalTask['taskId'], LocalTask>()
  const attachJob = vi.fn<LocalTasks['attachJob']>((scope, id) => {
    tasks.set(id, { ...localTask(id), projectId: scope })
    if (options.attachFails) throw new LocalTaskError('HUA_TASK_OWNER_MISMATCH')
    return jobId
  })
  const get = vi.fn<LocalTasks['get']>((project, id) => {
    const task = tasks.get(id)
    if (task?.projectId !== project) throw new LocalTaskError('HUA_TASK_NOT_FOUND')
    return task
  })
  const projectForSession = vi.fn<LocalTasks['projectForSession']>((id, owner) => {
    const task = tasks.get(id)
    if (task?.initiator.author === 'agent' && task.initiator.sessionId === owner) return task.projectId
  })
  const pathFor = vi.fn<() => string>()
  ctx.provide('mediaStore', {
    get: (id: typeof audioMediaId) => ({
      id,
      bytes: 4,
      status: 'ready',
      mime: id === audioMediaId ? 'audio/wav' : 'video/mp4',
      durationMs: 8000,
    }),
    pathFor,
  })
  ctx.provide('canvas', canvas)
  ctx.provide('composePlanner', { plan })
  ctx.provide('compose', compose)
  ctx.provide('localTasks', {
    registerExecutor: vi.fn(), findByKey: vi.fn(), enqueue: vi.fn(), get, projectForSession, list: vi.fn(), cancel: vi.fn(), attachJob,
  })
  await ctx.plugin(plugin)
  const harness = await mountAgentLoopTestHarness(ctx)
  const agent = await harness.create(sessionId, {}, options.cwd ? { cwd: options.cwd } : {})
  const invoke = (name: string, args: unknown = {}) => executeModelToolFixture(ctx, {
    name, agent, callId, arguments: args, signal: new AbortController().signal,
  })
  function taskId() {
    const task = compose.list(projectId, 1)[0]
    if (!task) throw new Error('Expected a submitted composition')
    return task.taskId
  }
  return { ctx, agent, audioMediaId, plan, pathFor, compose, create, attachJob, tasks, projectForSession, query, cancel, invoke, taskId }
}

describe('compose tools', () => {
  it('submits a fixed planner snapshot for free and registers the returned task with a session job', async () => {
    const tools = await setup()
    const { ctx, agent, plan, create, attachJob, invoke } = tools
    expect(ctx.huaTools.get('compose_final_cut', agent)).toMatchObject({ sideEffect: 'draft', kind: 'job' })
    expect(ctx.huaTools.get('check_task', agent)).toMatchObject({ sideEffect: 'read', kind: 'instant' })
    expect(ctx.huaTools.get('cancel_task', agent)).toMatchObject({ sideEffect: 'draft', kind: 'instant' })
    const result = await invoke('compose_final_cut', { shotIds: [shotId], requireConfirmedSeams: true })
    const taskId = tools.taskId()
    expect(plan).toHaveBeenCalledWith({ scope: { kind: 'project', id: projectId }, canvasId, shotIds: [shotId], requireConfirmedSeams: true })
    expect(create).toHaveBeenCalledWith(projectId, { ...edl, canvasId, clips: [{ ...clip, nodeId: shotNode }] }, { author: 'agent', sessionId, callId }, `${sessionId}:${callId}`)
    expect(attachJob).toHaveBeenCalledExactlyOnceWith(projectId, taskId, sessionId)
    expect(result).toMatchObject({
      isError: false, concludesTurn: true, value: { taskId, jobId, status: 'queued' },
      meta: { schema: 'hua.compose.final-cut.v1', jobId, taskId, durationMs: 8000, shotCount: 1, outputSize: '1920x1080' },
    })
    expect(JSON.stringify(result)).not.toContain(clip.mediaId)
  })

  it('rejects export paths, stale media and unresolved planner selections before creating a task', async () => {
    const { plan, invoke, create } = await setup()
    for (const args of [
      { outputPath: '/tmp/final.mp4' },
      { edl: { ...edl, output: { ...edl.output, path: '/tmp/final.mp4' } } },
      { edl: { ...edl, clips: [{ ...clip, mediaId: newMediaObjectId() }] } },
    ]) expect(await invoke('compose_final_cut', args)).toMatchObject({ isError: true })
    plan.mockImplementationOnce(() => { throw new ComposePlannerError('HUA_COMPOSE_PLANNER_AMBIGUOUS', { itemIndex: 0 }) })
    const failed = await invoke('compose_final_cut')
    expect(failed.isError).toBe(true)
    expect(JSON.stringify(failed)).toContain('条目 0')
    expect(create).not.toHaveBeenCalled()
  })

  it('retains a queryable task ID when job binding fails', async () => {
    const tools = await setup({ attachFails: true })
    const result = await tools.invoke('compose_final_cut')
    const taskId = tools.taskId()
    expect(result.isError).toBe(true)
    expect(JSON.stringify(result)).toContain(taskId)
    expect(JSON.stringify(result)).toContain('切勿重新提交')
    expect(await tools.invoke('check_task', { taskId })).toMatchObject({
      isError: false, value: { taskId, status: 'queued', durationMs: 8000 }, meta: { schema: 'hua.task.v1' },
    })
    expect(tools.create).toHaveBeenCalledOnce()
  })

  it('queries and cancels a queued task in its original project after switching to a standalone canvas', async () => {
    const own = await setup()
    await own.invoke('compose_final_cut', { edl })
    const taskId = own.taskId()
    const standalone = newCanvasId()
    own.ctx.canvasSelection.select(own.ctx.canvas, own.agent.session, standalone, 'open')
    expect(await own.invoke('check_task', { taskId })).toMatchObject({ value: { status: 'queued' } })
    expect(own.query).toHaveBeenCalledExactlyOnceWith(projectId, taskId)
    expect(await own.invoke('cancel_task', { taskId })).toMatchObject({
      isError: false, value: { taskId, status: 'cancelled' }, meta: { schema: 'hua.task.v1' },
    })
    expect(own.cancel).toHaveBeenCalledExactlyOnceWith(projectId, taskId)
    expect(own.ctx.canvasSelection.current(own.ctx.canvas, own.agent.session)).toBe(standalone)
    expect(await own.invoke('check_task', { taskId })).toMatchObject({ value: { status: 'cancelled' } })
  })

  it('reads and cancels a manual composition in the bound project', async () => {
    const { compose, tasks, invoke, cancel } = await setup()
    const { taskId } = await compose.create(projectId, edl, { author: 'person' }, 'manual')
    tasks.set(taskId, { ...localTask(taskId), initiator: { author: 'person' } })
    expect(await invoke('check_task', { taskId })).toMatchObject({ value: { taskId, status: 'queued' } })
    expect(await invoke('cancel_task', { taskId })).toMatchObject({ value: { taskId, status: 'cancelled' } })
    expect(cancel).toHaveBeenCalledExactlyOnceWith(projectId, taskId)
  })

  it.each(['check_task', 'cancel_task'])('%s hides whether another session owns the task', async tool => {
    const { compose, tasks, invoke, query, cancel } = await setup()
    const owner = SessionId('other-session')
    const { taskId } = await compose.create(projectId, edl, { author: 'agent', sessionId: owner, callId }, `${owner}:${callId}`)
    tasks.set(taskId, localTask(taskId, owner))

    const missing = await invoke(tool, { taskId: uuidv7() })
    const foreign = await invoke(tool, { taskId })
    expect(missing).toMatchObject({
      isError: true,
      error: { info: { code: 'HUA_TASK_NOT_FOUND' } },
    })
    expect(foreign).toEqual(missing)
    expect(query).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
    expect(compose.list(projectId, 1)).toMatchObject([{ taskId, status: 'queued' }])
  })

  it.each(['check_task', 'cancel_task'])('%s preserves other local task errors', async tool => {
    const { projectForSession, invoke, query, cancel } = await setup()
    projectForSession.mockImplementationOnce(() => { throw new LocalTaskError('HUA_TASK_STATE_CONFLICT') })
    expect(await invoke(tool, { taskId: uuidv7() })).toMatchObject({
      isError: true,
      error: { message: 'HUA_TASK_STATE_CONFLICT', info: { name: 'LocalTaskError', code: 'HUA_TASK_STATE_CONFLICT' } },
    })
    expect(query).not.toHaveBeenCalled()
    expect(cancel).not.toHaveBeenCalled()
  })

  it.each(['succeeded', 'failed'] as const)('records the %s result without changing it on cancellation', async status => {
    const tools = await setup()
    await tools.invoke('compose_final_cut', { edl })
    const taskId = tools.taskId()
    await tools.compose.start(projectId, taskId)
    const outcome = status === 'succeeded' ? { status, outputMediaId: newMediaObjectId() }
      : { status, error: { code: 'HUA_COMPOSE_RENDER_FAILED', stage: 'transcode', itemIndex: 0 } } as const
    tools.compose.settle(projectId, taskId, outcome)
    for (const tool of ['check_task', 'cancel_task']) {
      const response = await tools.invoke(tool, { taskId })
      expect(response).toMatchObject({ isError: false, value: outcome, meta: outcome })
      expect(JSON.stringify(response.content)).toContain(outcome.status === 'succeeded' ? outcome.outputMediaId : '条目 0')
    }
  })
})

it('reads the selected shots and preflights a draft without submitting or attaching a job', async () => {
  const { invoke, plan, compose, create, attachJob } = await setup()
  expect(await invoke('read_cut')).toMatchObject({ value: {
    kind: 'planned', draft: edl, shots: [{ shotId, shotIndex: 1, mediaId: clip.mediaId, selected: true }],
  } })
  const estimate = await compose.validate(projectId, edl)
  expect(estimate.requiredBytes).toBeGreaterThan(0)
  expect(await invoke('check_cut', { edl })).toMatchObject({ value: { kind: 'validated', ...estimate } })
  expect(plan).toHaveBeenCalledOnce()
  expect(await invoke('check_cut')).toMatchObject({ value: { kind: 'validated', ...estimate } })
  plan.mockImplementationOnce(() => {
    throw new ComposePlannerError('HUA_COMPOSE_PLANNER_AMBIGUOUS', { issues: [
      { reason: 'multiple_nodes', itemIndex: 0, shotIndex: 3, shotId, message: '多个候选' },
      { reason: 'missing_output', itemIndex: 1, shotIndex: 5, message: '缺少选版' },
    ] })
  })
  expect(await invoke('read_cut')).toMatchObject({ value: { kind: 'invalid', issues: [
    { index: 0, shotIndex: 3, shotId, code: 'multiple_nodes' }, { index: 1, shotIndex: 5, code: 'missing_output' },
  ] } })
  const validate = vi.spyOn(compose, 'validate')
  validate.mockRejectedValueOnce(new ComposeError('HUA_COMPOSE_NO_SPACE'))
  expect(await invoke('check_cut')).toMatchObject({ value: { kind: 'invalid', issues: [{ section: 'general', code: 'HUA_COMPOSE_NO_SPACE' }] } })
  validate.mockRejectedValueOnce(new ComposeError('HUA_COMPOSE_MEDIA_UNAVAILABLE', { section: 'tracks', itemIndex: 2 }))
  expect(await invoke('check_cut')).toMatchObject({ value: { issues: [{ section: 'tracks', index: 2, code: 'HUA_COMPOSE_MEDIA_UNAVAILABLE' }] } })
  expect(await invoke('check_cut', { edl: { ...edl, clips: [{ ...clip, outMs: -1 }] } })).toMatchObject({
    value: { kind: 'invalid', issues: { 0: { section: 'clips', index: 0 } } },
  })
  expect(create).not.toHaveBeenCalled()
  expect(attachJob).not.toHaveBeenCalled()
})

it('独立画布可从上传视频选片、预检、提交与导出，拒绝画布外的视频', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'hua-canvas-cut-'))
  onTestFinished(() => rm(cwd, { recursive: true, force: true }))
  const { ctx, agent, invoke, compose, plan, pathFor } = await setup({ cwd })
  const id = newCanvasId()
  const scope = `canvas:${id}` as const
  ctx.canvasSelection.select(ctx.canvas, agent.session, id, 'open')
  const other = newMediaObjectId()
  vi.spyOn(ctx.canvas, 'read').mockReturnValue({
    id, seq: 1, edges: [],
    nodes: [clip.mediaId, other].map((mediaObjectId, x) => ({
      id: newNodeId(), createdBy: 'person', frame: { position: { x, y: 0 } },
      data: { nodeType: 'local_upload', title: '视频', media: { mediaObjectId, kind: 'video', mimeType: 'video/mp4' } },
    })),
  })
  const source = join(cwd, 'source.mp4')
  await writeFile(source, 'clip')
  pathFor.mockReturnValue(source)
  expect(await invoke('read_cut')).toMatchObject({ value: { kind: 'planned', draft: { clips: [clip, { mediaId: other }] } } })
  expect(await invoke('check_cut')).toMatchObject({ value: { kind: 'validated', durationMs: 16000 } })
  expect(await invoke('compose_final_cut', { edl: { ...edl, clips: [{ ...clip, mediaId: newMediaObjectId() }] } })).toMatchObject({ isError: true })
  expect(await invoke('compose_final_cut', { edl })).toMatchObject({ isError: false, value: { shotCount: 1 } })
  expect(plan).not.toHaveBeenCalled()
  const { taskId } = compose.list(scope, 1)[0]!
  await compose.start(scope, taskId)
  compose.settle(scope, taskId, { status: 'succeeded', outputMediaId: newMediaObjectId() })
  expect(await invoke('export_movie', { taskId, directory: 'exports' })).toMatchObject({ isError: false })
  expect(await readFile(join(cwd, 'exports', 'Canvas.mp4'), 'utf8')).toBe('clip')
})

it('exports only owned completed movies inside the workspace and keeps an existing file', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'hua-export-movie-'))
  onTestFinished(() => rm(cwd, { recursive: true, force: true }))
  const tools = await setup({ cwd })
  const { invoke, compose, tasks } = tools
  const source = join(cwd, 'source.mp4')
  await writeFile(source, 'clip')
  tools.pathFor.mockReturnValue(source)
  await invoke('compose_final_cut')
  const taskId = tools.taskId()
  const args = { taskId, directory: 'exports' }
  expect(await invoke('export_movie', args)).toMatchObject({ isError: true })
  await compose.start(projectId, taskId)
  compose.settle(projectId, taskId, { status: 'succeeded', outputMediaId: newMediaObjectId() })
  expect(await invoke('export_movie', { taskId, directory: '..' })).toMatchObject({ isError: true })
  const path = join('exports', 'Canvas.mp4')
  expect(await invoke('export_movie', args)).toMatchObject({ isError: false, value: { path, taskId } })
  expect(await readFile(join(cwd, path), 'utf8')).toBe('clip')
  await writeFile(join(cwd, path), 'keep')
  const copies = await Promise.all([invoke('export_movie', args), invoke('export_movie', args)])
  for (const copy of copies) expect(copy).toMatchObject({ isError: false })
  for (const name of ['Canvas (1).mp4', 'Canvas (2).mp4']) {
    expect(await readFile(join(cwd, 'exports', name), 'utf8')).toBe('clip')
  }
  expect(await readFile(join(cwd, path), 'utf8')).toBe('keep')
  tasks.set(taskId, localTask(taskId, SessionId('foreign')))
  expect(await invoke('export_movie', { taskId, directory: 'other' })).toMatchObject({ isError: true })
  expect((await readdir(cwd)).sort()).toEqual(['exports', 'source.mp4'])
})

it('助手 export_cut_materials 与手动成片导出服务产出一致的编号视频、配乐、字幕与清单，并附未接入剪映说明', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'hua-export-cut-materials-'))
  onTestFinished(() => rm(cwd, { recursive: true, force: true }))
  const tools = await setup({ cwd })
  const { ctx, invoke, audioMediaId } = tools
  const source = join(cwd, 'source.mp4')
  await writeFile(source, 'clip')
  tools.pathFor.mockReturnValue(source)
  const nodeA = shotNode
  const readCanvas = vi.spyOn(ctx.canvas, 'read').mockReturnValue({
    id: canvasId,
    seq: 1,
    edges: [],
    nodes: [{
      id: nodeA,
      createdBy: 'person',
      frame: { position: { x: 0, y: 0 } },
      data: {
        nodeType: 'local_upload',
        title: '雾港首镜',
        media: { mediaObjectId: clip.mediaId, kind: 'video', mimeType: 'video/mp4' },
      },
    }, {
      id: newNodeId(),
      createdBy: 'person',
      frame: { position: { x: 200, y: 0 } },
      data: {
        nodeType: 'local_upload',
        title: '海浪配乐',
        media: { mediaObjectId: audioMediaId, kind: 'audio', mimeType: 'audio/wav' },
      },
    }],
  })
  const fullEdl: EditList = {
    ...edl,
    tracks: [{ mediaId: audioMediaId, inMs: 0, outMs: 4000, atMs: 0, gain: 0.8 }],
    captions: [{ startMs: 0, endMs: 2000, text: '煤油灯下展开旧信' }],
  }
  await invoke('compose_final_cut', { edl: fullEdl })
  const taskId = tools.taskId()

  ctx.canvasSelection.select(ctx.canvas, tools.agent.session, newCanvasId(), 'open')
  const agentExport = await invoke('export_cut_materials', { taskId, directory: 'agent-bundle' })
  expect(agentExport).toMatchObject({ isError: false, value: { canvasId, taskId, jianyingExtensionConnected: false } })
  expect(readCanvas).toHaveBeenLastCalledWith(canvasId)
  expect(JSON.parse(await readFile(join(cwd, 'agent-bundle', 'manifest.json'), 'utf8'))).toMatchObject({
    canvasId, canvasTitle: 'Canvas', taskId, jianyingExtensionConnected: false,
  })
  expect(JSON.stringify(agentExport)).toContain('未接入剪映扩展')
  expect(JSON.stringify(agentExport)).toContain('插件与技能 → 技能与 MCP')

  const manualDir = join(cwd, 'manual-bundle')
  await exportComposeMaterials(ctx, {
    projectId,
    edl: ctx.compose.edl(projectId, taskId),
    targetDir: manualDir,
    signal: new AbortController().signal,
    taskId,
    canvasId,
    canvasTitle: 'Canvas',
    labels: new Map([
      [clip.mediaId, [{ title: '雾港首镜', nodeId: nodeA }]],
      [audioMediaId, [{ title: '海浪配乐', nodeId: newNodeId() }]],
    ]),
  })

  const agentDir = join(cwd, 'agent-bundle')
  expect((await readdir(agentDir)).sort()).toEqual(['01-雾港首镜.mp4', '02-海浪配乐.wav', 'manifest.json', 'subtitles.srt'])
  expect((await readdir(manualDir)).sort()).toEqual((await readdir(agentDir)).sort())
  for (const file of ['01-雾港首镜.mp4', '02-海浪配乐.wav', 'subtitles.srt']) {
    expect(await readFile(join(agentDir, file), 'utf8')).toBe(await readFile(join(manualDir, file), 'utf8'))
  }
  // 再次导出到同一非空目录时拒绝覆盖已有文件。
  expect(await invoke('export_cut_materials', { taskId, directory: 'agent-bundle' })).toMatchObject({
    isError: true,
    error: { info: { code: 'HUA_MEDIA_EXPORT_EXISTS' } },
  })
})

it('共享同一原件的两个节点按所选副本提交，导出时不按播放位置重编号', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'hua-duplicate-cut-'))
  onTestFinished(() => rm(cwd, { recursive: true, force: true }))
  const { ctx, invoke, pathFor, taskId } = await setup({ cwd })
  const nodes = [newNodeId(), newNodeId()]
  vi.spyOn(ctx.canvas, 'read').mockReturnValue({
    id: canvasId, seq: 1, edges: [],
    nodes: nodes.map((id, x) => ({
      id, createdBy: 'person', frame: { position: { x, y: 0 } },
      data: { nodeType: 'local_upload', title: '镜头', media: { mediaObjectId: clip.mediaId, kind: 'video', mimeType: 'video/mp4' } },
    })),
  })
  const source = join(cwd, 'source.mp4')
  await writeFile(source, 'clip')
  pathFor.mockReturnValue(source)
  const selected = { ...clip, nodeId: nodes[1], title: '镜头 2' }
  expect(await invoke('read_cut', { fromCanvas: true })).toMatchObject({
    value: { draft: { clips: [{ nodeId: nodes[0], title: '镜头 1' }, selected] } },
  })
  const submit = (nodeId: string) => invoke('compose_final_cut', { fromCanvas: true, edl: { ...edl, clips: [{ ...clip, nodeId }] } })
  expect(await submit(newNodeId())).toMatchObject({ isError: true })
  expect(await submit(nodes[1]!)).toMatchObject({ isError: false })
  expect(ctx.compose.edl(projectId, taskId())).toMatchObject({ canvasId, clips: [selected] })
  expect(await invoke('export_cut_materials', { taskId: taskId(), directory: 'copy' })).toMatchObject({
    isError: false, value: { items: [{ nodeId: nodes[1], title: '镜头 2', fileName: '01-镜头-2.mp4' }] },
  })
})

it('项目内未记录来源的手动任务不借用打开的画布，失联工具不隐藏手册指引', async () => {
  const cwd = await mkdtemp(join(tmpdir(), 'hua-unbound-cut-'))
  onTestFinished(() => rm(cwd, { recursive: true, force: true }))
  const { ctx, compose, tasks, invoke, pathFor } = await setup({ cwd })
  const source = join(cwd, 'source.mp4')
  await writeFile(source, 'clip')
  pathFor.mockReturnValue(source)
  const { taskId } = await compose.create(projectId, edl, { author: 'person' }, 'manual')
  tasks.set(taskId, { ...localTask(taskId), initiator: { author: 'person' } })
  const readCanvas = vi.spyOn(ctx.canvas, 'read')
  ;(ctx as { provide(name: string, value: object): void }).provide('mcpManager', {
    list: () => [{ name: 'jianying', status: { state: 'failed' } }, { name: 'other', status: { state: 'connected' } }],
  })
  const tools = ctx.tools.getAll()
  vi.spyOn(ctx.tools, 'getAll').mockReturnValue([...tools, { ...tools[0]!, name: 'mcp__jianying__create_draft' }])
  const reply = await invoke('export_cut_materials', { taskId, directory: 'bundle' })
  expect(reply).toMatchObject({ isError: false, value: { taskId, jianyingExtensionConnected: false } })
  expect(reply).not.toHaveProperty('value.canvasId')
  expect(JSON.stringify(reply.content)).toContain('使用手册')
  expect(readCanvas).not.toHaveBeenCalled()
  const manifest: unknown = JSON.parse(await readFile(join(cwd, 'bundle', 'manifest.json'), 'utf8'))
  expect(manifest).toMatchObject({ taskId, jianyingExtensionConnected: false })
  expect(manifest).not.toHaveProperty('canvasId')
  expect(manifest).not.toHaveProperty('canvasTitle')
})
