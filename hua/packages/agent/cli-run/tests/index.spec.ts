import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { HeadlessReport } from '@deepseek-ai/dsh-headless'
import { JobId, type JobEvent, type JobView } from '@deepseek-ai/dsh-jobs'
import { scopeTarget } from '@deepseek-ai/dsh-scope'
import { SessionId } from '@deepseek-ai/dsh-session'
import { newCanvasId, newGenTaskId, newMediaObjectId, newNodeId } from '@hua/ids'
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from 'vitest'
import { internals } from '../src/confirm.ts'
import * as plugin from '../src/index.ts'

const original = { ...internals }
const canvas = { id: newCanvasId(), title: '第 1 集', createdAt: 2 }
const older = { id: newCanvasId(), title: '旧画布', createdAt: 1 }
const nodeId = newNodeId()

let directory: string
let shown: string
beforeEach(() => {
  directory = mkdtempSync(join(tmpdir(), 'hua-run-index-'))
  vi.stubEnv('HUA_HOME', directory)
  shown = ''
  internals.interactive = () => false
  internals.stderr = { write: text => { shown += text } }
})
afterEach(() => {
  vi.unstubAllEnvs()
  Object.assign(internals, original)
  rmSync(directory, { recursive: true, force: true })
})

async function fixture(options: { allowSpend?: boolean; json?: boolean; provider?: string; noticeTimeoutMs?: number } = {}) {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const session = { id: SessionId('session-run'), seq: 0, header: { cwd: directory } }
  const cancel = vi.fn()
  const agent = { id: session.id, session, cancel } as unknown as Agent
  const attachSession = vi.fn(() => Promise.resolve())
  const create = vi.fn(() => Promise.resolve({ attachSession }))
  const canvases = [older]
  const jobs: JobView[] = []
  const undelivered = vi.fn(() => false)
  const getTask = vi.fn()
  const summary = vi.fn()
  let publishJob: (event: JobEvent) => void = () => {}
  const services = {
    huaRun: { allowSpend: options.allowSpend ?? false, json: options.json ?? false },
    agentDefaultModel: { currentSelection: () => ({ provider: options.provider ?? 'demo', model: 'demo' }) },
    llm: { listProviders: () => [{ id: 'demo', name: 'Demo' }] },
    agents: { get: (id: string) => id === session.id ? agent : undefined, list: () => [agent] },
    approval: {},
    canvas: { list: () => canvases, canvasesChangedBy: () => [canvas.id] },
    genTasks: { deliveryReceipts: () => ({ undelivered }), get: getTask },
    workspaceChanges: { summary },
    huaTools: { get: (name: string) => ({ sideEffect: name === 'generate_image' ? 'spend' : 'read' }) },
    jobs: { events: { subscribe: (_: unknown, listen: typeof publishJob) => { publishJob = listen } }, list: () => jobs },
    mediaStore: { pathFor: (id: string) => join(directory, id) },
    workspaceRegistry: { create },
  }
  for (const [name, value] of Object.entries(services)) ctx.provide(name as 'approval', value as never)
  await ctx.plugin(plugin, plugin.Config({ noticePollMs: 1, noticeTimeoutMs: options.noticeTimeoutMs ?? 30_000 }))
  if (options.provider === undefined) await ctx.serial('headless/prepare', agent)
  function job(kind: string, status: JobView['status'], owner = session.id): JobView {
    return {
      id: JobId(`${kind}-1`), kind, status, owner, label: '后台任务', startedAt: 1,
      output: { total: 0, earliest: 0, spillPaths: [] },
    }
  }
  function result(name: string, value: object, args: object = {}) {
    ctx.emit('tools/result', { name, agent, arguments: args } as never, { isError: false, value, content: [] } as never)
  }
  function settle(status: 'succeeded' | 'failed' | 'unknown' | 'running', owner = session.id, node = nodeId, id = newGenTaskId()) {
    const mediaId = newMediaObjectId()
    writeFileSync(join(directory, mediaId), '')
    ctx.emit(status === 'running' ? 'hua/task/updated' : 'hua/task/settled', {
      id, status, model: 'image/demo', ...status === 'failed' ? { errorCode: 'PROVIDER_REJECTED' } : {},
      origin: { canvasId: canvas.id, nodeId: node, initiator: { author: 'agent', sessionId: owner, callId: 'call' } },
      resources: status === 'succeeded' ? [{ role: 'output', mediaId, slot: 'default', ordinal: 0 }] : [],
    } as never)
    return join(directory, mediaId)
  }
  async function report(): Promise<HeadlessReport> {
    const result: HeadlessReport = { lines: [], fields: {}, exitCode: 0 }
    await ctx.serial('headless/report', agent, result)
    return result
  }
  function approve(toolName: string, budgetDecision?: 'deny_budget', signal?: AbortSignal) {
    ctx.emit('session/event', session as never, { type: 'hua/approval', data: {
      callId: 'call', stage: 'request', action: toolName, target: nodeId, model: 'GPT image 1', spec: { quality: 'medium' },
      estimate: { amount: 0.042, currency: 'USD', metrics: { images: 2 } }, quotaSource: 'byok', sessionSpent: { amount: 1, currency: 'USD' },
      ...budgetDecision === undefined ? {} : { budgetDecision },
    } } as never)
    return ctx.waterfall(scopeTarget(agent, agent), 'approval/request',
      { agent, toolName, callId: 'call' as never, reason: '说明', ...signal && { signal } }, () => Promise.resolve('unavailable' as const))
  }
  return {
    ctx, agent, cancel, create, attachSession, canvases, jobs, undelivered, settle, report, approve,
    job, result, getTask, summary,
    finishJob: (view: JobView) => { publishJob({ type: 'settled', job: view, cause: 'producer', awaited: false }) },
  }
}

