import { Context } from '@deepseek-ai/cordis'
import { mountAgentLoopTestDependencies, mountAgentLoopTestHarness } from '@deepseek-ai/dsh-agent-loop-testkit'
import { createUserMessage } from '@deepseek-ai/dsh-llm'
import type { PeerId, RemoteInvocation } from '@deepseek-ai/dsh-typert-protocol'
import * as kit from '@hua/agent-kit'
import { newCanvasId } from '@hua/ids'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { apply } from '@hua/canvas-yjs'
import { openTestDatabase } from '@hua/db'
import { expect, it, onTestFinished, vi } from 'vitest'
import { CanvasSessionRemoteController } from '../src/index.ts'

it('binds before creation, shares concurrent opens and recovers a failed creation with the same ID', async () => {
  const database = openTestDatabase()
  const context = Object.assign(new Context(), { huaDb: database.database })
  onTestFinished(async () => {
    await context.fiber.dispose()
    database.cleanup()
  })
  apply(context, { snapshotUpdateThreshold: 50, snapshotIdleMs: 30000, maxFrameBytes: 1_048_576, ackTimeoutMs: 30_000 })
  const canvas = context.canvas
  const attempts: SessionId[] = []
  let exists = false
  context.provide('sessionController', {
    resolveAgent: async () => exists ? { agent: {} } : { error: { code: 'session/not-found' } },
    create: async ({ sessionId }: { sessionId: SessionId }) => {
      expect(canvas.list()[0]?.sessionId).toBe(sessionId)
      attempts.push(sessionId)
      if (attempts.length === 1) throw new Error('Creation failed')
      exists = true
      return { sessionId }
    },
  })
  const remote = new CanvasSessionRemoteController(context)
  const { id } = canvas.create({ title: 'Session' })
  const open = () => remote.ensureMainSession({ canvasId: id }, new AbortController().signal)
  expect(canvas.list()[0]?.sessionId).toBeUndefined()
  await expect(open()).rejects.toThrow('Creation failed')
  const bound = canvas.list()[0]?.sessionId
  expect(bound).toBeDefined()
  expect(await Promise.all([open(), open()])).toEqual([{ sessionId: bound }, { sessionId: bound }])
  expect(await open()).toEqual({ sessionId: bound })
  expect(attempts).toEqual([bound, bound])
})

it('reuses an unbound composer until a user message or an explicit main-session request', async () => {
  const database = openTestDatabase()
  const context = Object.assign(new Context(), { huaDb: database.database })
  onTestFinished(async () => {
    await context.fiber.dispose()
    database.cleanup()
  })
  apply(context, { snapshotUpdateThreshold: 50, snapshotIdleMs: 30000, maxFrameBytes: 1_048_576, ackTimeoutMs: 30_000 })
  const canvas = context.canvas
  const first = canvas.create({ title: 'First' }).id
  const second = canvas.create({ title: 'Second' }).id
  const recordMain = vi.fn()
  context.provide('canvasSelection', { recordMain })
  const sessions = new Set<SessionId>()
  context.provide('sessionController', {
    resolveAgent: async (id: SessionId) => sessions.has(id) ? { agent: {} } : { error: { code: 'session/not-found' } },
    create: async ({ sessionId }: { sessionId: SessionId }) => {
      sessions.add(sessionId)
      return { sessionId }
    },
  })
  const remote = new CanvasSessionRemoteController(context)
  const open = (canvasId: typeof first, draft = true) => remote.ensureMainSession({ canvasId, draft }, new AbortController().signal)
  const [a, b] = await Promise.all([open(first), open(second)])
  expect(a.sessionId).not.toBe(b.sessionId)
  expect(await open(first)).toEqual(a)
  expect(sessions.size).toBe(2)
  expect(canvas.list().every(item => !item.sessionId)).toBe(true)
  const inserted = (kind: string) => {
    context.emit('agent/inbox/inserted', {
      agent: { session: { id: a.sessionId } }, message: { source: { kind } },
    } as never)
  }
  inserted('system')
  expect(recordMain).not.toHaveBeenCalled()
  expect(canvas.canvasForSession(a.sessionId)).toBeUndefined()
  inserted('user')
  expect(canvas.canvasForSession(a.sessionId)).toBe(first)
  expect(recordMain).toHaveBeenCalledExactlyOnceWith(canvas, { id: a.sessionId })
  expect(canvas.canvasForSession(b.sessionId)).toBeUndefined()
  expect(await open(second, false)).toEqual(b)
  expect(canvas.canvasForSession(b.sessionId)).toBe(second)
  expect(await open(first)).toEqual(a)
})

