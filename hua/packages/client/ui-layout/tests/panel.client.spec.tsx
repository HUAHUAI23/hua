// @vitest-environment jsdom
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from 'react'
import { act, fireEvent, render } from '@testing-library/react'
import { apply, inject } from '@deepseek-ai/dsh-client-ui-conversation/client'
import { SlotTestRuntime, stubConfigForm, syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { newCanvasId, newNodeId, newProjectId } from '@hua/ids'
import { expect, it, onTestFinished, vi } from 'vitest'
import { registerPane } from '../src/client/index.ts'
import { CanvasHome, CanvasTopicDock, type CanvasPanelInjected } from '../src/client/panel.tsx'
import { en, zh } from '../src/client/locales.ts'

it.each([false, true])('keeps creation busy across list refreshes and rejects repeated clicks (existing=%s)', async existing => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.effect(() => locale.register('huaCanvas', { en, zh }), 'canvas test locale')
  locale.setLocale('zh')
  const pending = Promise.withResolvers<{ id: ReturnType<typeof newCanvasId> }>()
  const createCanvas = vi.fn(() => pending.promise)
  const item = { id: newCanvasId(), title: '旧画布', createdAt: 0, updatedAt: 0 }
  const listCanvases = vi.fn(async () => ({ items: existing ? [item] : [], views: [] }))
  let refresh = () => {}
  const actions: CanvasPanelInjected = {
    onNavigate: () => vi.fn(), onReset: notify => { refresh = notify; return vi.fn() },
    addExample: vi.fn(), previewCanvas: async () => ({ count: 0, covers: [] }), manageCanvas: vi.fn(),
    createCanvas, ensureMainSession: vi.fn(), retain: vi.fn(), saveView: vi.fn(),
    listCanvases,
  }
  const view = render(<CanvasHome actions={actions} t={locale.bind('huaCanvas')} renderSlot={() => null}
    renderFactorySlot={() => null} SessionProvider={() => null} />)
  onTestFinished(() => { view.unmount() })
  await view.findByText(existing ? item.title : zh.scene)
  const buttons = view.getAllByRole('button', { name: zh.newCanvas })
  expect(buttons).toHaveLength(existing ? 2 : 1)
  fireEvent.click(buttons[0]!)
  await act(async () => { refresh() })
  for (const button of buttons) {
    expect(button.getAttribute('aria-busy')).toBe('true')
    fireEvent.click(button)
  }
  expect(createCanvas).toHaveBeenCalledOnce()
  await act(async () => { pending.reject(new Error('workspace unavailable')) })
  expect(view.getByRole('alert').textContent).toContain(zh.createError)
  await act(async () => { fireEvent.click(view.getByRole('button', { name: zh.retry })) })
  expect(listCanvases).toHaveBeenCalledTimes(3)
  expect(view.queryByRole('alert')).toBeNull()
  expect(createCanvas).toHaveBeenCalledOnce()
  expect(buttons[0]!.hasAttribute('disabled')).toBe(false)
})