it('没有可用模型时不登记工作区，说明去哪里设置', async () => {
  const { ctx, agent, create } = await fixture({ provider: 'missing' })
  await expect(ctx.serial('headless/prepare', agent)).rejects.toMatchObject({ code: 'HUA_RUN_NO_MODEL' })
  expect(create).not.toHaveBeenCalled()
})

it('会话归入工作区，结尾列出新建和改动的画布、文件与会话', async () => {
  const { agent, create, attachSession, canvases, settle, report } = await fixture()
  expect(create).toHaveBeenCalledExactlyOnceWith(directory)
  expect(attachSession).toHaveBeenCalledExactlyOnceWith(agent.id)
  canvases.push(canvas)
  settle('failed')
  const file = settle('succeeded')
  settle('failed', SessionId('session-recovered'))
  expect(await report()).toEqual({
    lines: [`画布：第 1 集（${canvas.id}）`, `文件：${file}`, '会话：session-run'], fields: {}, exitCode: 0,
  })
})

it.each([['failed', 'PROVIDER_REJECTED'], ['unknown', '结果未知，请在桌面版核对']] as const)('生成 %s 时退出码非零', async (status, reason) => {
  const { settle, report } = await fixture()
  settle('succeeded', undefined, newNodeId())
  settle(status)
  const { exitCode, lines } = await report()
  expect(exitCode).toBe(1)
  expect(lines).toContain(`生成失败：image/demo（${reason}）`)
})

it('JSON 结果含工作区、画布、文件和任务', async () => {
  const { settle, report } = await fixture({ json: true })
  const file = settle('succeeded')
  const { lines, fields } = await report()
  expect(lines).toEqual([])
  expect(fields).toMatchObject({ workspace: directory, files: [file], tasks: [{ kind: 'generation', status: 'succeeded', nodeId, files: [file] }] })
  expect(fields).not.toHaveProperty('error')
})

it('不能确认时显示模型、数量和费用，取消任务并以 2 退出', async () => {
  const { cancel, approve, report, ctx, agent } = await fixture({ json: true })
  expect(cancel).not.toHaveBeenCalled()
  await expect(approve('generate_image')).resolves.toBe('unavailable')
  await expect(approve('generate_image')).resolves.toBe('unavailable')
  expect(shown).toMatch(/模型：GPT image 1\n {2}数量：2\n {2}质量：medium\n {2}参考费用：0\.042 USD（自备密钥）\n {2}本会话已用：1 USD/u)
  expect(shown.split('--allow-spend')).toHaveLength(2)
  await expect(ctx.serial('headless/settle', agent)).resolves.toBeUndefined()
  expect(cancel).toHaveBeenCalledWith({ kind: 'user' })
  expect(await report()).toMatchObject({ exitCode: plugin.EXIT_UNCONFIRMED, fields: { error: { code: 'HUA_RUN_UNCONFIRMED' } } })
})

it('--allow-spend 只放行生成，超出预算和其他权限不受影响', async () => {
  const { approve } = await fixture({ allowSpend: true })
  await expect(approve('generate_image')).resolves.toBe('allowed-once')
  await expect(approve('generate_image', 'deny_budget')).resolves.toBe('rejected')
  await expect(approve('generate_image', undefined, AbortSignal.abort())).resolves.toBe('cancelled')
  await expect(approve('shell')).resolves.toBe('unavailable')
})

