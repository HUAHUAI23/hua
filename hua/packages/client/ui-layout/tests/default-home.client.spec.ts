import { expect, it, vi } from 'vitest'
import { Context } from '@deepseek-ai/cordis'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { apply } from '../src/client/index.ts'

function createContext(initialPanel: string | null, events?: Context) {
  let activePanelId = initialPanel
  const selectPanel = vi.fn((panelId: string | null) => { activePanelId = panelId })
  const context = {
    uiWorkspace: { mainSession: { getSnapshot: () => null, subscribe: vi.fn() } },
    sessions: { list: {} },
    remote: { $mount: vi.fn(async () => vi.fn(async () => {})) },
    inject: (_services: readonly string[], register: (ctx: Context) => void) => { register(context as never) },
    effect: vi.fn(),
    provide: vi.fn(),
    locale: { register: vi.fn() },
    on: events?.on.bind(events) ?? vi.fn(() => vi.fn()),
    layout: {
      panelInfo: { getSnapshot: () => ({ activePanelId }) },
      selectPanel,
    },
    slots: {
      inject: (_name: string, register: () => unknown) => { register() },
      register: vi.fn(() => vi.fn()),
    },
  }
  return { context, selectPanel }
}

it('opens the canvas panel when no main panel is selected', async () => {
  const { context, selectPanel } = createContext(null)

  await apply(context as never)

  expect(context.provide).toHaveBeenCalledWith('permissionMenuGroup', expect.any(Function))
  expect(selectPanel).toHaveBeenCalledWith('hua-canvas', { initial: true })
})

it('preserves an explicitly selected main panel', async () => {
  const { context, selectPanel } = createContext('hua-documents')

  await apply(context as never)

  expect(selectPanel).not.toHaveBeenCalled()
})

it('reserves canvas and writing drafts for their own views', async () => {
  const events = new Context()
  const { context } = createContext(null, events)
  try {
    const dispose = await apply(context as never)
    expect(events.bail('workspace/blank-reserved', SessionId('canvas-1'))).toBe(true)
    expect(events.bail('workspace/blank-reserved', SessionId('writing-1'))).toBe(true)
    expect(events.bail('workspace/session-hidden', SessionId('writing-1'))).toBe(true)
    expect(events.bail('workspace/session-hidden', SessionId('chat'))).toBeUndefined()
    expect(events.bail('workspace/blank-reserved', SessionId('session-canvas-1'))).toBeUndefined()
    await dispose()
  } finally {
    await events.fiber.dispose()
  }
})

it('只在目标会话进入客户端列表后继续，取消一个面板不影响其他等待者', async () => {
  const events = new Context()
  const { context } = createContext(null, events)
  const id = SessionId('canvas-1')
  const ids = [SessionId('writing-1')]
  const listeners = new Set<() => void>()
  context.sessions.list = {
    getSnapshot: () => ({ ids }),
    subscribe(listener: () => void) {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
  }
  const dispose = await apply(context as never)
  try {
    const open = new AbortController()
    const closed = new AbortController()
    const pending = events.bail('hua/workspace/wait-for-session', id, open.signal)
    const cancelled = events.bail('hua/workspace/wait-for-session', id, closed.signal)
    expect(listeners.size).toBe(2)
    closed.abort()
    await expect(cancelled).rejects.toBe(closed.signal.reason)
    ids.push(SessionId('canvas-10'))
    for (const notify of listeners) notify()
    await Promise.resolve()
    expect(listeners.size).toBe(1)

    ids.push(id)
    for (const notify of listeners) notify()
    await expect(pending).resolves.toBeUndefined()
    expect(listeners.size).toBe(0)

    // WebSocket 先到，或重连后列表已包含同一个会话。
    const existing = events.bail('hua/workspace/wait-for-session', id, open.signal)
    expect(listeners.size).toBe(0)
    await expect(existing).resolves.toBeUndefined()
    await expect(events.bail('hua/workspace/wait-for-session', id, closed.signal)).rejects.toBe(closed.signal.reason)
  } finally {
    await dispose()
    await events.fiber.dispose()
  }
})