it.each([
  { language: 'zh', example: false },
  { language: 'en', example: false },
  { language: 'zh', example: true },
] as const)('retries creation once after workspace preparation fails ($language, example=$example)', async ({ language, example }) => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.effect(() => locale.register('huaCanvas', { en, zh }), 'canvas test locale')
  locale.setLocale(language)
  const labels = { en, zh }[language]
  const items: { id: ReturnType<typeof newCanvasId>; title: string; createdAt: number; updatedAt: number }[] = []
  const createCanvas = vi.fn(async (title: string) => {
    const item = { id: newCanvasId(), title, createdAt: 0, updatedAt: 0 }
    items.push(item)
    return item
  }).mockRejectedValueOnce({ code: 'canvas/workspace-unavailable' })
  const sessionId = SessionId('retry')
  await runtime.sessions.add({ id: sessionId })
  const actions: CanvasPanelInjected = {
    onNavigate: () => vi.fn(), onReset: () => vi.fn(), addExample: vi.fn(),
    previewCanvas: async () => ({ count: 0, covers: [] }), manageCanvas: vi.fn(),
    createCanvas, ensureMainSession: vi.fn(async () => ({ sessionId })),
    retain: target => runtime.sessions.retain(target, { source: 'huaCanvas' }), saveView: vi.fn(),
    listCanvases: async () => ({ items: [...items], views: [] }),
  }
  const view = render(<CanvasHome actions={actions} t={locale.bind('huaCanvas')} renderSlot={() => null}
    renderFactorySlot={() => null} SessionProvider={() => null} />)
  onTestFinished(() => { view.unmount() })
  await view.findByText(labels.scene)
  const title = example ? labels.scene : labels.title + ' 1'
  const start = example ? view.getByText(labels.scene) : view.getByRole('button', { name: labels.newCanvas })
  await act(async () => { fireEvent.click(start) })
  expect(view.getByRole('alert').textContent).toContain(labels.workspaceError)
  expect(items).toHaveLength(0)
  await act(async () => { fireEvent.click(view.getByRole('button', { name: labels.retry })) })
  expect(createCanvas.mock.calls).toEqual([[title], [title]])
  expect(items).toHaveLength(1)
  expect(actions.ensureMainSession).toHaveBeenCalledWith(items[0]!.id, expect.any(AbortSignal))
  if (example) {
    expect(actions.addExample).toHaveBeenCalledOnce()
    expect(actions.addExample).toHaveBeenCalledWith(items[0]!.id, labels.sceneText)
  } else expect(actions.addExample).not.toHaveBeenCalled()
  expect(view.queryByRole('alert')).toBeNull()
})

it('blocks creation until restoration and reloads the mounted gallery when the main Session changes', async () => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.effect(() => locale.register('huaCanvas', { en, zh }), 'canvas test locale')
  locale.setLocale('zh')
  const first = newProjectId()
  const used = newProjectId()
  let current: typeof first | undefined
  let refresh = () => {}
  const items = [
    { id: newCanvasId(), projectId: first, title: '默认画布', createdAt: 0, updatedAt: 0 },
    { id: newCanvasId(), projectId: used, title: '北岸画布', createdAt: 0, updatedAt: 0 },
  ]
  const actions: CanvasPanelInjected = {
    onNavigate: () => vi.fn(), onReset: notify => { refresh = notify; return vi.fn() },
    restoring: () => current === undefined,
    addExample: vi.fn(), previewCanvas: async () => ({ count: 0, covers: [] }), manageCanvas: vi.fn(),
    createCanvas: vi.fn(async () => ({ id: items[1]!.id })), ensureMainSession: vi.fn(), retain: vi.fn(), saveView: vi.fn(),
    listCanvases: vi.fn(async () => ({
      views: [], items, currentProjectId: current ?? first,
      workspaces: [
        { projectId: first, title: 'default-workspace', registered: true },
        { projectId: used, title: '北岸', registered: true },
      ],
    })),
  }
  const view = render(<CanvasHome actions={actions} t={locale.bind('huaCanvas')} renderSlot={() => null}
    renderFactorySlot={() => null} SessionProvider={() => null} />)
  onTestFinished(() => { view.unmount() })
  const create = view.getByRole('button', { name: zh.newCanvas })
  fireEvent.click(create)
  expect(actions.listCanvases).not.toHaveBeenCalled()
  expect(actions.createCanvas).not.toHaveBeenCalled()
  current = used
  await act(async () => { refresh() })
  expect(view.getByText('北岸画布')).toBeTruthy()
  expect(view.queryByText('默认画布')).toBeNull()
  expect(create.hasAttribute('disabled')).toBe(false)
  current = first
  await act(async () => { refresh() })
  expect(view.getByText('默认画布')).toBeTruthy()
  expect(view.queryByText('北岸画布')).toBeNull()
})