it('在终端逐项确认生成和其他权限', async () => {
  internals.interactive = () => true
  internals.ask = vi.fn().mockResolvedValueOnce('y').mockResolvedValueOnce('n').mockResolvedValueOnce('yes')
  const { approve } = await fixture()
  await expect(approve('generate_image')).resolves.toBe('allowed-once')
  await expect(approve('generate_image')).resolves.toBe('rejected')
  await expect(approve('shell')).resolves.toBe('allowed-once')
  expect(shown).toContain('助手请求权限\n  操作：shell\n  原因：说明')
})

it('等生成和后台任务结束后重新检查', async () => {
  const { ctx, agent, jobs, job, settle, finishJob } = await fixture()
  const id = newGenTaskId()
  settle('running', undefined, undefined, id)
  const generation = ctx.serial('headless/settle', agent)
  settle('succeeded', undefined, undefined, id)
  await expect(generation).resolves.toBe(true)

  jobs.push(job('hua-flow', 'running'))
  const flow = ctx.serial('headless/settle', agent)
  jobs[0] = job('hua-flow', 'completed')
  finishJob(jobs[0])
  await expect(flow).resolves.toBe(true)

  jobs.push(job('shell', 'running'))
  await expect(ctx.serial('headless/settle', agent)).resolves.toBeUndefined()
})

it('结果没有按时送达时提示并结束', async () => {
  const { ctx, agent, undelivered } = await fixture({ noticeTimeoutMs: 20 })
  undelivered.mockReturnValueOnce(true)
  await expect(ctx.serial('headless/settle', agent)).resolves.toBe(true)
  await expect(ctx.serial('headless/settle', agent)).resolves.toBeUndefined()
  undelivered.mockReturnValue(true)
  await expect(ctx.serial('headless/settle', agent)).resolves.toBeUndefined()
  expect(shown).toContain('会在下次打开这个会话时补送')
})

it.each([false, true])('手动生成由本会话重试时等待入队后的结果，提示桌面密钥不可用，JSON=%s', async json => {
  const { ctx, agent, report } = await fixture({ json })
  const task = {
    id: newGenTaskId(), model: 'image/demo', source: 'byok', resources: [],
    origin: { canvasId: canvas.id, nodeId, initiator: { author: 'person' } },
    retryInitiator: { author: 'agent', sessionId: agent.id, callId: 'retry' },
  }
  ctx.emit('hua/task/updated', { ...task, status: 'queued' } as never)
  const pending = ctx.serial('headless/settle', agent)
  ctx.emit('hua/task/settled', { ...task, status: 'failed', errorCode: 'HUA_GEN_CONNECTION_MISSING' } as never)
  await expect(pending).resolves.toBe(true)
  const result = await report()
  expect(result.exitCode).toBe(1)
  expect(JSON.stringify(json ? result.fields : result.lines)).toContain('允许命令行使用已保存的密钥')
  if (json) expect(result.fields.tasks).toMatchObject([{ id: task.id, status: 'failed', errorCode: 'HUA_GEN_CONNECTION_MISSING' }])
})

it.each(['succeeded', 'failed'] as const)('只跟踪本次恢复的下载，覆盖先于工具返回结束的下载：%s', async status => {
  const { ctx, agent, report, getTask, result } = await fixture({ json: true })
  const task = {
    id: newGenTaskId(), model: 'video/demo', status: 'downloading', resources: [],
    origin: { canvasId: canvas.id, nodeId, initiator: { author: 'person' } },
    retryInitiator: { author: 'agent', sessionId: SessionId('elsewhere'), callId: 'previous' },
  }
  ctx.emit('hua/task/updated', { ...task, id: newGenTaskId() } as never)
  ctx.emit('hua/task/updated', task as never)
  const mediaId = newMediaObjectId()
  const file = join(directory, mediaId)
  writeFileSync(file, '')
  const done = { ...task, status, resources: [{ role: 'output', mediaId }] }
  getTask.mockReturnValue(status === 'failed' ? { ...task, status, errorCode: 'HUA_TASK_DOWNLOAD_FAILED' } : task)
  result('retry_download', { taskId: task.id, status: 'downloading' })
  expect(getTask).toHaveBeenCalledWith(task.id)
  if (status === 'succeeded') {
    const pending = ctx.serial('headless/settle', agent)
    ctx.emit('hua/task/settled', done as never)
    await expect(pending).resolves.toBe(true)
  }
  await expect(ctx.serial('headless/settle', agent)).resolves.toBeUndefined()
  expect(await report()).toMatchObject({
    exitCode: status === 'failed' ? 1 : 0,
    fields: { tasks: [{ id: task.id, status }], files: status === 'failed' ? [] : [file] },
  })
})

