// @vitest-environment jsdom
import { act, fireEvent } from '@testing-library/react'
import { SlotTestRuntime } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { newCanvasId, newNodeId } from '@hua/ids'
import { expect, it, onTestFinished, vi } from 'vitest'
import type {} from '../src/client/index.ts'
import { CanvasHome, type CanvasPanelInjected } from '../src/client/panel.tsx'
import { en, zh } from '../src/client/locales.ts'

it('retains the first draft on failure and releases the bound Session on return home', async () => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const sessionId = SessionId('canvas-test')
  const send = vi.fn(async () => ({ ok: true, value: { accepted: true } } as const))
  send.mockRejectedValueOnce(new Error('Prompt refused'))
  await runtime.sessions.add({ id: sessionId, session: { prompt: send } })
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.effect(() => locale.register('huaCanvas', { en, zh }), 'canvas test locale')
  const id = newCanvasId()
  const ensure = vi.fn(async () => ({ sessionId })).mockRejectedValueOnce(new Error('Offline'))
  const saveView = vi.fn(async () => {})
  const listCanvases = vi.fn(async () => ({ views: [], items: [{ id, title: 'Storyboard', createdAt: 0, updatedAt: 0 }] }))
    .mockRejectedValueOnce(new Error('Offline'))
  let navigate: Parameters<CanvasPanelInjected['onNavigate']>[0]
  const actions: CanvasPanelInjected = {
    onNavigate: listener => { navigate = listener; return vi.fn() },
    onReset: () => vi.fn(),
    saveView,
    listCanvases,
    createCanvas: async () => ({ id }),
    ensureMainSession: ensure,
    retain: target => runtime.sessions.retain(target, { source: 'huaCanvas' }),
    openConversation: vi.fn(),
  }
  await runtime.root.declare({ main: { kind: 'keyed', scope: 'root' } }, ({ renderSlot }) =>
    renderSlot('main', {}, { entryKey: 'hua-canvas' }))
  runtime.slots.register({
    name: 'main', key: 'hua-canvas', locale: 'huaCanvas',
    children: { 'hua.canvas.surface': { kind: 'single', scope: 'root' }, 'hua.canvas.conversation': { kind: 'single', scope: 'session-maybe' } },
    inject: (): { actions: CanvasPanelInjected } => ({ actions }),
  }, CanvasHome)
  runtime.slots.register({ name: 'hua.canvas.conversation' }, props => <span>{props.sessionId}</span>)
  runtime.slots.register({ name: 'hua.canvas.surface' }, ({ focus }) => <span>{focus?.nodeId}</span>)
  const view = runtime.renderRoot()
  await view.findByRole('alert')
  expect(view.queryByText(/Create a canvas to begin|新建画布以开始创作/)).toBeNull()
  fireEvent.click(view.getByRole('button', { name: /Retry|重试/ }))
  fireEvent.click(await view.findByText('Storyboard'))
  const nodeId = newNodeId()
  act(() => { navigate({ canvasId: id, nodeId }) })
  await view.findByText(nodeId)
  fireEvent.keyDown(view.getByRole('button', { name: /Resize conversation|调整对话宽度/ }), { key: 'ArrowLeft' })
  expect(saveView).toHaveBeenCalledWith({ canvasId: id, mode: 'docked', width: 380 })
  fireEvent.click(view.getByRole('button', { name: /Hide conversation|收起对话/ }))
  expect(saveView).toHaveBeenCalledWith({ canvasId: id, mode: 'collapsed', width: 380 })
  fireEvent.click(view.getByRole('button', { name: /Show conversation|展开对话/ }))
  expect(ensure).not.toHaveBeenCalled()
  const input = view.getByRole('textbox')
  fireEvent.change(input, { target: { value: 'Draw a cat' } })
  fireEvent.click(view.getByRole('button', { name: /Send|发送/ }))
  await view.findByRole('alert')
  expect(view.getByDisplayValue('Draw a cat')).toBe(input)
  fireEvent.click(view.getByRole('button', { name: /Retry|重试/ }))
  await view.findByRole('alert')
  expect(view.getByDisplayValue('Draw a cat')).toBe(input)
  expect(runtime.sessions.retainInfo(sessionId).getSnapshot().referenceCount).toBe(0)
  fireEvent.click(view.getByRole('button', { name: /Retry|重试/ }))
  await view.findByText(sessionId)
  expect(send).toHaveBeenCalledWith([{ type: 'text', text: 'Draw a cat' }], 'queue')
  fireEvent.click(view.getByRole('button', { name: /Your canvases|你的画布/ }))
  expect(runtime.sessions.retainInfo(sessionId).getSnapshot().referenceCount).toBe(0)
})