it('shows canvases from other workspaces only while all workspaces is selected', async () => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.effect(() => locale.register('huaCanvas', { en, zh }), 'canvas test locale')
  locale.setLocale('zh')
  const currentProjectId = newProjectId()
  const other = newProjectId()
  const actions: CanvasPanelInjected = {
    onNavigate: () => vi.fn(), onReset: () => vi.fn(),
    addExample: vi.fn(), previewCanvas: vi.fn(async () => ({ count: 0, covers: [] })), manageCanvas: vi.fn(),
    createCanvas: vi.fn(), ensureMainSession: vi.fn(), retain: vi.fn(), saveView: vi.fn(),
    listCanvases: async () => ({
      views: [], currentProjectId,
      workspaces: [
        { projectId: currentProjectId, title: '甲', registered: true },
        { projectId: other, title: '乙', registered: false },
      ],
      items: [
        { id: newCanvasId(), projectId: currentProjectId, title: '分镜甲', createdAt: 0, updatedAt: 0 },
        { id: newCanvasId(), projectId: other, title: '分镜乙', createdAt: 0, updatedAt: 0 },
      ],
    }),
  }
  const view = render(<CanvasHome actions={actions} t={locale.bind('huaCanvas')} renderSlot={() => null}
    renderFactorySlot={() => null} SessionProvider={() => null} />)
  onTestFinished(() => { view.unmount() })
  await view.findByText('分镜甲')
  expect(view.queryByText('分镜乙')).toBeNull()
  fireEvent.click(view.getByRole('button', { name: /按工作区筛选 当前工作区/ }))
  fireEvent.click(await view.findByRole('menuitem', { name: zh.allWorkspaces }))
  expect(view.getByRole('button', { name: /分镜乙\s*乙/ })).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: /按工作区筛选 全部工作区/ }))
  fireEvent.click(await view.findByRole('menuitem', { name: zh.currentWorkspace }))
  expect(view.queryByText('分镜乙')).toBeNull()
})