it('下载已受理但任务无法读回时不报告成功', async () => {
  const { result, report } = await fixture({ json: true })
  const taskId = newGenTaskId()
  result('retry_download', { taskId, status: 'downloading' })
  expect(await report()).toMatchObject({
    exitCode: 1, fields: { tasks: [{ id: taskId, status: 'unknown', errorCode: 'HUA_TASK_NOT_FOUND' }] },
  })
})

it.each([false, true])('等工作区摘要发布，合并导出原路径与清单，过滤同名文件、目录和删除项，JSON=%s', async json => {
  const { ctx, agent, summary, result, report } = await fixture({ json })
  const root = join(directory, '外部', '导出')
  const cwd = join(directory, '项目')
  mkdirSync(root, { recursive: true })
  mkdirSync(cwd)
  mkdirSync(join(directory, '导出'))
  const names = ['画面.png', 'manifest.json', 'subtitles.srt', '成片.mp4', '01-镜头.mp4', '02-配乐.wav']
  for (const name of names) {
    writeFileSync(join(root, name), '')
    writeFileSync(join(directory, '导出', name), '')
  }
  writeFileSync(join(cwd, '剧本.md'), '')
  writeFileSync(join(directory, '正文.txt'), '')
  ctx.emit('session/event', agent.session, { type: 'workspace/changes', seq: 10 } as never)
  expect(summary).not.toHaveBeenCalled()
  summary.mockReturnValue({ cwd, files: [{ path: '剧本.md' }, { path: '已删除' }, { path: '.' }, { path: join(cwd, '剧本.md') }] })
  ctx.emit('session/event', agent.session, { type: 'turn/end' } as never)
  expect(summary).toHaveBeenCalledWith(agent.session.id, 10)
  summary.mockReset()
  result('playbook_export_work', { status: 'exported', path: '正文.txt' })
  result('canvas_export_media', {
    directory: '导出', items: [{ fileName: '画面.png' }], manifestFile: 'manifest.json', subtitleFile: 'subtitles.srt',
  }, { directory: root })
  result('export_movie', { path: '导出/成片.mp4' }, { directory: '外部/导出' })
  result('export_cut_materials', {
    items: [{ fileName: '01-镜头.mp4' }, { fileName: '02-配乐.wav' }], manifestFile: 'manifest.json', subtitleFile: 'subtitles.srt',
  }, { directory: root })
  const expected = [join(cwd, '剧本.md'), join(directory, '正文.txt'), ...names.map(name => join(root, name))]
  const { fields, lines } = await report()
  if (json) expect(fields.files).toEqual(expected)
  else expect(lines.filter(line => line.startsWith('文件：'))).toEqual(expected.map(file => `文件：${file}`))
})

it.each(['hua-flow', 'hua-chain', 'hua-reference', 'hua-media-export'])('会话的 %s 失败后即使 Job 已释放也以非零退出', async kind => {
  const { ctx, agent, job, jobs, finishJob, report } = await fixture({ json: true })
  const failed = job(kind, 'failed')
  jobs.push(failed)
  await expect(ctx.serial('headless/settle', agent)).resolves.toBeUndefined()
  jobs.length = 0
  finishJob(failed)
  expect(await report()).toMatchObject({ exitCode: 1, fields: { tasks: [{ kind, status: 'failed', id: failed.id }] } })
})

it('生成重试成功时忽略旧监视 Job 和其他会话的失败，仍报告本次独立失败', async () => {
  const { job, settle, finishJob, report } = await fixture()
  settle('failed')
  finishJob(job('hua-generation', 'failed'))
  finishJob(job('hua-reference', 'failed', SessionId('another')))
  finishJob(job('shell', 'failed'))
  settle('succeeded')
  expect((await report()).exitCode).toBe(0)
  finishJob(job('hua-chain', 'failed'))
  const { exitCode, lines } = await report()
  expect(exitCode).toBe(1)
  expect(lines.join('\n')).toContain('后台任务失败：hua-chain（hua-chain-1）')
})