it('expands conversation, switches to source session, scrolls to tool call or plan message, and reports missing targets', async () => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const sourceSession = SessionId('sess-source')
  const brokenSession = SessionId('sess-broken')
  await runtime.sessions.add({ id: sourceSession, session: { prompt: vi.fn() } })
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.effect(() => locale.register('huaCanvas', { en, zh }), 'canvas test locale')

  const canvasId = newCanvasId()
  const saveView = vi.fn(async () => {})
  let locate: Parameters<NonNullable<CanvasPanelInjected['onLocateConversation']>>[0] | undefined
  const actions: CanvasPanelInjected = {
    onNavigate: () => vi.fn(),
    onLocateConversation: listener => {
      locate = listener
      return () => { locate = undefined }
    },
    onReset: () => vi.fn(),
    saveView,
    listCanvases: async () => ({
      views: [{ canvasId, width: 360, mode: 'collapsed' }],
      items: [{ id: canvasId, title: 'Storyboard', createdAt: 0, updatedAt: 0 }],
    }),
    createCanvas: async () => ({ id: canvasId }),
    ensureMainSession: async () => ({ sessionId: sourceSession }),
    retain: target => {
      if (target === brokenSession) {
        const release = vi.fn()
        return {
          sessionId: target,
          ready: Promise.reject(new Error('Session missing')),
          release,
        } as never
      }
      return runtime.sessions.retain(target, { source: 'huaCanvas' })
    },
    openConversation: vi.fn(),
  }

  const scrollIntoView = vi.fn()
  await runtime.root.declare({ main: { kind: 'keyed', scope: 'root' } }, ({ renderSlot }) =>
    renderSlot('main', {}, { entryKey: 'hua-canvas' }))
  runtime.slots.register({
    name: 'main', key: 'hua-canvas', locale: 'huaCanvas',
    children: { 'hua.canvas.surface': { kind: 'single', scope: 'root' }, 'hua.canvas.conversation': { kind: 'single', scope: 'session-maybe' } },
    inject: (): { actions: CanvasPanelInjected } => ({ actions }),
  }, CanvasHome)
  runtime.slots.register({ name: 'hua.canvas.conversation' }, props => (
    props.sessionId === sourceSession
      ? <div>
        <section
          data-call-id="call-42"
          ref={el => { if (el) el.scrollIntoView = scrollIntoView }}
        >Agent tool card</section>
        <div
          data-plan-run-id="plan-run-7"
          ref={el => { if (el) el.scrollIntoView = scrollIntoView }}
        >Plan execution card</div>
      </div>
      : <span>empty</span>
  ))
  runtime.slots.register({ name: 'hua.canvas.surface' }, () => <span>surface</span>)

  const view = runtime.renderRoot()
  fireEvent.click(await view.findByText('Storyboard'))
  expect(view.queryByText('Agent tool card')).toBeNull()
  expect(locate).toBeDefined()

  // 1. Agent locate expands collapsed conversation, retains sessionId, mounts card, and scrolls to it
  const agentResult = await locate!({
    canvasId,
    nodeId: newNodeId(),
    author: 'agent',
    sessionId: sourceSession,
    callId: 'call-42',
  })
  expect(agentResult).toEqual({ ok: true })
  expect(saveView).toHaveBeenCalledWith({ canvasId, width: 360, mode: 'docked' })
  const card = view.getByText('Agent tool card')
  expect(card.getAttribute('data-conversation-located')).toBe('true')
  expect(scrollIntoView).toHaveBeenCalledTimes(1)

  // 2. Plan locate finds matching data-plan-run-id element
  const planResult = await locate!({
    canvasId,
    nodeId: newNodeId(),
    author: 'plan',
    planRunId: 'plan-run-7',
  })
  expect(planResult).toEqual({ ok: true })
  expect(view.getByText('Plan execution card').getAttribute('data-conversation-located')).toBe('true')
  expect(scrollIntoView).toHaveBeenCalledTimes(2)

  // 3. Missing plan message returns explicit not-found
  const missingResult = await locate!({
    canvasId,
    nodeId: newNodeId(),
    author: 'plan',
    planRunId: 'plan-missing',
  })
  expect(missingResult).toEqual({ ok: false, reason: 'not-found' })

  // 4. Failed session open returns explicit session-failed
  const failedSessionResult = await locate!({
    canvasId,
    nodeId: newNodeId(),
    author: 'agent',
    sessionId: brokenSession,
    callId: 'call-99',
  })
  expect(failedSessionResult).toEqual({ ok: false, reason: 'session-failed' })
})
