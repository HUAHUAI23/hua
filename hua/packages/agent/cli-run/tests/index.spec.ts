import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Context } from '@deepseek-ai/cordis'
import type { Agent } from '@deepseek-ai/dsh-agent'
import type { HeadlessReport } from '@deepseek-ai/dsh-headless'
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
  shown = ''
  internals.interactive = () => false
  internals.stderr = { write: text => { shown += text } }
})
afterEach(() => {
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
  const jobs: { kind: string; status: string }[] = []
  const undelivered = vi.fn(() => false)
  let publishJob: (event: { type: string }) => void = () => {}
  const services = {
    huaRun: { allowSpend: options.allowSpend ?? false, json: options.json ?? false },
    agentDefaultModel: { currentSelection: () => ({ provider: options.provider ?? 'demo', model: 'demo' }) },
    llm: { listProviders: () => [{ id: 'demo', name: 'Demo' }] },
    agents: { get: (id: string) => id === session.id ? agent : undefined, list: () => [agent] },
    approval: {},
    canvas: { list: () => canvases, canvasesChangedBy: () => [canvas.id] },
    genTasks: { deliveryReceipts: () => ({ undelivered }) },
    huaTools: { get: (name: string) => ({ sideEffect: name === 'generate_image' ? 'spend' : 'read' }) },
    jobs: { events: { subscribe: (_: unknown, listen: typeof publishJob) => { publishJob = listen } }, list: () => jobs },
    mediaStore: { pathFor: (id: string) => join(directory, id) },
    workspaceRegistry: { create },
  }
  for (const [name, value] of Object.entries(services)) ctx.provide(name as 'approval', value as never)
  await ctx.plugin(plugin, plugin.Config({ noticePollMs: 1, noticeTimeoutMs: options.noticeTimeoutMs ?? 30_000 }))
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
  function approve(toolName: string, budgetDecision?: 'deny_budget') {
    ctx.emit('session/event', session as never, { type: 'hua/approval', data: {
      callId: 'call', stage: 'request', action: toolName, target: nodeId, model: 'GPT image 1', spec: { quality: 'medium' },
      estimate: { amount: 0.042, currency: 'USD', metrics: { images: 2 } }, quotaSource: 'byok', sessionSpent: { amount: 1, currency: 'USD' },
      ...budgetDecision === undefined ? {} : { budgetDecision },
    } } as never)
    return ctx.waterfall(scopeTarget(agent, agent), 'approval/request',
      { agent, toolName, callId: 'call' as never, reason: '说明' }, () => Promise.resolve('unavailable' as const))
  }
  return {
    ctx, agent, cancel, create, attachSession, canvases, jobs, undelivered, settle, report, approve,
    finishJob: () => { publishJob({ type: 'settled' }) },
  }
}

it('没有可用模型时不登记工作区，说明去哪里设置', async () => {
  const { ctx, agent, create } = await fixture({ provider: 'missing' })
  await expect(ctx.serial('headless/prepare', agent)).rejects.toMatchObject({ code: 'HUA_RUN_NO_MODEL' })
  expect(create).not.toHaveBeenCalled()
})

it('会话归入工作区，结尾列出新建和改动的画布、文件与会话', async () => {
  const { ctx, agent, create, attachSession, canvases, settle, report } = await fixture()
  await ctx.serial('headless/prepare', agent)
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
  await expect(approve('generate_image')).resolves.toBe('unavailable')
  await expect(approve('generate_image')).resolves.toBe('unavailable')
  expect(shown).toMatch(/模型：GPT image 1\n {2}数量：2\n {2}质量：medium\n {2}参考费用：0\.042 USD（自备密钥）\n {2}本会话已用：1 USD/u)
  expect(shown.split('--allow-spend')).toHaveLength(2)
  await expect(ctx.serial('headless/settle', agent)).resolves.toBeUndefined()
  expect(cancel).not.toHaveBeenCalled()
  await ctx.serial('headless/prepare', agent)
  await approve('generate_image')
  expect(cancel).toHaveBeenCalledWith({ kind: 'user' })
  expect(await report()).toMatchObject({ exitCode: plugin.EXIT_UNCONFIRMED, fields: { error: { code: 'HUA_RUN_UNCONFIRMED' } } })
})

it('--allow-spend 只放行生成，超出预算和其他权限不受影响', async () => {
  const { approve } = await fixture({ allowSpend: true })
  await expect(approve('generate_image')).resolves.toBe('allowed-once')
  await expect(approve('generate_image', 'deny_budget')).resolves.toBe('rejected')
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
  const { ctx, agent, jobs, settle, finishJob } = await fixture()
  const id = newGenTaskId()
  settle('running', undefined, undefined, id)
  const generation = ctx.serial('headless/settle', agent)
  settle('succeeded', undefined, undefined, id)
  await expect(generation).resolves.toBe(true)

  jobs.push({ kind: 'hua-flow', status: 'running' })
  const flow = ctx.serial('headless/settle', agent)
  jobs[0]!.status = 'completed'
  finishJob()
  await expect(flow).resolves.toBe(true)

  jobs.push({ kind: 'shell', status: 'running' })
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