it.each(['显式绑定', '草稿'])('%s会话从画布页发消息后，分支共享主画布且后续消息保留主动切换的选择', async mode => {
  const database = openTestDatabase()
  const ctx = new Context()
  onTestFinished(async () => {
    await ctx.fiber.dispose()
    database.cleanup()
  })
  ctx.provide('huaDb', database.database)
  await mountAgentLoopTestDependencies(ctx)
  await ctx.plugin(kit)
  apply(ctx, { snapshotUpdateThreshold: 50, snapshotIdleMs: 30000, maxFrameBytes: 1_048_576, ackTimeoutMs: 30_000 })
  const harness = await mountAgentLoopTestHarness(ctx)
  const canvasId = ctx.canvas.create({ title: '文字创作' }).id
  const source = await ctx.sessionData.create(SessionId(`canvas-${canvasId}`), {})
  const { agent } = await ctx.agents.createFromData(source, { mode: 'create' })
  ctx.provide('sessionController', { resolveAgent: async () => ({ agent }) })
  const remote = new CanvasSessionRemoteController(ctx)
  const { signal } = new AbortController()
  if (mode === '显式绑定') {
    await remote.ensureMainSession({ canvasId }, signal)
    expect(ctx.canvas.canvasForSession(agent.session.id)).toBe(canvasId)
  }
  const open = () => remote.ensureMainSession({ canvasId, draft: true }, signal)
  const send = (turn: number) => {
    agent.inbox.append('next-turn', createUserMessage({ content: [{ type: 'text', text: '继续创作' }], source: { kind: 'user' } }))
    agent.session.append('turn/start', { turn })
    for (const message of harness.claim(agent, 'next-turn', turn)) {
      agent.session.append('user/message', message, { surfaceOp: 'append' })
    }
    return agent.session.append('turn/end', { turn, reason: { kind: 'completed' } }).seq
  }
  await open()
  const at = send(1)
  const branch = await source.fork(SessionId('branch'), { at })
  const { agent: child } = await ctx.agents.createFromData(branch, { mode: 'create' })
  expect(ctx.canvasSelection.current(ctx.canvas, agent.session)).toBe(canvasId)
  expect(ctx.canvasSelection.current(ctx.canvas, child.session)).toBe(canvasId)
  expect(ctx.canvasSelection.target(ctx.canvas, child.session)).toBe(canvasId)
  expect(ctx.canvas.list()).toHaveLength(1)

  const next = ctx.canvas.create({ title: '另一张' }).id
  ctx.canvasSelection.select(ctx.canvas, agent.session, next, 'open')
  await open()
  send(2)
  expect(ctx.canvasSelection.current(ctx.canvas, agent.session)).toBe(next)
  expect(ctx.canvasSelection.current(ctx.canvas, child.session)).toBe(canvasId)
  expect((await agent.session.readEvents()).filter(event => event.type === 'hua/canvas-selected')).toHaveLength(2)
})

it('opens the owner’s session target without binding a new main session and stops after disconnect', async () => {
  const ctx = new Context()
  onTestFinished(() => ctx.fiber.dispose())
  const session = { id: SessionId('ordinary') }
  const id = newCanvasId()
  const target = vi.fn(() => id)
  const canvas = { bindSession: vi.fn() }
  const controller = new AbortController()
  const { signal } = controller
  const invocation: RemoteInvocation = {
    request: { namespace: 'canvasLayout', method: 'openSessionCanvas', args: {} }, service: 'canvasSessionRemote', signal,
    peer: { id: 'owner' as PeerId, ctx, principal: { kind: 'owner' }, interactions: 'answer', signal, dispose: async () => {} },
    uplinkWindow: { maxBytes: 256, frameOverheadBytes: 54 },
    uplink: () => (async function* () {})(),
  }
  ctx.provide('canvas', canvas)
  ctx.provide('canvasSelection', { target })
  const resolveAgent = vi.fn(async () => ({ agent: { session } }))
  ctx.provide('sessionController', { resolveAgent })
  const remote = new CanvasSessionRemoteController(ctx.extend({ invocation }))
  await expect(remote.openSessionCanvas(session.id)).resolves.toEqual({ canvasId: id })
  expect(resolveAgent).toHaveBeenCalledWith(session.id)
  expect(target).toHaveBeenCalledWith(canvas, session)
  expect(canvas.bindSession).not.toHaveBeenCalled()

  const pending = remote.openSessionCanvas(session.id)
  controller.abort()
  await expect(pending).rejects.toThrow()
  await expect(remote.openSessionCanvas(session.id)).rejects.toThrow('session owner')
  expect(target).toHaveBeenCalledTimes(1)
})