async function canvasComposer(bound: boolean, running = false, busyEnter: 'queue' | 'steer' = 'queue') {
  Range.prototype.getBoundingClientRect = () => new DOMRect()
  onTestFinished(() => { Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect') })
  Object.defineProperty(document, 'fonts', { configurable: true, value: new EventTarget() })
  onTestFinished(() => { Reflect.deleteProperty(document, 'fonts') })
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const sessionId = SessionId('blank-canvas')
  const prompt = vi.fn<import('@deepseek-ai/dsh-api-session-controller/client').ISession['prompt']>(async () => ({ ok: true, value: { accepted: true } } as const))
  await runtime.sessions.add({ id: sessionId, snapshot: { blank: !running, running }, summary: { blank: !running, projectionValues: { agentPreset: 'hua-general' } }, session: { prompt } })
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.effect(() => locale.register('huaCanvas', { en, zh }), 'canvas test locale')
  const settings = stubConfigForm<{ busyEnter: 'queue' | 'steer' }>()
  settings.publish({ status: 'ready', value: { busyEnter } })
  runtime.ctx.provide('configForms', {
    developerTools: { enabled: { getSnapshot: () => false, subscribe: () => vi.fn() } },
    get: () => settings.scope,
  } as never)
  runtime.ctx.provide('uiWorkspace', { openSession: vi.fn() } as never)
  const id = newCanvasId()
  await runtime.root.declare({ main: { kind: 'keyed', scope: 'root' } }, ({ renderSlot }) =>
    renderSlot('main', {}, { entryKey: 'hua-canvas' }))
  await runtime.mount({ inject: [...inject], apply }, syncedConfig({ busyEnter, maxConcurrentFileUploads: 2 }))
  const actions: CanvasPanelInjected = {
    onNavigate: () => vi.fn(), onReset: () => vi.fn(),
    saveView: async () => {},
    listCanvases: async () => ({ views: [], items: [{ id, title: 'Bound', createdAt: 0, updatedAt: 0, ...(bound && { sessionId }) }] }),
    addExample: vi.fn(), previewCanvas: vi.fn(async () => ({ count: 0, covers: [] })), manageCanvas: vi.fn(),
    createCanvas: async () => ({ id }),
    ensureMainSession: async () => ({ sessionId }),
    retain: target => runtime.sessions.retain(target, { source: 'huaCanvas', facets: { conversation: true } }),
    collapseNavigation: () => vi.fn(),
  }
  runtime.ctx.effect(() => registerPane(runtime.slots), 'canvas pane')
  runtime.slots.register({
    name: 'main', key: 'hua-canvas', locale: 'huaCanvas',
    children: { 'hua.canvas.inspector': { kind: 'single', scope: 'root' }, 'hua.canvas.conversation': { kind: 'single', scope: 'session-maybe' } },
    inject: (): { actions: CanvasPanelInjected } => ({ actions }),
  }, CanvasHome)
  const nodeId = newNodeId()
  const other = newNodeId()
  runtime.slots.register({
    name: 'conversation.input.dock', id: 'hua-canvas-topic', locale: 'huaCanvas',
    inject: (): Pick<Parameters<typeof CanvasTopicDock>[0], 'registerTopic'> => ({
      registerTopic: (id, provide) => runtime.ctx.conversation.input.for(runtime.sessions.scope(id)!).registerMessageReference(provide).dispose,
    }),
  }, CanvasTopicDock)
  runtime.slots.register({ name: 'hua.canvas.surface' }, ({ onTopicChange }) => <>
    {['Original', 'Renamed', 'Other'].map(label => {
      const id = label === 'Other' ? other : nodeId
      const token = `@[${label}](node:${id})`
      return <button key={label} onClick={() => { onTopicChange?.({
        nodeId: id, reference: { label, source: 'canvasNode', ref: token, clipboardText: token },
        mentionedIn: draft => draft.includes(`(node:${id})`),
      }) }}>{label}</button>
    })}
  </>)
  runtime.slots.register({ name: 'hua.canvas.conversation' }, ({ renderFactorySlot }) => renderFactorySlot('conversation.content', {
    variant: 'embedded', phase: 'active', hero: false, onWorkspaceSelected: async () => {},
  }))
  const view = runtime.renderRoot()
  fireEvent.click(await view.findByText('Bound'))
  const editor = await vi.waitFor(() => {
    const element = view.container.querySelector('[data-composer-input]')
    if (!element) throw new Error('Waiting for composer')
    return element
  })
  expect(view.queryByRole('combobox', { name: /Assistant|助手选择/ })).toBeNull()
  const topic = () => view.queryByRole('button', { name: /Remove reference|取消引用/ })
  fireEvent.click(view.getByText('Original'))
  expect(topic()?.textContent).toContain('Original')
  fireEvent.click(topic()!)
  fireEvent.click(view.getByText('Other'))
  expect(topic()?.textContent).toContain('Other')
  fireEvent.click(view.getByText('Original'))
  expect(topic()?.textContent).toContain('Original')
  const input = runtime.ctx.conversation.input.for(runtime.sessions.scope(sessionId)!)
  return { runtime, sessionId, view, editor, topic, nodeId, prompt, input }
}

it.each([
  { state: 'idle', running: false, busyEnter: 'steer', normal: 'queue', reverse: 'queue' },
  { state: 'steering', running: true, busyEnter: 'steer', normal: 'steer', reverse: 'queue' },
  { state: 'queueing', running: true, busyEnter: 'queue', normal: 'queue', reverse: 'steer' },
  { state: 'blocked', running: false, busyEnter: 'queue', normal: null, reverse: null },
] as const)('delivers ordinary and slash drafts once with the selected mode ($state)', async ({ running, busyEnter, normal, reverse }) => {
  const { runtime, sessionId, view, editor, topic, nodeId, prompt, input } = await canvasComposer(true, running, busyEnter)
  if (!normal) act(() => { runtime.ctx.conversation.blocks.set(sessionId, { reason: 'Paused', allowDraftEditing: true }) })
  for (const referenced of [true, false]) {
    if (!referenced) fireEvent.click(topic()!)
    for (const draft of ['question', '// question', '/ question']) {
      for (const trigger of ['Enter', 'Send', 'Ctrl', 'Cmd']) {
        await act(async () => { input.setDraft(draft) })
        await act(async () => {
          if (trigger === 'Send') fireEvent.click(view.getByRole('button', { name: /^(Send( message)?|Queue message|Steer message|发送(消息)?|插话发送|排队发送)$/ }))
          else fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter', ctrlKey: trigger === 'Ctrl', metaKey: trigger === 'Cmd' })
        })
        const mode = trigger === 'Ctrl' || trigger === 'Cmd' ? reverse : normal
        if (!mode) {
          expect(prompt).not.toHaveBeenCalled()
          expect(input.state.getSnapshot().draft).toBe(draft)
          continue
        }
        await vi.waitFor(() => { expect(input.state.getSnapshot().draft).toBe('') }, { interval: 5 })
        const text = referenced ? `@[Original](node:${nodeId}) ${draft}` : draft
        expect(prompt.mock.calls.map(([content, delivery]) => [content, delivery])).toEqual([[[{ type: 'text', text }], mode]])
        prompt.mockClear()
      }
    }
  }
}, 15000)

it.each([
  { bound: true, trigger: 'Enter', dismissed: true },
  { bound: true, trigger: 'Send', dismissed: false },
  { bound: false, trigger: 'Send', dismissed: true },
  { bound: false, trigger: 'Send', dismissed: false },
])('preserves references on rename without a picker (bound=$bound, $trigger, dismissed=$dismissed)', async ({ bound, trigger, dismissed }) => {
  const { view, editor, topic, nodeId, prompt, input } = await canvasComposer(bound)
  if (trigger === 'Enter') {
    await act(async () => { input.setDraft('候选词') })
    fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter', keyCode: 229 })
    expect(input.state.getSnapshot().draft).toBe('候选词')
    expect(prompt).not.toHaveBeenCalled()
  }
  await act(async () => { input.setDraft('/unregistered question') })
  if (trigger === 'Enter') fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter' })
  else fireEvent.click(view.getByRole('button', { name: /^(Send( message)?|发送(消息)?)$/ }))
  await vi.waitFor(() => { expect(prompt).toHaveBeenCalledOnce() })
  expect(prompt.mock.calls[0]?.[0]).toEqual([{ type: 'text', text: `@[Original](node:${nodeId}) /unregistered question` }])
  await vi.waitFor(() => { expect(input.state.getSnapshot().draft).toBe('') })
  prompt.mockClear()
  const draft = dismissed ? 'Keep this draft' : `@[Original](node:${nodeId}) Keep this draft`
  await act(async () => { input.setDraft(draft) })
  if (!bound) {
    const example = await view.findByRole('button', { name: en.scene })
    fireEvent.click(example)
    await vi.waitFor(() => { expect(editor.textContent).toContain(en.scene) })
    expect(prompt).not.toHaveBeenCalled()
    await act(async () => { input.setDraft(draft) })
  }
  if (dismissed) fireEvent.click(topic()!)
  expect(topic()).toBeNull()
  fireEvent.click(view.getByText('Renamed'))
  expect(topic()).toBeNull()
  const send = view.getByRole('button', { name: /^(Send( message)?|发送(消息)?)$/ })
  expect(send).toHaveProperty('disabled', false)
  if (!bound && dismissed) {
    const pending = Promise.withResolvers<Awaited<ReturnType<typeof prompt>>>()
    prompt.mockReturnValueOnce(pending.promise)
    fireEvent.click(send)
    await vi.waitFor(() => { expect(prompt).toHaveBeenCalledOnce() })
    expect(input.canInsertReferences()).toBe(false)
    pending.reject(new Error('Offline'))
    await vi.waitFor(() => { expect(input.canInsertReferences()).toBe(true) })
    expect(input.state.getSnapshot().draft).toBe(draft)
    expect(view.container.querySelector('[data-composer-input]')).toBe(editor)
    prompt.mockClear()
  }
  if (trigger === 'Enter') fireEvent.keyDown(editor, { key: 'Enter', code: 'Enter' })
  else fireEvent.click(send)
  await vi.waitFor(() => { expect(prompt).toHaveBeenCalledOnce() })
  expect(prompt.mock.calls[0]?.[0]).toEqual([{ type: 'text', text: draft }])
})

it.each(['hua-general', 'hua-director'])('retries opening the composer and reopens a %s session without a picker', async preset => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const sessionId = SessionId('canvas-test')
  await runtime.sessions.add({ id: sessionId, summary: { projectionValues: { agentPreset: preset } }, session: {} })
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
    saveView,
    listCanvases,
    addExample: vi.fn(), previewCanvas: vi.fn(async () => ({ count: 0, covers: [] })), manageCanvas: vi.fn(),
    createCanvas: async () => ({ id }),
    ensureMainSession: ensure,
    retain: target => runtime.sessions.retain(target, { source: 'huaCanvas' }),
    collapseNavigation: () => releaseNavigation,
  }
  await runtime.root.declare({ main: { kind: 'keyed', scope: 'root' } }, ({ renderSlot }) =>
    renderSlot('main', {}, { entryKey: 'hua-canvas' }))
  runtime.ctx.effect(() => registerPane(runtime.slots), 'canvas pane')
  runtime.slots.register({
    name: 'main', key: 'hua-canvas', locale: 'huaCanvas',
    children: { 'hua.canvas.inspector': { kind: 'single', scope: 'root' }, 'hua.canvas.conversation': { kind: 'single', scope: 'session-maybe' } },
    inject: () => ({ actions }),
  }, CanvasHome)
  runtime.slots.register({ name: 'hua.canvas.conversation' }, props => <span>{props.sessionId}</span>)
  runtime.slots.register({ name: 'hua.canvas.surface' }, ({ focus }) => <span>{focus?.nodeId}</span>)
  const view = runtime.renderRoot()
  await view.findByRole('alert')
  for (const locale of [en, zh]) {
    expect(view.queryByText(locale.empty)).toBeNull()
    expect(view.queryAllByText(locale.example)).toHaveLength(0)
  }
  fireEvent.click(view.getByRole('button', { name: /Retry|重试/ }))
  fireEvent.click(await view.findByText('Storyboard'))
  const nodeId = newNodeId()
  act(() => { navigate({ canvasId: id, nodeId }) })
  await view.findByText(nodeId)
  // jsdom lays out nothing, so the one-third default resolves to the 280 px minimum.
  const handle = view.getByRole('separator', { name: /Resize conversation|调整对话宽度/ })
  fireEvent.keyDown(handle, { key: 'ArrowLeft' })
  expect(saveView).toHaveBeenLastCalledWith({ canvasId: id, mode: 'docked', width: 280 })
  fireEvent.keyDown(handle, { key: 'ArrowRight' })
  expect(saveView).toHaveBeenLastCalledWith({ canvasId: id, mode: 'docked', width: 300 })
  fireEvent.click(view.getByRole('button', { name: /Enlarge canvas|放大画布/ }))
  expect(saveView).toHaveBeenCalledWith({ canvasId: id, mode: 'canvas', width: 300 })
  fireEvent.click(view.getByRole('button', { name: /Show conversation|展开对话/ }))
  await view.findByRole('alert')
  expect(view.queryByRole('combobox')).toBeNull()
  expect(runtime.sessions.retainInfo(sessionId).getSnapshot().referenceCount).toBe(0)
  fireEvent.click(view.getByRole('button', { name: /Retry|重试/ }))
  await view.findByText(sessionId)
  expect(ensure).toHaveBeenCalledTimes(2)
  listCanvases.mockResolvedValue({ views: [], items: [{ id, title: 'Storyboard', createdAt: 0, updatedAt: 0, sessionId }] })
  expect(releaseNavigation).not.toHaveBeenCalled()
  fireEvent.click(view.getByRole('button', { name: /Your canvases|你的画布/ }))
  expect(runtime.sessions.retainInfo(sessionId).getSnapshot().referenceCount).toBe(0)
  expect(releaseNavigation).toHaveBeenCalledTimes(1)
  fireEvent.click(await view.findByText('Storyboard'))
  await view.findByText(sessionId)
  expect(view.queryByRole('combobox')).toBeNull()
  expect(ensure).toHaveBeenCalledTimes(3)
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
  let viewing: Parameters<NonNullable<CanvasPanelInjected['onViewing']>>[0] | undefined
  const actions: CanvasPanelInjected = {
    onNavigate: () => vi.fn(),
    onLocateConversation: listener => {
      locate = listener
      return () => { locate = undefined }
    },
    onViewing: listener => {
      viewing = listener
      return () => { if (viewing === listener) viewing = undefined }
    },
    onReset: () => vi.fn(),
    saveView,
    listCanvases: async () => ({
      views: [{ canvasId, width: 360, mode: 'collapsed' }],
      items: [{ id: canvasId, title: 'Storyboard', createdAt: 0, updatedAt: 0 }],
    }),
    addExample: vi.fn(), previewCanvas: vi.fn(async () => ({ count: 0, covers: [] })), manageCanvas: vi.fn(),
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
  }

  const scrollIntoView = vi.fn()
  await runtime.root.declare({ main: { kind: 'keyed', scope: 'root' } }, ({ renderSlot }) =>
    renderSlot('main', {}, { entryKey: 'hua-canvas' }))
  runtime.ctx.effect(() => registerPane(runtime.slots), 'canvas pane')
  runtime.slots.register({
    name: 'main', key: 'hua-canvas', locale: 'huaCanvas',
    children: { 'hua.canvas.inspector': { kind: 'single', scope: 'root' }, 'hua.canvas.conversation': { kind: 'single', scope: 'session-maybe' } },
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
  const nodeId = newNodeId()
  runtime.slots.register({ name: 'hua.canvas.surface' }, () => <span className="react-flow__node" data-id={nodeId}>surface</span>)
  // jsdom has no layout: every element is 10 px wide and the element under test answers the hit test.
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockReturnValue(new DOMRect(0, 0, 10, 10))
  let hit: Element | null = null
  document.elementFromPoint = () => hit
  onTestFinished(() => {
    vi.restoreAllMocks()
    Reflect.deleteProperty(document, 'elementFromPoint')
  })

  const view = runtime.renderRoot()
  fireEvent.click(await view.findByText('Storyboard'))
  expect(view.queryByText('Latest agent tool card')).toBeNull()

  const other = newNodeId()
  expect(viewing!({ canvasId, nodeId })).toBe(false)
  hit = view.getByText('surface')
  expect(viewing!({ canvasId, nodeId })).toBe(true)
  expect(viewing!({ canvasId: newCanvasId(), nodeId })).toBe(false)
  expect(viewing!({ canvasId, nodeId: other, sessionId: sourceSession })).toBe(false)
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
  hit = view.getByText('Latest agent tool card')
  expect(viewing!({ canvasId, nodeId: other, sessionId: sourceSession })).toBe(true)
  expect(viewing!({ canvasId, nodeId: other, sessionId: SessionId('elsewhere') })).toBe(false)
  hit = document.body
  expect(viewing!({ canvasId, nodeId: other, sessionId: sourceSession })).toBe(false)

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
    addExample: vi.fn(), previewCanvas: vi.fn(async () => ({ count: 0, covers: [] })), manageCanvas: vi.fn(),
    createCanvas: async () => ({ id: canvasId }),
    ensureMainSession: vi.fn(async () => ({ sessionId: sourceSession })),
    retain: target => runtime.sessions.retain(target, { source: 'huaCanvas' }),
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
  runtime.ctx.effect(() => registerPane(runtime.slots), 'canvas pane')
  runtime.slots.register({
    name: 'main', key: 'hua-canvas', locale: 'huaCanvas',
    children: { 'hua.canvas.inspector': { kind: 'single', scope: 'root' }, 'hua.canvas.conversation': { kind: 'single', scope: 'session-maybe' } },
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

it.each([true, false])('expands a collapsed conversation and inserts references through the resident editor (bound=%s)', async bound => {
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
      items: [{ id: canvasId, title: 'Reference Canvas', ...(bound && { sessionId }), createdAt: 0, updatedAt: 0 }],
    }),
    addExample: vi.fn(), previewCanvas: vi.fn(async () => ({ count: 0, covers: [] })), manageCanvas: vi.fn(),
    createCanvas: async () => ({ id: canvasId }),
    ensureMainSession,
    retain: target => runtime.sessions.retain(target, { source: 'huaCanvas' }),
  }

  await runtime.root.declare({ main: { kind: 'keyed', scope: 'root' } }, ({ renderSlot }) =>
    renderSlot('main', {}, { entryKey: 'hua-canvas' }))
  runtime.ctx.effect(() => registerPane(runtime.slots), 'canvas pane')
  runtime.slots.register({
    name: 'main', key: 'hua-canvas', locale: 'huaCanvas',
    children: { 'hua.canvas.inspector': { kind: 'single', scope: 'root' }, 'hua.canvas.conversation': { kind: 'single', scope: 'session-maybe' } },
    inject: (): { actions: CanvasPanelInjected } => ({ actions }),
  }, CanvasHome)
  runtime.slots.register({ name: 'hua.canvas.conversation' }, props => <div data-testid="conv-slot">{props.sessionId ?? 'empty'}</div>)
  runtime.slots.register({ name: 'hua.canvas.surface' }, () => <span>surface</span>)

  const view = runtime.renderRoot()
  fireEvent.click(await view.findByText('Reference Canvas'))
  await view.findByText('surface')
  const original = await view.findByTestId('conv-slot')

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
  expect(view.getByTestId('conv-slot')).toBe(original)
  expect(original.textContent).toBe(sessionId)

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

it.each(['floating', 'conversation'] as const)('opens legacy %s preferences side by side and keeps the same draft and canvas', async mode => {
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.effect(() => locale.register('huaCanvas', { en, zh }), 'canvas layout test locale')
  await runtime.sessions.add({ id: SessionId('s-layout'), session: {} })
  const canvasId = newCanvasId()
  const saveView = vi.fn(async () => {})
  const actions: CanvasPanelInjected = {
    onNavigate: () => vi.fn(),
    onReset: () => vi.fn(),
    saveView,
    listCanvases: async () => ({ views: [{ canvasId, width: 360, mode }], items: [{ id: canvasId, title: 'Demo', createdAt: 0, updatedAt: 0 }] }),
    addExample: vi.fn(), previewCanvas: vi.fn(async () => ({ count: 0, covers: [] })), manageCanvas: vi.fn(),
    createCanvas: async () => ({ id: canvasId }),
    ensureMainSession: async () => ({ sessionId: SessionId('s-layout') }),
    retain: target => runtime.sessions.retain(target, { source: 'huaCanvas' }),
  }
  await runtime.root.declare({ main: { kind: 'keyed', scope: 'root' } }, ({ renderSlot }) =>
    renderSlot('main', {}, { entryKey: 'hua-canvas' }))
  runtime.ctx.effect(() => registerPane(runtime.slots), 'canvas pane')
  runtime.slots.register({
    name: 'main', key: 'hua-canvas', locale: 'huaCanvas',
    children: { 'hua.canvas.inspector': { kind: 'single', scope: 'root' }, 'hua.canvas.conversation': { kind: 'single', scope: 'session-maybe' } },
    inject: (): { actions: CanvasPanelInjected } => ({ actions }),
  }, CanvasHome)
  runtime.slots.register({ name: 'hua.canvas.surface' }, () => <span>graph</span>)
  runtime.slots.register({ name: 'hua.canvas.conversation' }, () => <input />)
  const view = runtime.renderRoot()
  fireEvent.click(await view.findByText('Demo'))

  const workspace = view.getByRole('main')
  const graph = view.getByText('graph')
  const draft = await view.findByRole('textbox')
  fireEvent.change(draft, { target: { value: '未发草稿' } })
  const button = (name: string) => view.getByRole('button', { name })
  expect(workspace.dataset.mode).toBe('docked')
  expect(view.getByRole('separator').getAttribute('aria-valuenow')).toBe('360')
  expect(view.queryByRole('button', { name: /Float|Dock|Full screen/ })).toBeNull()
  fireEvent.click(button('Enlarge canvas'))
  expect(workspace.dataset.mode).toBe('canvas')
  expect(document.activeElement).toBe(button('Show conversation'))
  fireEvent.keyDown(workspace, { key: 'Escape' })
  expect(workspace.dataset.mode).toBe('docked')
  expect(document.activeElement).toBe(button('Enlarge canvas'))
  fireEvent.click(button('Close canvas'))
  expect(workspace.dataset.mode).toBe('closed')
  expect(document.activeElement).toBe(button('Open canvas'))
  fireEvent.click(button('Open canvas'))
  expect(workspace.dataset.mode).toBe('docked')
  expect(view.getByDisplayValue('未发草稿')).toBe(draft)
  expect(view.getByText('graph')).toBe(graph)
  expect(saveView).toHaveBeenLastCalledWith({ canvasId, width: 360, mode: 'docked' })
})
