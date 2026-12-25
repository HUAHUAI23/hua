// @vitest-environment jsdom
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { act, fireEvent } from '@testing-library/react'
import { apply, inject } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SlotTestRuntime, stubConfigForm, syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { newCanvasId, newNodeId } from '@hua/ids'
import { expect, it, onTestFinished, vi } from 'vitest'
import type {} from '../src/client/index.ts'
import { CanvasHome, type CanvasPanelInjected } from '../src/client/panel.tsx'
import { en, zh } from '../src/client/locales.ts'

it.each(['Enter', 'Send'])('keeps the draft through a failed switch and allows %s only after confirmation', async trigger => {
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  onTestFinished(() => { Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect') })
  Object.defineProperty(document, 'fonts', { configurable: true, value: new EventTarget() })
  onTestFinished(() => { Reflect.deleteProperty(document, 'fonts') })
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const sessionId = SessionId('blank-canvas')
  const prompt = vi.fn<import('@deepseek-ai/dsh-api-session-controller/client').ISession['prompt']>(async () => ({ ok: true, value: { accepted: true } } as const))
  await runtime.sessions.add({ id: sessionId, summary: { blank: true, projectionValues: { agentPreset: 'hua-general' } }, session: { prompt } })
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.effect(() => locale.register('huaCanvas', { en, zh }), 'canvas test locale')
  runtime.ctx.provide('configForms', {
    developerTools: { enabled: { getSnapshot: () => false, subscribe: () => vi.fn() } },
    get: () => stubConfigForm().scope,
  } as never)
  runtime.ctx.provide('uiWorkspace', { openSession: vi.fn() } as never)
  const id = newCanvasId()
  const first = Promise.withResolvers<'presetError'>()
  const retry = Promise.withResolvers<undefined>()
  const selectPreset = vi.fn<NonNullable<CanvasPanelInjected['selectPreset']>>()
    .mockReturnValueOnce(first.promise).mockReturnValueOnce(retry.promise)
  await runtime.root.declare({ main: { kind: 'keyed', scope: 'root' } }, ({ renderSlot }) =>
    renderSlot('main', {}, { entryKey: 'hua-canvas' }))
  await runtime.mount({ inject: [...inject], apply }, syncedConfig({ busyEnter: 'queue', maxConcurrentFileUploads: 2 }))
  const actions: CanvasPanelInjected = {
    onNavigate: () => vi.fn(), onReset: () => vi.fn(),
    sessions: runtime.sessions.list, selectPreset, blocks: runtime.ctx.conversation.blocks,
    saveView: async () => {},
    listCanvases: async () => ({ views: [], items: [{ id, title: 'Bound', createdAt: 0, updatedAt: 0, sessionId }] }),
    createCanvas: async () => ({ id }),
    ensureMainSession: async () => ({ sessionId }),
    retain: target => runtime.sessions.retain(target, { source: 'huaCanvas', facets: { conversation: true } }),
    openConversation: vi.fn(), collapseNavigation: () => vi.fn(),
  }
  runtime.slots.register({
    name: 'main', key: 'hua-canvas', locale: 'huaCanvas',
    children: { 'hua.canvas.surface': { kind: 'single', scope: 'root' }, 'hua.canvas.conversation': { kind: 'single', scope: 'session-maybe' } },
    inject: (): { actions: CanvasPanelInjected } => ({ actions }),
  }, CanvasHome)
  runtime.slots.register({ name: 'hua.canvas.surface' }, () => null)
  runtime.slots.register({ name: 'hua.canvas.conversation' }, ({ renderFactorySlot }) => renderFactorySlot('conversation.content', {
    variant: 'embedded', phase: 'active', hero: false, onWorkspaceSelected: async () => {},
  }))
  const view = runtime.renderRoot()
  fireEvent.click(await view.findByText('Bound'))
  const picker = await view.findByRole('combobox')
  const input = runtime.ctx.conversation.input.for(runtime.sessions.scope(sessionId)!)
  await act(async () => { input.setDraft('Keep this draft') })
  const editor = view.container.querySelector('[data-composer-input]')!
  const send = view.getByRole('button', { name: /Send message|发送消息/ })
  expect(send).toHaveProperty('disabled', false)
  const choose = () => fireEvent.change(picker, { target: { value: 'hua-director' } })
  choose()
  expect(send).toHaveProperty('disabled', true)
  fireEvent.click(send)
  fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter' })
  await act(async () => { first.resolve('presetError') })
  await view.findByText(/Check the assistant installation|无法切换助手/)
  expect(prompt).not.toHaveBeenCalled()
  expect(input.state.getSnapshot().draft).toBe('Keep this draft')
  expect(editor.textContent).toContain('Keep this draft')
  choose()
  expect(send).toHaveProperty('disabled', true)
  await act(async () => { retry.resolve(undefined) })
  expect(send).toHaveProperty('disabled', false)
  if (trigger === 'Enter') fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter' })
  else fireEvent.click(send)
  await vi.waitFor(() => { expect(prompt).toHaveBeenCalledOnce() })
  expect(prompt.mock.calls[0]?.[0]).toEqual([{ type: 'text', text: 'Keep this draft' }])
})

it.each(['hua-general', 'hua-director'])('retains the first draft on failure and restores the locked %s session', async preset => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const sessionId = SessionId('canvas-test')
  const send = vi.fn(async () => ({ ok: true, value: { accepted: true } } as const))
  send.mockRejectedValueOnce(new Error('Prompt refused'))
  await runtime.sessions.add({ id: sessionId, summary: { projectionValues: { agentPreset: preset } }, session: { prompt: send } })
  const selectPreset = vi.fn(async () => undefined as 'locked' | undefined).mockResolvedValueOnce('locked')
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.effect(() => locale.register('huaCanvas', { en, zh }), 'canvas test locale')
  const id = newCanvasId()
  const ensure = vi.fn(async () => ({ sessionId })).mockRejectedValueOnce(new Error('Offline'))
  const saveView = vi.fn(async () => {})
  const listCanvases = vi.fn<CanvasPanelInjected['listCanvases']>(async () => ({ views: [], items: [{ id, title: 'Storyboard', createdAt: 0, updatedAt: 0 }] }))
    .mockRejectedValueOnce(new Error('Offline'))
  let navigate: Parameters<CanvasPanelInjected['onNavigate']>[0]
  const releaseNavigation = vi.fn()
  const actions: CanvasPanelInjected = {
    onNavigate: listener => { navigate = listener; return vi.fn() },
    onReset: () => vi.fn(),
    sessions: runtime.sessions.list, selectPreset,
    saveView,
    listCanvases,
    createCanvas: async () => ({ id }),
    ensureMainSession: ensure,
    retain: target => runtime.sessions.retain(target, { source: 'huaCanvas' }),
    openConversation: vi.fn(),
    collapseNavigation: () => releaseNavigation,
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
  // jsdom lays out nothing, so the one-third default resolves to the 280 px minimum.
  const handle = view.getByRole('button', { name: /Resize conversation|调整对话宽度/ })
  fireEvent.keyDown(handle, { key: 'ArrowLeft' })
  expect(saveView).toHaveBeenLastCalledWith({ canvasId: id, mode: 'docked', width: 280 })
  fireEvent.keyDown(handle, { key: 'ArrowRight' })
  expect(saveView).toHaveBeenLastCalledWith({ canvasId: id, mode: 'docked', width: 300 })
  fireEvent.click(view.getByRole('button', { name: /Hide conversation|收起对话/ }))
  expect(saveView).toHaveBeenCalledWith({ canvasId: id, mode: 'collapsed', width: 300 })
  fireEvent.click(view.getByRole('button', { name: /Show conversation|展开对话/ }))
  expect(ensure).not.toHaveBeenCalled()
  const picker = view.getByRole('combobox')
  expect(picker).toHaveProperty('value', 'hua-general')
  if (preset === 'hua-director') fireEvent.change(picker, { target: { value: preset } })
  const input = view.getByRole('textbox')
  fireEvent.change(input, { target: { value: 'Draw a cat' } })
  fireEvent.click(view.getByRole('button', { name: /Send|发送/ }))
  await view.findByRole('alert')
  expect(view.getByDisplayValue('Draw a cat')).toBe(input)
  if (preset === 'hua-director') {
    fireEvent.click(view.getByRole('button', { name: /Retry|重试/ }))
    await view.findByText(/Start a new session|首轮已开始/)
    expect(send).not.toHaveBeenCalled()
    expect(view.getByDisplayValue('Draw a cat')).toBe(input)
    fireEvent.click(view.getByRole('button', { name: /Send|发送/ }))
  } else {
    fireEvent.click(view.getByRole('button', { name: /Retry|重试/ }))
  }
  await view.findByRole('alert')
  expect(view.getByDisplayValue('Draw a cat')).toBe(input)
  expect(runtime.sessions.retainInfo(sessionId).getSnapshot().referenceCount).toBe(0)
  fireEvent.click(view.getByRole('button', { name: /Retry|重试/ }))
  await view.findByText(sessionId)
  expect(send).toHaveBeenCalledWith([{ type: 'text', text: 'Draw a cat' }], 'queue')
  listCanvases.mockResolvedValue({ views: [], items: [{ id, title: 'Storyboard', createdAt: 0, updatedAt: 0, sessionId }] })
  expect(releaseNavigation).not.toHaveBeenCalled()
  fireEvent.click(view.getByRole('button', { name: /Your canvases|你的画布/ }))
  expect(runtime.sessions.retainInfo(sessionId).getSnapshot().referenceCount).toBe(0)
  expect(releaseNavigation).toHaveBeenCalledTimes(1)
  if (preset === 'hua-general') expect(selectPreset).not.toHaveBeenCalled()
  else expect(selectPreset).toHaveBeenCalledWith(sessionId, preset)
  fireEvent.click(await view.findByText('Storyboard'))
  await view.findByText(sessionId)
  expect(view.getByRole('combobox')).toMatchObject({ disabled: true, value: preset })
  expect(send).toHaveBeenCalledTimes(2)
})

it('expands conversation, pages older history to locate agent calls, and reports missing plan or failed session', async () => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const sourceSession = SessionId('sess-source')
  const brokenSession = SessionId('sess-broken')

  // Simulate a 3-page session history: page 0 (latest) -> page 1 (middle) -> page 2 (oldest, pendingConsumption)
  const pages: readonly (readonly { readonly callId: string; readonly label: string }[])[] = [
    [{ callId: 'call-42', label: 'Latest agent tool card' }],
    [{ callId: 'call-middle', label: 'Middle history card' }],
    [{ callId: 'call-old-1', label: 'Oldest history card' }],
  ]
  let loadedPageCount = 1
  let pendingConsumption = false
  const listeners = new Set<() => void>()
  const emit = () => { for (const listener of listeners) listener() }
  const subscribe = (listener: () => void) => {
    listeners.add(listener)
    return () => { listeners.delete(listener) }
  }
  const getVisibleItems = () => pages.slice(0, loadedPageCount).flat()
  let cachedItems = getVisibleItems()

  const loadOlder = vi.fn(async () => {
    if (loadedPageCount === 1) {
      loadedPageCount = 2
      pendingConsumption = true
      cachedItems = getVisibleItems()
      emit()
    }
  })
  const consumeOlder = vi.fn(() => {
    if (!pendingConsumption) return false
    pendingConsumption = false
    loadedPageCount = 3
    cachedItems = getVisibleItems()
    emit()
    return true
  })

  await runtime.sessions.add({
    id: sourceSession,
    session: {
      prompt: vi.fn(),
      loadOlder,
      consumeOlder,
      getSnapshot: () => ({
        sessionId: sourceSession,
        pendingSubmissions: [],
        running: false,
        subagent: null,
        removed: false,
        openState: 'open',
        openError: null,
        hasMore: loadedPageCount < pages.length,
        historyWasPartial: true,
        loadingOlder: false,
        historyLoadStatus: pendingConsumption ? 'pendingConsumption' : 'idle',
        promptError: null,
        blank: false,
        lastAgentError: null,
        promptAttempted: false,
        awaitingFirstTurn: false,
      }),
    },
  })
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
  runtime.slots.register({ name: 'hua.canvas.conversation' }, function ConversationView(props) {
    const items = useSyncExternalStore(subscribe, () => cachedItems)
    if (props.sessionId !== sourceSession) return <span>empty</span>
    return (
      <div>
        {items.map(item => (
          <section
            key={item.callId}
            data-chat-call-id={item.callId}
            ref={el => { if (el) el.scrollIntoView = scrollIntoView }}
          >{item.label}</section>
        ))}
      </div>
    )
  })
  runtime.slots.register({ name: 'hua.canvas.surface' }, () => <span>surface</span>)

  const view = runtime.renderRoot()
  fireEvent.click(await view.findByText('Storyboard'))
  expect(view.queryByText('Latest agent tool card')).toBeNull()
  expect(locate).toBeDefined()

  // 1. Agent locate expands collapsed conversation, retains sessionId, and scrolls to latest card
  const agentResult = await locate!({
    canvasId,
    nodeId: newNodeId(),
    author: 'agent',
    sessionId: sourceSession,
    callId: 'call-42',
  })
  expect(agentResult).toEqual({ ok: true })
  expect(saveView).toHaveBeenCalledWith({ canvasId, width: 360, mode: 'docked' })
  expect(view.getByText('Latest agent tool card').getAttribute('data-conversation-located')).toBe('true')
  expect(loadOlder).not.toHaveBeenCalled()
  expect(scrollIntoView).toHaveBeenCalledTimes(1)

  // 2. Agent call in an older history page triggers loadOlder and consumeOlder until mounted and scrolled
  expect(view.queryByText('Oldest history card')).toBeNull()
  const olderResult = await locate!({
    canvasId,
    nodeId: newNodeId(),
    author: 'agent',
    sessionId: sourceSession,
    callId: 'call-old-1',
  })
  expect(olderResult).toEqual({ ok: true })
  expect(loadOlder).toHaveBeenCalledTimes(1)
  expect(consumeOlder).toHaveBeenCalledTimes(1)
  expect(view.getByText('Oldest history card').getAttribute('data-conversation-located')).toBe('true')
  expect(scrollIntoView).toHaveBeenCalledTimes(2)

  // 3. Plan without a corresponding conversation message returns explicit not-found
  const missingPlanResult = await locate!({
    canvasId,
    nodeId: newNodeId(),
    author: 'plan',
    planRunId: 'plan-run-missing',
  })
  expect(missingPlanResult).toEqual({ ok: false, reason: 'not-found' })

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

function SearchableFoldContainer({ hidden, onReveal, children, testId }: {
  readonly hidden: boolean
  readonly onReveal: () => void
  readonly children: React.ReactNode
  readonly testId: string
}) {
  const ref = useRef<HTMLDivElement>(null)
  useLayoutEffect(() => {
    const el = ref.current
    if (!el) return
    if (hidden) el.setAttribute('hidden', 'until-found')
    else el.removeAttribute('hidden')
  }, [hidden])
  useEffect(() => {
    const el = ref.current
    if (!el) return
    el.addEventListener('beforematch', onReveal)
    return () => { el.removeEventListener('beforematch', onReveal) }
  }, [onReveal])
  return <div ref={ref} data-testid={testId}>{children}</div>
}

it('reveals nested hidden="until-found" turn and step containers before scrolling, and reports not-found when unrevealable', async () => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const sourceSession = SessionId('sess-folded')
  await runtime.sessions.add({ id: sourceSession, session: {} })

  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.effect(() => locale.register('huaCanvas', { en, zh }), 'canvas folded locate locale')

  const canvasId = newCanvasId()
  let locate: Parameters<NonNullable<CanvasPanelInjected['onLocateConversation']>>[0] | undefined
  const actions: CanvasPanelInjected = {
    onNavigate: () => vi.fn(),
    onLocateConversation: listener => { locate = listener; return vi.fn() },
    onReset: () => vi.fn(),
    saveView: vi.fn(async () => {}),
    listCanvases: vi.fn(async () => ({
      views: [{ canvasId, width: 360, mode: 'docked' as const }],
      items: [{ id: canvasId, title: 'Folded Storyboard', sessionId: sourceSession, createdAt: 0, updatedAt: 0 }],
    })),
    createCanvas: async () => ({ id: canvasId }),
    ensureMainSession: vi.fn(async () => ({ sessionId: sourceSession })),
    retain: target => runtime.sessions.retain(target, { source: 'huaCanvas' }),
    openConversation: vi.fn(),
  }

  let scrolledWhileVisible = false
  const scrollIntoView = vi.fn(function (this: HTMLElement) {
    scrolledWhileVisible = this.closest('[hidden]') === null
  })
  const prevScrollDesc = Object.getOwnPropertyDescriptor(HTMLElement.prototype, 'scrollIntoView')
  Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', { configurable: true, writable: true, value: scrollIntoView })
  onTestFinished(() => {
    if (prevScrollDesc) Object.defineProperty(HTMLElement.prototype, 'scrollIntoView', prevScrollDesc)
    else Reflect.deleteProperty(HTMLElement.prototype, 'scrollIntoView')
  })

  await runtime.root.declare({ main: { kind: 'keyed', scope: 'root' } }, ({ renderSlot }) =>
    renderSlot('main', {}, { entryKey: 'hua-canvas' }))
  runtime.slots.register({
    name: 'main', key: 'hua-canvas', locale: 'huaCanvas',
    children: { 'hua.canvas.surface': { kind: 'single', scope: 'root' }, 'hua.canvas.conversation': { kind: 'single', scope: 'session-maybe' } },
    inject: (): { actions: CanvasPanelInjected } => ({ actions }),
  }, CanvasHome)
  runtime.slots.register({ name: 'hua.canvas.conversation' }, function FoldedConversation() {
    const [turnOpen, setTurnOpen] = useState(false)
    const [groupOpen, setGroupOpen] = useState(false)
    // Mirror ChatGroupSeat's reset while outer turn remains hidden.
    useEffect(() => {
      if (!turnOpen) setGroupOpen(false)
    }, [turnOpen])
    return (
      <div>
        <SearchableFoldContainer hidden={!turnOpen} onReveal={() => { setTurnOpen(true) }} testId="outer-turn">
          <SearchableFoldContainer hidden={!groupOpen} onReveal={() => { setGroupOpen(true) }} testId="inner-group">
            <div data-chat-call-id="call-folded-1">Folded tool row</div>
          </SearchableFoldContainer>
        </SearchableFoldContainer>
        <div ref={el => { el?.setAttribute('hidden', 'until-found') }} data-testid="stuck-container">
          <div data-chat-call-id="call-stuck-hidden">Stuck hidden row</div>
        </div>
      </div>
    )
  })
  runtime.slots.register({ name: 'hua.canvas.surface' }, () => <span>surface</span>)

  const view = runtime.renderRoot()
  fireEvent.click(await view.findByText('Folded Storyboard'))
  await view.findByTestId('outer-turn')

  expect(view.getByTestId('outer-turn').getAttribute('hidden')).toBe('until-found')
  expect(view.getByTestId('inner-group').getAttribute('hidden')).toBe('until-found')

  const foldedResult = await locate!({
    canvasId,
    nodeId: newNodeId(),
    author: 'agent',
    sessionId: sourceSession,
    callId: 'call-folded-1',
  })
  expect(foldedResult).toEqual({ ok: true })
  expect(view.getByTestId('outer-turn').hasAttribute('hidden')).toBe(false)
  expect(view.getByTestId('inner-group').hasAttribute('hidden')).toBe(false)
  expect(scrolledWhileVisible).toBe(true)
  expect(scrollIntoView).toHaveBeenCalledTimes(1)
  expect(view.getByText('Folded tool row').getAttribute('data-conversation-located')).toBe('true')

  const stuckResult = await locate!({
    canvasId,
    nodeId: newNodeId(),
    author: 'agent',
    sessionId: sourceSession,
    callId: 'call-stuck-hidden',
  })
  expect(stuckResult).toEqual({ ok: false, reason: 'not-found' })
  expect(scrollIntoView).toHaveBeenCalledTimes(1)
  expect(view.getByText('Stuck hidden row').getAttribute('data-conversation-located')).toBeNull()
})

it('expands a collapsed conversation sidebar and inserts single and multi-node references into a bound session', async () => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const sessionId = SessionId('sess-ref-main')
  const send = vi.fn(async () => ({ ok: true, value: { accepted: true } } as const))
  await runtime.sessions.add({ id: sessionId, session: { prompt: send } })

  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.effect(() => locale.register('huaCanvas', { en, zh }), 'canvas ref test locale')

  const canvasId = newCanvasId()
  const nodeA = newNodeId()
  const nodeB = newNodeId()
  const saveView = vi.fn(async () => {})
  const ensureMainSession = vi.fn(async () => ({ sessionId }))
  const insertReferences = vi.fn(() => true)
  let referenceNodes: Parameters<NonNullable<CanvasPanelInjected['onReferenceNodes']>>[0] | undefined

  const actions: CanvasPanelInjected = {
    onNavigate: () => vi.fn(),
    onReferenceNodes: listener => {
      referenceNodes = listener
      return () => { referenceNodes = undefined }
    },
    insertReferences,
    onReset: () => vi.fn(),
    saveView,
    listCanvases: async () => ({
      views: [{ canvasId, mode: 'collapsed', width: 360 }],
      items: [{ id: canvasId, title: 'Reference Canvas', sessionId, createdAt: 0, updatedAt: 0 }],
    }),
    createCanvas: async () => ({ id: canvasId }),
    ensureMainSession,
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
  runtime.slots.register({ name: 'hua.canvas.conversation' }, props => <div data-testid="conv-slot">{props.sessionId ?? 'empty'}</div>)
  runtime.slots.register({ name: 'hua.canvas.surface' }, () => <span>surface</span>)

  const view = runtime.renderRoot()
  fireEvent.click(await view.findByText('Reference Canvas'))
  await view.findByText('surface')
  expect(view.queryByTestId('conv-slot')).toBeNull()

  const wrongCanvas = await referenceNodes!({
    canvasId: newCanvasId(),
    nodes: [{ nodeId: nodeA, title: '开场分镜' }],
  })
  expect(wrongCanvas).toEqual({ ok: false, reason: 'canvas-mismatch' })

  const emptyResult = await referenceNodes!({ canvasId, nodes: [] })
  expect(emptyResult).toEqual({ ok: false, reason: 'empty' })

  // Trigger multi-node reference while sidebar is collapsed -> auto-expands and inserts both references via insertReferences
  let result: Awaited<ReturnType<NonNullable<typeof referenceNodes>>> | undefined
  await act(async () => {
    result = await referenceNodes!({
      canvasId,
      nodes: [
        { nodeId: nodeA, title: '开场分镜' },
        { nodeId: nodeB, title: '雨夜特写' },
      ],
    })
  })
  expect(result).toEqual({ ok: true, count: 2, expanded: true })
  expect(saveView).toHaveBeenCalledWith({ canvasId, mode: 'docked', width: 360 })
  expect(ensureMainSession).toHaveBeenCalledTimes(1)
  expect(insertReferences).toHaveBeenCalledWith(sessionId, [
    { source: 'canvasNode', ref: `@[开场分镜](node:${nodeA})`, label: '开场分镜', clipboardText: `@[开场分镜](node:${nodeA})` },
    { source: 'canvasNode', ref: `@[雨夜特写](node:${nodeB})`, label: '雨夜特写', clipboardText: `@[雨夜特写](node:${nodeB})` },
  ])
  expect((await view.findByTestId('conv-slot')).textContent).toBe(sessionId)

  // Already expanded -> expanded: false, reuses active session without calling ensureMainSession again
  insertReferences.mockReturnValueOnce(false)
  let unavailable: Awaited<ReturnType<NonNullable<typeof referenceNodes>>> | undefined
  await act(async () => {
    unavailable = await referenceNodes!({
      canvasId,
      nodes: [{ nodeId: nodeA, title: '开场分镜' }],
    })
  })
  expect(unavailable).toEqual({ ok: false, reason: 'insert-unavailable' })
  expect(ensureMainSession).toHaveBeenCalledTimes(1)
})

it('preserves existing draft text on an unbound canvas even when insertReferences is provided, defers session creation until send, and uses insertReferences afterwards', async () => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const sessionId = SessionId('sess-ref-draft')
  const send = vi.fn(async () => ({ ok: true, value: { accepted: true } } as const))
  await runtime.sessions.add({ id: sessionId, session: { prompt: send } })

  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.effect(() => locale.register('huaCanvas', { en, zh }), 'canvas draft ref locale')

  const canvasId = newCanvasId()
  const nodeA = newNodeId()
  const nodeB = newNodeId()
  const saveView = vi.fn(async () => {})
  const ensureMainSession = vi.fn(async () => ({ sessionId }))
  // Production index.ts always supplies insertReferences; return false initially to prove
  // an unbound canvas neither invokes it nor prematurely creates/switches the session.
  const insertReferences = vi.fn(() => false)
  let referenceNodes: Parameters<NonNullable<CanvasPanelInjected['onReferenceNodes']>>[0] | undefined
  const actions: CanvasPanelInjected = {
    onNavigate: () => vi.fn(),
    onReferenceNodes: listener => {
      referenceNodes = listener
      return () => { referenceNodes = undefined }
    },
    insertReferences,
    onReset: () => vi.fn(),
    saveView,
    listCanvases: async () => ({
      views: [{ canvasId, mode: 'collapsed', width: 360 }],
      items: [{ id: canvasId, title: 'Draft Ref Canvas', createdAt: 0, updatedAt: 0 }],
    }),
    createCanvas: async () => ({ id: canvasId }),
    ensureMainSession,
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
  runtime.slots.register({ name: 'hua.canvas.conversation' }, props => <div data-testid="conv-slot">{props.sessionId ?? 'empty'}</div>)
  runtime.slots.register({ name: 'hua.canvas.surface' }, () => <span>surface</span>)

  const view = runtime.renderRoot()
  fireEvent.click(await view.findByText('Draft Ref Canvas'))
  await view.findByText('surface')
  expect(view.queryByTestId('conv-slot')).toBeNull()

  const textarea = view.getByRole('textbox') as HTMLTextAreaElement
  fireEvent.change(textarea, { target: { value: '请把光影改成黄昏' } })
  textarea.blur()
  expect(document.activeElement).not.toBe(textarea)

  let res: Awaited<ReturnType<NonNullable<typeof referenceNodes>>> | undefined
  await act(async () => {
    res = await referenceNodes!({
      canvasId,
      nodes: [
        { nodeId: nodeA, title: '分镜一' },
        { nodeId: nodeB, title: '雨夜特写' },
      ],
    })
  })

  expect(res).toEqual({ ok: true, count: 2, expanded: true })
  expect(saveView).toHaveBeenCalledWith({ canvasId, mode: 'docked', width: 360 })
  expect(view.getByRole('main').getAttribute('data-collapsed')).toBe('false')
  expect(view.getByRole('button', { name: /Hide conversation|收起对话/ }).getAttribute('aria-expanded')).toBe('true')
  expect(view.queryByTestId('conv-slot')).toBeNull()
  expect(ensureMainSession).not.toHaveBeenCalled()
  expect(insertReferences).not.toHaveBeenCalled()
  // The composer moved into the expanded conversation column.
  const composer = view.getByRole('textbox') as HTMLTextAreaElement
  expect(composer.closest('aside')).not.toBeNull()
  expect(document.activeElement).toBe(composer)
  const expectedText = `请把光影改成黄昏 @[分镜一](node:${nodeA}) @[雨夜特写](node:${nodeB}) `
  expect(composer.value).toBe(expectedText)

  // First send creates and binds the main session with both original draft text and references.
  fireEvent.click(view.getByRole('button', { name: /Send|发送/ }))
  await view.findByText(sessionId)
  expect(ensureMainSession).toHaveBeenCalledTimes(1)
  expect(ensureMainSession).toHaveBeenCalledWith(canvasId)
  expect(send).toHaveBeenCalledWith([{ type: 'text', text: expectedText }], 'queue')

  // Subsequent references on the now-bound session route through insertReferences (addReferences).
  insertReferences.mockReturnValueOnce(true)
  let followUp: Awaited<ReturnType<NonNullable<typeof referenceNodes>>> | undefined
  await act(async () => {
    followUp = await referenceNodes!({
      canvasId,
      nodes: [{ nodeId: nodeA, title: '分镜一' }],
    })
  })
  expect(followUp).toEqual({ ok: true, count: 1, expanded: false })
  expect(ensureMainSession).toHaveBeenCalledTimes(1)
  expect(insertReferences).toHaveBeenCalledTimes(1)
  expect(insertReferences).toHaveBeenCalledWith(sessionId, [
    { source: 'canvasNode', ref: `@[分镜一](node:${nodeA})`, label: '分镜一', clipboardText: `@[分镜一](node:${nodeA})` },
  ])
})

it('rejects node references while the initial draft send is pending and inserts normally once bound', async () => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const sessionId = SessionId('sess-ref-pending')
  let resolvePrompt: ((result: { readonly ok: true; readonly value: { readonly accepted: true } }) => void) | undefined
  let markPromptCalled: (() => void) | undefined
  const promptCalled = new Promise<void>(resolve => { markPromptCalled = resolve })
  const send = vi.fn(() => {
    markPromptCalled?.()
    return new Promise<{ readonly ok: true; readonly value: { readonly accepted: true } }>(resolve => {
      resolvePrompt = resolve
    })
  })
  await runtime.sessions.add({ id: sessionId, session: { prompt: send } })

  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.effect(() => locale.register('huaCanvas', { en, zh }), 'canvas pending send ref locale')

  const canvasId = newCanvasId()
  const nodeA = newNodeId()
  const nodeB = newNodeId()
  const nodeC = newNodeId()
  const ensureMainSession = vi.fn(async () => ({ sessionId }))
  const insertReferences = vi.fn(() => true)
  let referenceNodes: Parameters<NonNullable<CanvasPanelInjected['onReferenceNodes']>>[0] | undefined
  const actions: CanvasPanelInjected = {
    onNavigate: () => vi.fn(),
    onReferenceNodes: listener => {
      referenceNodes = listener
      return () => { referenceNodes = undefined }
    },
    insertReferences,
    onReset: () => vi.fn(),
    saveView: vi.fn(async () => {}),
    listCanvases: async () => ({
      views: [{ canvasId, mode: 'docked', width: 360 }],
      items: [{ id: canvasId, title: 'Pending Send Canvas', createdAt: 0, updatedAt: 0 }],
    }),
    createCanvas: async () => ({ id: canvasId }),
    ensureMainSession,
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
  runtime.slots.register({ name: 'hua.canvas.conversation' }, props => <div data-testid="conv-slot">{props.sessionId ?? 'empty'}</div>)
  runtime.slots.register({ name: 'hua.canvas.surface' }, () => <span>surface</span>)

  const view = runtime.renderRoot()
  fireEvent.click(await view.findByText('Pending Send Canvas'))
  await view.findByText('surface')

  const textarea = view.getByRole('textbox') as HTMLTextAreaElement
  fireEvent.change(textarea, { target: { value: '调整节奏' } })
  await act(async () => {
    await referenceNodes!({
      canvasId,
      nodes: [
        { nodeId: nodeA, title: '分镜一' },
        { nodeId: nodeB, title: '雨夜特写' },
      ],
    })
  })
  const sentText = `调整节奏 @[分镜一](node:${nodeA}) @[雨夜特写](node:${nodeB}) `
  expect(textarea.value).toBe(sentText)

  // Start initial send and wait until session.prompt is awaiting confirmation.
  fireEvent.click(view.getByRole('button', { name: /Send|发送/ }))
  await promptCalled
  expect(textarea.disabled).toBe(true)

  // Referencing a third node while the first send is in flight must reject rather than silently drop.
  let duringSend: Awaited<ReturnType<NonNullable<typeof referenceNodes>>> | undefined
  await act(async () => {
    duringSend = await referenceNodes!({
      canvasId,
      nodes: [{ nodeId: nodeC, title: '夜景镜头' }],
    })
  })
  expect(duringSend).toEqual({ ok: false, reason: 'insert-unavailable' })
  expect(textarea.value).toBe(sentText)
  expect(insertReferences).not.toHaveBeenCalled()

  // Complete the initial send and verify subsequent references insert into the bound session.
  await act(async () => {
    resolvePrompt?.({ ok: true, value: { accepted: true } })
  })
  await view.findByText(sessionId)
  expect(send).toHaveBeenCalledWith([{ type: 'text', text: sentText }], 'queue')
  expect(ensureMainSession).toHaveBeenCalledTimes(1)

  let afterSend: Awaited<ReturnType<NonNullable<typeof referenceNodes>>> | undefined
  await act(async () => {
    afterSend = await referenceNodes!({
      canvasId,
      nodes: [{ nodeId: nodeC, title: '夜景镜头' }],
    })
  })
  expect(afterSend).toEqual({ ok: true, count: 1, expanded: false })
  expect(ensureMainSession).toHaveBeenCalledTimes(1)
  expect(insertReferences).toHaveBeenCalledTimes(1)
  expect(insertReferences).toHaveBeenCalledWith(sessionId, [
    { source: 'canvasNode', ref: `@[夜景镜头](node:${nodeC})`, label: '夜景镜头', clipboardText: `@[夜景镜头](node:${nodeC})` },
  ])
})

it('renders a single unified icon group for canvas layout controls without duplicate entries', async () => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.effect(() => locale.register('huaCanvas', { en, zh }), 'canvas layout test locale')
  const canvasId = newCanvasId()
  const saveView = vi.fn(async () => {})
  const actions: CanvasPanelInjected = {
    onNavigate: () => vi.fn(),
    onReset: () => vi.fn(),
    saveView,
    listCanvases: async () => ({ views: [], items: [{ id: canvasId, title: 'Demo', createdAt: 0, updatedAt: 0 }] }),
    createCanvas: async () => ({ id: canvasId }),
    ensureMainSession: async () => ({ sessionId: SessionId('s-layout') }),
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
  runtime.slots.register({ name: 'hua.canvas.surface' }, () => null)
  runtime.slots.register({ name: 'hua.canvas.conversation' }, () => <div>Chat</div>)
  const view = runtime.renderRoot()
  fireEvent.click(await view.findByText('Demo'))

  const groups = () => view.container.querySelectorAll('[data-layout-controls="true"]')
  expect(groups()).toHaveLength(1)
  expect(view.queryByRole('button', { name: /Expand canvas|全屏画布/ })).toBeNull()
  expect(view.queryByRole('button', { name: /^(Conversation|对话)$/ })).toBeNull()

  const collapseBtn = view.getByRole('button', { name: /Hide conversation|收起对话/ })
  const floatBtn = view.getByRole('button', { name: /Float|浮动/ })
  const fullBtn = view.getByRole('button', { name: /Full screen|全屏对话/ })
  expect(collapseBtn.getAttribute('title')).toBeTruthy()
  expect(floatBtn.getAttribute('title')).toBeTruthy()
  expect(fullBtn.getAttribute('title')).toBeTruthy()

  fireEvent.click(floatBtn)
  expect(saveView).toHaveBeenLastCalledWith(expect.objectContaining({ canvasId, mode: 'floating' }))
  expect(groups()).toHaveLength(1)

  fireEvent.click(fullBtn)
  expect(saveView).toHaveBeenLastCalledWith(expect.objectContaining({ canvasId, mode: 'conversation' }))
  expect(groups()).toHaveLength(1)

  fireEvent.click(view.getByRole('button', { name: /Restore layout|退出全屏/ }))
  expect(saveView).toHaveBeenLastCalledWith(expect.objectContaining({ canvasId, mode: 'docked' }))
  expect(groups()).toHaveLength(1)
})

it('keeps focus on the matching layout button across full screen so Escape still leaves it', async () => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.effect(() => locale.register('huaCanvas', { en, zh }), 'canvas layout focus test locale')
  const canvasId = newCanvasId()
  const actions: CanvasPanelInjected = {
    onNavigate: () => vi.fn(),
    onReset: () => vi.fn(),
    saveView: async () => {},
    listCanvases: async () => ({ views: [], items: [{ id: canvasId, title: 'Demo', createdAt: 0, updatedAt: 0 }] }),
    createCanvas: async () => ({ id: canvasId }),
    ensureMainSession: async () => ({ sessionId: SessionId('s-layout-focus') }),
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
  runtime.slots.register({ name: 'hua.canvas.surface' }, () => null)
  runtime.slots.register({ name: 'hua.canvas.conversation' }, () => <div>Chat</div>)
  const view = runtime.renderRoot()
  fireEvent.click(await view.findByText('Demo'))
  const workspace = view.container.querySelector('main[data-mode]')!
  const button = (name: RegExp) => view.getByRole('button', { name })
  const press = (element: HTMLElement) => { element.focus(); fireEvent.click(element) }
  const escape = () => { fireEvent.keyDown(document.activeElement!, { key: 'Escape' }) }

  press(button(/Full screen|全屏对话/))
  expect(document.activeElement).toBe(button(/Restore layout|退出全屏/))
  escape()
  expect(workspace.getAttribute('data-mode')).toBe('docked')
  expect(document.activeElement).toBe(button(/Full screen|全屏对话/))

  press(button(/Full screen|全屏对话/))
  press(button(/Restore layout|退出全屏/))
  expect(document.activeElement).toBe(button(/Full screen|全屏对话/))

  // Leaving full screen through another control of the group keeps focus on that control.
  press(button(/Full screen|全屏对话/))
  press(button(/Hide conversation|收起对话/))
  expect(workspace.getAttribute('data-mode')).toBe('collapsed')
  expect(document.activeElement).toBe(button(/Show conversation|展开对话/))
  press(button(/Full screen|全屏对话/))
  expect(document.activeElement).toBe(button(/Restore layout|退出全屏/))
})
