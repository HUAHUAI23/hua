// @vitest-environment jsdom
import { Context } from '@deepseek-ai/cordis'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { act, cleanup, fireEvent, render } from '@testing-library/react'
import type { PromptFocus, PromptModulesSettingsActions } from '@hua/ui-settings-models/client'
import { afterEach, expect, it, onTestFinished, vi } from 'vitest'
import type { ComponentProps } from 'react'
import { newCanvasId, newMediaObjectId, newNodeId, newProjectId } from '@hua/ids'
import { ChainCard } from '../src/client/chain-card.tsx'
import { apply, Card } from '../src/client/index.tsx'
import { en, zh } from '../src/client/locales.ts'

afterEach(cleanup)

function fixture(language: 'en' | 'zh' = 'en') {
  const ctx = new Context()
  onTestFinished(async () => { await ctx.fiber.dispose() })
  const locale = new LocaleRuntime(ctx)
  ctx.effect(() => locale.register('huaCards', { en, zh }), 'test: canvas card dictionaries')
  locale.setLocale(language)
  const canvasId = newCanvasId()
  const id = newNodeId()
  const meta = {
    schema: 'hua.canvas.nodes-added.v1', version: 1, canvasId, seq: 1,
    nodes: [{ id, title: 'Scene', type: 'text', summary: 'Sunrise' }],
  }
  const actions = {
    canUndo: vi.fn(async () => ({ ok: true, value: 'available' })),
    undo: vi.fn(async () => ({ ok: true, value: 'undone' })),
    redo: vi.fn(async () => ({ ok: true, value: 'available' })),
    locate: vi.fn(async () => false),
    subscribe: vi.fn((_id: string, _refresh: () => void) => vi.fn()),
  }
  const props = {
    actions, callId: 'call', toolName: 'canvas_add_nodes', phase: 'result',
    block: { meta }, fallback: <span>Generic result</span>, t: locale.bind('huaCards'),
  }
  return { actions, canvasId, id, props }
}

function readCard(language: 'en' | 'zh', types: string[]) {
  const { props, canvasId } = fixture(language)
  const meta = {
    schema: 'hua.canvas.read.v1', version: 1, canvasId, seq: 1, depth: 'summary', offset: 0, limit: 50,
    totalNodes: types.length, returnedNodes: types.length,
    nodes: types.map(type => ({ id: newNodeId(), title: 'Scene', type })),
  }
  const input = { ...props, toolName: 'canvas_read', block: { meta } }
  return render(<Card {...input as ComponentProps<typeof Card>} />)
}

it.each(['en', 'zh'] as const)('labels M2 nodes in the %s canvas read card', language => {
  const view = readCard(language, ['video_generation', 'node_group', 'document_ref'])
  fireEvent.click(view.container.querySelector('summary')!)
  expect(Array.from(view.container.querySelectorAll('details > div small'), label => label.textContent)).toEqual(
    language === 'en' ? ['Video generation', 'Group', 'Document reference']
      : ['视频生成', '组', '文档引用'],
  )
})

it.each([
  ['en', 'Prompt · Model · Parameters · Media inputs · voiceId'],
  ['zh', '提示词 · 模型 · 参数 · 输入素材 · voiceId'],
] as const)('labels generation fields in the %s update card and keeps unknown field names', async (language, expected) => {
  const { props, canvasId, id } = fixture(language)
  const meta = {
    schema: 'hua.canvas.node-updated.v1', version: 1, canvasId, seq: 1, nodeId: id,
    fields: ['prompt', 'model', 'params', 'mediaSlots', 'voiceId'],
  }
  const input = { ...props, toolName: 'canvas_update_node', block: { meta } }
  const view = render(<Card {...input as ComponentProps<typeof Card>} />)
  expect(await view.findByText(expected)).toBeTruthy()
})

it.each([['en', 'crop'], ['zh', 'crop'], ['en', 'collage'], ['zh', 'collage']] as const)('opens the %s %s result without repeating the edit', async (language, field) => {
  const { actions, props, canvasId, id } = fixture(language)
  const mediaId = newMediaObjectId()
  const openMedia = vi.fn(() => true)
  const meta = {
    schema: 'hua.canvas.node-updated.v1', version: 1, canvasId, seq: 1, nodeId: id,
    fields: [field], mediaId, width: 960, height: 720, versionNumber: 2,
  }
  const input = { ...props, actions: { ...actions, openMedia }, toolName: 'canvas_update_node', block: { meta } }
  const view = render(<Card {...input as ComponentProps<typeof Card>} />)
  const copy = language === 'en' ? en : zh
  expect(await view.findByText(copy[field])).toBeTruthy()
  const preview = view.getByRole('button', { name: copy.openViewer })
  expect(preview.querySelector('img')?.getAttribute('src')).toBe(`/hua/media/${mediaId}?v=thumb&rev=1`)
  fireEvent.click(preview)
  expect(openMedia).toHaveBeenCalledWith({ source: 'card', index: 0, items: [expect.objectContaining({ kind: 'image', mediaId })] })
  expect(actions.undo).not.toHaveBeenCalled()
  fireEvent.click(await view.findByRole('button', { name: copy.undo }))
  expect(actions.undo).toHaveBeenCalledExactlyOnceWith(canvasId, 'call', 1)
})

it('falls back to the generic row when a read includes an unknown node type', () => {
  expect(readCard('en', ['text', 'unknown']).getByText('Generic result')).toBeTruthy()
})

it('returns the supplied Harness row without querying or writing for unknown metadata', () => {
  const { actions, props } = fixture()
  props.block.meta.version = 2
  const view = render(<Card {...props as ComponentProps<typeof Card>} />)
  expect(view.getByText('Generic result')).toBeTruthy()
  expect(actions.canUndo).not.toHaveBeenCalled()
  expect(actions.undo).not.toHaveBeenCalled()
})

it('marks only the live canvas update target and clears it when the call settles', () => {
  const { actions, props, id } = fixture()
  const editing = vi.fn<(key: string, nodeId?: string) => void>()
  const live = {
    ...props, actions: { ...actions, editing }, sessionId: 'session', toolName: 'canvas_update_node',
    phase: 'start', block: { args: { value: (key: string) => key === 'nodeId' ? id : undefined } },
  }
  const view = render(<Card {...live as ComponentProps<typeof Card>} />)
  expect(editing).toHaveBeenCalledWith(expect.any(String), id)
  const key = editing.mock.calls[0]![0]
  view.rerender(<Card {...{ ...live, phase: 'result', block: { isError: true } } as ComponentProps<typeof Card>} />)
  expect(editing).toHaveBeenLastCalledWith(key)
})

it('queries without writing on replay and submits only the recorded call on explicit undo', async () => {
  const { actions, canvasId, props } = fixture()
  const view = render(<Card {...props as ComponentProps<typeof Card>} />)
  const button = await view.findByRole('button', { name: en.undo })
  expect(actions.canUndo).toHaveBeenCalledWith(canvasId, 'call', 1)
  expect(actions.undo).not.toHaveBeenCalled()
  fireEvent.click(button)
  await view.findByText(en.alreadyUndone)
  expect(actions.undo).toHaveBeenCalledWith(canvasId, 'call', 1)
  expect(actions.redo).not.toHaveBeenCalled()
  fireEvent.click(view.getByRole('button', { name: en.redo }))
  expect(actions.redo).toHaveBeenCalledExactlyOnceWith(canvasId, 'call', 1)
  await view.findByRole('button', { name: en.undo })
  expect(view.queryByText(en.alreadyUndone)).toBeNull()
})

it('旧计划回执仍可直接定位逐镜节点', async () => {
  const { canvasId, props } = fixture('zh')
  const [runId, sectionNodeId, nodeId] = [newCanvasId(), newNodeId(), newNodeId()]
  const locate = vi.fn(async () => true)
  const outcome = {
    runId, status: 'succeeded', usage: { currency: 'CNY', amount: 0 }, diagnostics: [],
    candidate: { chain: 'shots_compile', graph: { items: [] } },
    receipts: [{ kind: 'plan', runId, result: {
      canvasId, seq: 2, sectionNodeId, orphanNodeIds: [],
      items: [{ identity: { shotId: 'sh_aaaa' }, nodes: [{ key: 'video', nodeId, action: 'created' }] }],
    } }],
  }
  const run = { id: runId, chain: 'shots_compile', status: 'succeeded', seq: 1, application: 'direct', progress: { completed: 1, total: 1 } }
  const card = {
    session: 'session', t: props.t,
    meta: {
      schema: 'hua.chain.read.v1', version: 1, runId, chain: 'shots_compile', status: 'succeeded', stage: 'running', application: 'direct',
      progress: { completed: 1, total: 1 }, attempt: 1, blockedShotIds: [], receiptCount: 1, diagnosticCount: 0,
    },
    actions: { locate, onReset: () => () => {}, watchChain: async function* (_session: string, _id: string, signal: AbortSignal) {
      yield { run, outcome }
      await new Promise(resolve => { signal.addEventListener('abort', resolve, { once: true }) })
    } },
  }
  const view = render(<ChainCard {...card as never as ComponentProps<typeof ChainCard>} />)
  fireEvent.click(view.getByRole('button', { name: zh.chainLive }))
  const entries = await view.findAllByRole('button', { name: new RegExp(`^${zh.locate}`) })
  expect(entries.map(entry => entry.textContent.trim())).toEqual([`${zh.locate} 镜头 1`])
  await act(async () => { fireEvent.click(entries[0]!) })
  expect(locate).toHaveBeenCalledExactlyOnceWith(canvasId, nodeId)
})

it('refreshes after a change and shows unavailable destinations without losing the card', async () => {
  const { actions, canvasId, id, props } = fixture()
  const view = render(<Card {...props as ComponentProps<typeof Card>} />)
  const button = await view.findByRole('button', { name: en.undo })
  actions.canUndo.mockResolvedValueOnce({ ok: true, value: 'superseded' })
  await act(async () => { actions.subscribe.mock.calls[0]![1]() })
  expect(button.hasAttribute('disabled')).toBe(true)
  expect(view.getByText(en.superseded)).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: 'Locate' }))
  await view.findByText(en.unavailable)
  expect(actions.locate).toHaveBeenCalledWith(canvasId, id)
  expect(view.getByText('Scene')).toBeTruthy()
  actions.locate.mockResolvedValueOnce(true)
  await act(async () => { fireEvent.click(view.getByRole('button', { name: 'Locate' })) })
  expect(view.queryByText(en.unavailable)).toBeNull()
})

it.each([
  ['history-cleared', zh.historyCleared],
  ['superseded', zh.superseded],
] as const)('explains %s without submitting an undo', async (value, reason) => {
  const { actions, props } = fixture('zh')
  actions.canUndo.mockResolvedValueOnce({ ok: true, value })
  const view = render(<Card {...props as ComponentProps<typeof Card>} />)
  await view.findByText(reason)
  const undo = view.getByRole('button', { name: zh.undo })
  expect(undo.hasAttribute('disabled')).toBe(true)
  fireEvent.click(undo)
  expect(actions.undo).not.toHaveBeenCalled()
})

it('offers redo for an undone call and rechecks authorization after a failed redo', async () => {
  const { actions, props } = fixture('zh')
  actions.canUndo.mockResolvedValueOnce({ ok: true, value: 'already-undone' })
  actions.redo.mockRejectedValueOnce(new Error('offline'))
  const view = render(<Card {...props as ComponentProps<typeof Card>} />)
  await view.findByText(zh.alreadyUndone)
  expect(actions.redo).not.toHaveBeenCalled()
  fireEvent.click(view.getByRole('button', { name: zh.redo }))
  await view.findByText(zh.undoFailed)
  fireEvent.click(view.getByRole('button', { name: zh.retry }))
  await view.findByRole('button', { name: zh.undo })
  expect(actions.redo).toHaveBeenCalledTimes(1)
  expect(actions.undo).not.toHaveBeenCalled()
})

it('keeps the latest canvas status when an earlier undo finishes late', async () => {
  const { actions, props } = fixture()
  const result = Promise.withResolvers<{ ok: boolean; value: string }>()
  actions.undo.mockReturnValueOnce(result.promise)
  const view = render(<Card {...props as ComponentProps<typeof Card>} />)
  fireEvent.click(await view.findByRole('button', { name: en.undo }))
  actions.canUndo.mockResolvedValueOnce({ ok: true, value: 'history-cleared' })
  await act(async () => { actions.subscribe.mock.calls[0]![1]() })
  await act(async () => { result.resolve({ ok: true, value: 'undone' }) })
  expect(view.getByText(en.historyCleared)).toBeTruthy()
  expect(view.queryByText(en.alreadyUndone)).toBeNull()
})

it('only opens the recorded destination after the host confirms both canvas and node', async () => {
  const { props, canvasId, id } = fixture()
  const hasNode = vi.fn()
    .mockResolvedValueOnce({ ok: false })
    .mockResolvedValueOnce({ ok: true, value: false })
    .mockRejectedValueOnce(new Error('offline'))
    .mockResolvedValueOnce({ ok: true, value: true })
  const emit = vi.fn()
  const canUndoAgentCall = vi.fn(async () => ({ ok: true, value: 'available' }))
  const undoAgentCall = vi.fn(async () => ({ ok: true, value: 'undone' }))
  const redoAgentCall = vi.fn(async () => ({ ok: true, value: 'available' }))
  const events = new Map<string, (id?: string) => void>()
  type Slot = { key: string; inject(): Pick<ComponentProps<typeof Card>, 'actions'> }
  const register = vi.fn<(slot: Slot) => void>()
  const ctx = {
    emit, on: (name: string, fn: () => void) => events.set(name, fn),
    remote: {
      $mount: async () => async () => {},
      canvas: { hasNode, canUndoAgentCall, undoAgentCall, redoAgentCall }, cardTasks: {}, chains: {},
    },
    effect: vi.fn(), slots: { inject: (_name: string, run: () => void) => { run() }, register },
  }
  const context = Object.assign(new Context(), ctx)
  await apply(Object.assign(context, {
    inject: (_names: readonly string[], run: (scope: Context) => void) => { run(context) },
  }))
  const slot = register.mock.calls.find(([entry]) => entry.key === props.toolName)![0]
  const view = render(<Card {...props as ComponentProps<typeof Card>} {...slot.inject()} />)
  const button = view.getByRole('button', { name: en.locate })
  button.focus()
  for (let attempt = 0; attempt < 3; attempt++) {
    await act(async () => { fireEvent.click(button) })
    expect(view.getByText(en.unavailable)).toBeTruthy()
    expect(emit).not.toHaveBeenCalled()
    expect(view.getByRole('button', { name: en.locate })).toBe(button)
  }
  await act(async () => { fireEvent.click(button) })
  expect(hasNode).toHaveBeenLastCalledWith({ canvasId }, id)
  expect(emit).toHaveBeenCalledExactlyOnceWith('hua/canvas/navigate', { canvasId, nodeId: id })
  expect(view.queryByText(en.unavailable)).toBeNull()
  events.get('hua/canvas/changed')!(newCanvasId())
  expect(canUndoAgentCall).toHaveBeenCalledTimes(1)
  await act(async () => { events.get('hua/canvas/changed')!(canvasId) })
  await act(async () => { events.get('connection/reset')!() })
  expect(canUndoAgentCall).toHaveBeenCalledTimes(3)
  expect(canUndoAgentCall).toHaveBeenLastCalledWith({ canvasId }, 'call', 1)
  await act(async () => { fireEvent.click(view.getByRole('button', { name: en.undo })) })
  expect(undoAgentCall).toHaveBeenCalledExactlyOnceWith({ canvasId }, 'call', 1)
  await act(async () => { fireEvent.click(view.getByRole('button', { name: en.redo })) })
  expect(redoAgentCall).toHaveBeenCalledExactlyOnceWith({ canvasId }, 'call', 1)
  view.unmount()
  events.get('connection/reset')!()
  expect(canUndoAgentCall).toHaveBeenCalledTimes(3)
})

it('reconstructs compact cards from paired Session calls and results without writes', async () => {
  const { props, actions, canvasId, id } = fixture()
  const node = { id, title: 'Sunrise', type: 'text' }
  const records = [
    ['canvas_add_nodes', { schema: 'hua.canvas.nodes-added.v1', nodes: [{ ...node, type: 'image_generation', summary: 'private prompt' }] }],
    ['canvas_update_node', { schema: 'hua.canvas.node-updated.v1', nodeId: id, fields: ['title', 'frame'] }],
    ['canvas_read', {
      schema: 'hua.canvas.read.v1', depth: 'full', offset: 0, limit: 50, totalNodes: 1,
      returnedNodes: 1, nodes: [{ ...node, type: 'image_generation', data: { prompt: 'private prompt' } }],
    }],
  ] as const
  const session = JSON.stringify(records.map(([name, meta], index) => ({
    call: { name, callId: 'call-' + String(index), arguments: JSON.stringify(name === 'canvas_update_node'
      ? { nodeId: id, patch: { nodeType: 'text', title: 'Daybreak' } } : {}) },
    result: { meta: { presentationMeta: { ...meta, canvasId, version: 1, seq: index + 1 } },
      content: [{ type: 'text', text: 'private node JSON' }] },
  })))
  let firstRender: (string | null)[] = []
  for (let replay = 0; replay < 2; replay++) {
    const view = render(<>{Array.from(JSON.parse(session) as {
      call: { name: string; callId: string; arguments: string }; result: object
    }[], ({ call, result }) => {
      const block = { ...result, args: { value: (key: string) => (JSON.parse(call.arguments) as Record<string, unknown>)[key] } }
      const input = { ...props, callId: call.callId, toolName: call.name, block }
      return <Card key={call.callId} {...input as ComponentProps<typeof Card>} />
    })}</>)
    await view.findAllByRole('button', { name: en.undo })
    const details = view.container.querySelector('details')!
    expect(details.open).toBe(false)
    expect(view.getAllByText(en.agent).map(item => item.title)).toEqual(['call-0', 'call-1', 'call-2'])
    fireEvent.click(details.querySelector('summary')!)
    expect(details.open).toBe(true)
    expect(details.querySelectorAll('button')).toHaveLength(1)
    expect(view.container.textContent).not.toContain('private')
    const summaries = Array.from(view.container.children, card => card.textContent)
    if (replay === 0) firstRender = summaries
    else expect(summaries).toEqual(firstRender)
    view.unmount()
  }
  expect(firstRender).toMatchSnapshot()
  expect(actions.canUndo).toHaveBeenCalledTimes(4)
  expect(actions.undo).not.toHaveBeenCalled()
  expect(actions.locate).not.toHaveBeenCalled()
})

function review(chain: string, application: string, details: object, running = false, receipts: object[] = [], styleBaseRev?: number) {
  const { props } = fixture()
  const runId = newCanvasId()
  const targetCanvasId = chain === 'shots_compile' ? newCanvasId() : undefined
  const scope = targetCanvasId ? { kind: 'project', id: newProjectId() } as const : { kind: 'canvas', id: newCanvasId() } as const
  const meta = {
    schema: 'hua.chain.read.v1', version: 1, runId, chain, application, stage: 'running',
    status: running ? 'running' : 'succeeded', progress: { completed: running ? 0 : 1, total: 1 },
    attempt: 1, blockedShotIds: [], diagnosticCount: 0, receiptCount: 0,
  }
  const openPrompt = vi.fn()
  const applyChain = vi.fn()
  const adjustDurations = vi.fn()
  const cancelChain = vi.fn()
  const openDocument = vi.fn()
  const locateAsset = vi.fn()
  const actions = {
    openPrompt, applyChain, adjustDurations, cancelChain, openDocument, locateAsset, onReset: () => vi.fn(),
    async *watchChain(_session: string, _id: string, signal: AbortSignal) {
      yield {
        run: { ...meta, scope, targetCanvasId, styleBaseRev, id: runId, seq: 1 },
        outcome: running ? null : {
          runId, status: 'succeeded', candidate: { chain, ...details }, receipts, diagnostics: [],
          usage: { amount: 3, currency: 'CNY' },
        },
      }
      if (!signal.aborted) await new Promise(resolve => { signal.addEventListener('abort', resolve) })
    },
  }
  const input = { ...props, sessionId: 'session', actions, toolName: chain === 'assets_extract' ? 'extract_assets' : 'chain_read', block: { args: { value: () => undefined }, meta: { presentationMeta: meta } } }
  const view = render(<Card {...input as ComponentProps<typeof Card>} />)
  fireEvent.click(view.getByText(en.chainLive))
  return { view, openPrompt, applyChain, adjustDurations, cancelChain, openDocument, locateAsset, runId, scope, targetCanvasId }
}

it.each([undefined, 'en'] as const)('edits the storyboard result in its task language (%s) on an English UI', { timeout: 30000 }, async locale => {
  const { PromptModulesSettingsSection, createPriceFocus, en: settingsEn } =
    await vi.importActual<typeof import('@hua/ui-settings-models/client')>('../../ui-settings-models/src/client/index.ts')
  const { storyboardFixture } = await vi.importActual<{
    storyboardFixture: () => Promise<{ actions: PromptModulesSettingsActions; runStoryboard: (locale?: PromptFocus['locale']) => Promise<string | undefined> }>
  }>('../../ui-settings-models/tests/prompt-fixture.client.ts')
  const { actions, runStoryboard } = await storyboardFixture()
  const focus = createPriceFocus<PromptFocus>()
  const { props } = fixture('en')
  const meta = {
    schema: 'hua.chain.read.v1', version: 1, runId: newCanvasId(), chain: 'storyboard', application: 'direct',
    stage: 'running', status: 'succeeded', progress: { completed: 1, total: 1 },
    attempt: 1, blockedShotIds: [], diagnosticCount: 0, receiptCount: 0,
  }
  const input = {
    ...props, toolName: 'write_storyboard', sessionId: 'session',
    block: { meta: { presentationMeta: meta }, args: { value: (key: string) => key === 'locale' ? locale : undefined } },
    actions: { ...props.actions, openPrompt: (ability: PromptFocus['ability'], language: PromptFocus['locale']) => {
      focus.request({ ability, locale: language })
    } },
  }
  const card = render(<Card {...input as ComponentProps<typeof Card>} />)
  fireEvent.click(card.getByRole('button', { name: en.editPrompts }))
  const editor = render(<PromptModulesSettingsSection actions={actions} locale="en" t={key => settingsEn[key]} focus={focus} />)
  const marker = 'Keep the old brass key in frame.'
  fireEvent.change((await editor.findAllByLabelText(/^Module content/))[0]!, { target: { value: marker } })
  await editor.findByText(settingsEn.packMine, {}, { timeout: 5000 })
  const active = (await actions.catalog()).packages.find(pack => pack.active)!
  for (const lang of ['zh-Hans', 'en'] as const) {
    const view = await actions.readPackage(active.id, 'writing.storyboard', lang)
    expect(view.modules.some(row => row.content === marker)).toBe(lang === (locale ?? 'zh-Hans'))
  }
  expect(await runStoryboard(locale)).toContain(marker)
})

it('opens the prompt editor for the capability recorded on the result', async () => {
  const { view, openPrompt } = review('storyboard', 'direct', { content: 'scene', basisRefs: [], shots: [] })
  expect(await view.findByText(en.writeStoryboard)).toBeTruthy()
  fireEvent.click(view.getByRole('button', { name: en.editPrompts }))
  expect(openPrompt).toHaveBeenCalledWith('storyboard', 'zh-Hans')
})

it.each([
  ['review', 'none', { shots: [{ shotId: 's01', evidence: 'rain', deviations: ['sun'], suggestions: [], unknowns: [] }] }],
  ['screenplay', 'playbook', { content: 'rain', basisRefs: [] }],
] as const)('keeps %s outside direct confirmation', async (chain, mode, details) => {
  const { view, applyChain } = review(chain, mode, details)
  expect(await view.findByText(/rain/)).toBeTruthy()
  expect(view.getByRole('button').textContent).toBe(en.editPrompts)
  expect(applyChain).not.toHaveBeenCalled()
})

it.each([false, true])('adjusts the reloaded plan in one step and checks remaining blockers (%s)', async blocked => {
  const plan = (adjusted: boolean) => ({ graph: { items: [2, 3, 6].map((before, index) => ({
    identity: { shotId: 's0' + String(index + 1), documentId: 'doc' },
    nodes: [{ nodeType: 'video_generation', title: 'Harbor' }],
    report: {
      mode: ['text_to_video', 'first_frame', 'first_last_frame'][index],
      issues: blocked && index === 2 ? [{ code: 'missing_first_frame_model', severity: 'error' }] : [],
      blockedRefs: [], durationSeconds: Math.max(before, 4), availableDurationSeconds: [4, 6, 8],
      adjustments: adjusted || before >= 4 ? [] : [{ code: 'duration_clamped', before, after: 4 }],
    },
  })) } })
  const { view, applyChain, adjustDurations, runId } = review('shots_compile', 'direct', plan(false))
  const insert = await view.findByText(en.chainInsert)
  expect(insert.matches(':disabled')).toBe(true)
  for (const [index, n] of [2, 3, 6].entries()) {
    expect(view.getByText('Shot ' + String(index + 1) + ' · Harbor').closest('article')?.textContent).toContain(`Requested ${n} s · Available 4, 6, 8 s`)
  }
  const text = view.container.textContent
  for (const label of [en.shotTextVideo, en.shotFirstVideo, en.shotBothVideo, en.shotAdjust]) expect(text).toContain(label)
  expect(text?.includes(en.shotFrame)).toBe(blocked)
  expect(text).not.toMatch(/s0[123]|text_to_video|first_frame|first_last_frame|missing_first_frame_model|Blocked/)
  expect(text).not.toContain(runId)
  expect(view.getAllByText(/Nearest 4 s/)).toHaveLength(2)
  adjustDurations.mockResolvedValue({
    run: { id: runId, seq: 2, application: 'direct', chain: 'shots_compile', status: 'succeeded', progress: { completed: 3, total: 3 } },
    outcome: { runId, status: 'succeeded', candidate: { chain: 'shots_compile', ...plan(true) }, receipts: [], diagnostics: [], usage: { amount: 0, currency: 'CNY' } },
  })
  await act(async () => { fireEvent.click(view.getByText(en.adjustDurations)) })
  expect(adjustDurations).toHaveBeenCalledExactlyOnceWith('session', runId)
  expect(view.queryByText(en.adjustDurations)).toBeNull()
  expect(view.getAllByText(/Requested 4 s/)).toHaveLength(2)
  expect(view.getByText(/Requested 6 s/)).toBeTruthy()
  expect(applyChain).not.toHaveBeenCalled()
  expect(insert.matches(':disabled')).toBe(blocked)
  await act(async () => { fireEvent.click(insert) })
  expect(applyChain).toHaveBeenCalledTimes(blocked ? 0 : 1)
})

it('disables the entire graph and locates a blocked reference and source document', async () => {
  const { view, applyChain, locateAsset, openDocument, scope, targetCanvasId } = review('shots_compile', 'direct', {
    graph: { items: [{ identity: { shotId: 's02', documentId: 'doc' }, nodes: [], report: {
      issues: [], blockedRefs: [{ refKey: 'char_lin', reason: 'reference_without_image' }],
      adjustments: [{ code: 'duration_clamped', before: 7, after: 8 }],
    } }] },
  })
  const insert = await view.findByText(en.chainInsert)
  expect(insert.hasAttribute('disabled')).toBe(true)
  fireEvent.click(insert)
  expect(applyChain).not.toHaveBeenCalled()
  expect(view.getByText(/7 → 8/)).toBeTruthy()
  expect(view.container.textContent).toContain(en.shotImage)
  expect(view.container.textContent).not.toMatch(/char_lin|reference_without_image|duration_clamped|Duration needs adjustment/)
  await act(async () => { fireEvent.click(view.getByText(en.openAssetBoard)) })
  expect(locateAsset).toHaveBeenCalledWith({ scope, ref: 'char_lin' })
  await act(async () => { fireEvent.click(view.getByText('Shot 1')) })
  expect(openDocument).toHaveBeenCalledWith('doc', undefined, { sessionId: 'session', canvasId: targetCanvasId })
})

it('requires a separate click to confirm a direct candidate', async () => {
  const { view, applyChain, runId } = review('screenplay', 'direct', { content: 'rain', basisRefs: [] })
  const button = await view.findByText(en.chainApply)
  expect(applyChain).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(button) })
  expect(applyChain).toHaveBeenCalledWith('session', runId, { kind: 'all' })
  expect(button.hasAttribute('disabled')).toBe(true)
})

it('allows explicit cancellation but no confirmation during generation', async () => {
  const { view, cancelChain, runId } = review('screenplay', 'direct', {}, true)
  const button = await view.findByText(en.cancelTask)
  expect(view.queryByText(en.chainApply)).toBeNull()
  await act(async () => { fireEvent.click(button) })
  expect(cancelChain).toHaveBeenCalledWith('session', runId)
})

it('locates a report entry without offering a write action', async () => {
  const shots = ['s01', 's02'].map(shotId => ({ shotId, evidence: 'rain', deviations: [], suggestions: [], unknowns: [] }))
  const { view } = review('review', 'none', { shots })
  fireEvent.change(await view.findByRole('combobox'), { target: { value: '1' } })
  expect(view.queryByText(/Shot 1 · rain/)).toBeNull()
  expect(view.getByText('Shot 2 · rain')).toBeTruthy()
  expect(view.getByRole('button').textContent).toBe(en.editPrompts)
})

it('shows the current mode and duration range and keeps a stale plan visible', async () => {
  const { view, adjustDurations } = review('shots_compile', 'direct', {
    graph: { items: [{ identity: { shotId: 'sh_dock', documentId: 'doc' },
      nodes: [{ nodeType: 'video_generation', title: 'sh_dock' }],
      report: {
        mode: 'reference_images', durationSeconds: 4, availableDurationSeconds: [6, 5, 4, 4],
        issues: [], blockedRefs: [], adjustments: [
          { code: 'mode_fallback', before: 'first_frame', after: 'reference_images' },
          { code: 'duration_clamped', before: 2, after: 4 },
        ],
      } }] },
  })
  adjustDurations.mockRejectedValue(new Error('HUA_CHAIN_STALE_INPUT'))
  const adjust = await view.findByText(en.adjustDurations)
  expect(view.getByText('Shot 1')).toBeTruthy()
  expect(view.getByText(/Available 4–6 s/)).toBeTruthy()
  expect(view.getByText(en.shotFirstVideo + ' → ' + en.shotRefVideo)).toBeTruthy()
  await act(async () => { fireEvent.click(adjust) })
  expect(view.getByRole('alert').textContent).toBe(en.shotStale)
  expect(adjust.matches(':disabled')).toBe(true)
  expect(view.container.textContent).not.toMatch(/sh_dock|mode_fallback|reference_images|first_frame|HUA_CHAIN/)
})

it('shows the insertion action for a graph with no blocking diagnostics', async () => {
  const { view, applyChain, runId } = review('shots_compile', 'direct', {
    graph: { items: [{ identity: { shotId: 's01', documentId: 'doc' }, nodes: [],
      report: { issues: [], blockedRefs: [], adjustments: [] } }] },
  })
  const insert = await view.findByText(en.chainInsert)
  await act(async () => { fireEvent.click(insert) })
  expect(applyChain).toHaveBeenCalledWith('session', runId, { kind: 'all' })
})

it('locates an applied asset by scope, reference and receipt identity', async () => {
  const receipt = { kind: 'asset', refKey: 'char_lin', assetId: 'lin', itemId: 'item' }
  const { view, locateAsset, scope } = review('assets_extract', 'direct', { items: [] }, false, [receipt])
  const target = await view.findByText(en.openAssetBoard)
  await act(async () => { fireEvent.click(target) })
  expect(locateAsset).toHaveBeenCalledWith({ scope, ref: 'char_lin', assetId: 'lin' })
})

it('shows description-only and variant-only changes before confirming an asset', async () => {
  const base = { name: 'Lin', type: 'character' }
  const items = [
    { ...base, id: 'one', description: 'Red scarf' },
    { ...base, id: 'two', variants: [{ stateKey: 'winter', title: 'Snow coat' }] },
    { ...base, createOnly: true, name: 'Mei' },
  ].map((input, i) => ({ input, evidence: 'script', itemId: String(i) }))
  const { view, applyChain } = review('assets_extract', 'direct', { items })
  expect(await view.findAllByText('Update · Character · Lin')).toHaveLength(2)
  expect(view.getByText(/Red scarf/)).toBeTruthy()
  expect(view.getByText(/winter · Snow coat/)).toBeTruthy()
  expect(view.getByText('Create · Character · Mei')).toBeTruthy()
  expect(applyChain).not.toHaveBeenCalled()
  await act(async () => { fireEvent.click(view.getAllByText(en.chainApply)[1]!) })
  expect(applyChain).toHaveBeenCalledWith('session', expect.any(String), { kind: 'asset', itemId: '1' })
})

it('previews both prompt pairs and cleared exclusions for a style revision', async () => {
  const profile = {
    summary: 'Ink', image: { prompt: 'Matte', negativePrompt: 'Gloss' },
    video: { prompt: 'Still' }, referenceNotes: ['Palette'],
  }
  const { view, applyChain } = review('style', 'direct', { profile }, false, [], 3)
  expect(await view.findByText('Update · v3')).toBeTruthy()
  for (const value of ['Matte', 'Gloss', 'Still', 'Palette']) expect(view.getByText(new RegExp(value))).toBeTruthy()
  expect(view.getByText(en.chainNegativeVideo).parentElement?.textContent).toContain(en.chainEmpty)
  expect(applyChain).not.toHaveBeenCalled()
})

it.each([
  ['watch', 'observations', 'matches', 'differences', en.chainMatches, en.chainDifferences],
  ['review', 'shots', 'deviations', 'suggestions', en.chainDeviations, en.chainSuggestions],
] as const)('keeps identical %s conclusions distinct when locating entries', async (chain, list, first, second, a, b) => {
  const entries = [0, 1].map(i => ({
    shotId: String(i), evidence: 'source', mediaId: 'video', fromMs: i, toMs: i + 1, observation: 'frame',
    [first]: i === 0 ? ['rain'] : [], [second]: i === 1 ? ['rain'] : [], unknowns: ['light'],
  }))
  const { view } = review(chain, 'none', { [list]: entries })
  const select = await view.findByRole('combobox')
  fireEvent.change(select, { target: { value: '0' } })
  expect(view.getByText(a).parentElement?.textContent).toContain('rain')
  expect(view.queryByText(b)).toBeNull()
  fireEvent.change(select, { target: { value: '1' } })
  expect(view.getByText(b).parentElement?.textContent).toContain('rain')
  expect(view.queryByText(a)).toBeNull()
  expect(view.getByText(en.chainUnknowns).parentElement?.textContent).toContain('light')
  expect(view.getByRole('button').textContent).toBe(en.editPrompts)
})

it.each([
  ['chain_run', 'HUA_CHAIN_ESTIMATE_UNAVAILABLE', 'Error: 缺少模型价格，无法估价。（模型：hua-1/vendor/model）'],
  ['playbook_run', 'HUA_PLY_APPROVAL_REQUIRED', 'Error: invalid arguments: 缺少模型价格，无法估价。（模型：hua-1/vendor/model）'],
])('keeps the generic %s row and links an unpriced model to its price settings', (toolName, code, text) => {
  const { props, actions } = fixture()
  const openModelPrice = vi.fn()
  const input = {
    ...props, toolName, actions: { ...actions, openModelPrice },
    block: { isError: true, error: { name: 'ChainToolInputError', code }, content: [{ type: 'text', text }] },
  }
  const view = render(<Card {...input as unknown as ComponentProps<typeof Card>} />)
  expect(view.getByText('Generic result')).toBeTruthy()
  expect(view.getByText(en.priceMissing.replace('{model}', 'vendor/model'))).toBeTruthy()
  fireEvent.click(view.getByText(en.priceSettings))
  expect(openModelPrice).toHaveBeenCalledWith('hua-1/vendor/model')
})

it('adds no price link to other chain failures', () => {
  const { props } = fixture()
  const input = {
    ...props, toolName: 'chain_run', block: {
      isError: true, error: { name: 'ChainToolInputError', code: 'HUA_CHAIN_ESTIMATE_UNAVAILABLE' },
      content: [{ type: 'text', text: 'Error: 无法确认本次运行费用。（模型：local/model）' }],
    },
  }
  const view = render(<Card {...input as unknown as ComponentProps<typeof Card>} />)
  expect(view.getByText('Generic result')).toBeTruthy()
  expect(view.queryByText(en.priceSettings)).toBeNull()
})

it.each(['en', 'zh'] as const)('拆分结果按顺序打开不同画布的同名节点，提示遗漏和打开失败 %s', async language => {
  const { props, canvasId, id, actions } = fixture(language)
  const other = newCanvasId()
  const otherNode = newNodeId()
  const meta = {
    schema: 'hua.canvas.split.v1', version: 1, status: 'created',
    canvases: [{ canvasId, nodeId: id, title: '雨夜' }, { canvasId: other, nodeId: otherNode, title: '雨夜' }],
    gaps: [{ start: 1, end: 5, characters: 4 }],
  }
  const input = { ...props, toolName: 'split_text_to_canvases', block: { meta } }
  const view = render(<Card {...input as ComponentProps<typeof Card>} />)
  const buttons = view.getAllByRole('button')
  expect(buttons).toHaveLength(2)
  expect(view.getByText(/Skipped characters|未复制/u).textContent).toContain('4')
  await act(async () => { fireEvent.click(buttons[1]!) })
  expect(actions.locate).toHaveBeenCalledExactlyOnceWith(other, otherNode, true)
  expect(view.getByRole('status').textContent).toBe(language === 'zh' ? zh.unavailable : en.unavailable)
  actions.locate.mockResolvedValueOnce(true)
  await act(async () => { fireEvent.click(buttons[0]!) })
  expect(actions.locate).toHaveBeenLastCalledWith(canvasId, id, true)
  expect(view.queryByRole('status')).toBeNull()
})

it.each(['en', 'zh'] as const)('重复拆分只提供可用操作，缺失节点不显示定位按钮 %s', language => {
  const { props, canvasId, id } = fixture(language)
  const messages = language === 'zh' ? zh : en
  const meta = {
    schema: 'hua.canvas.split.v1', version: 1, status: 'existing', gaps: [],
    canvases: [{ canvasId, nodeId: id, title: '雾港' }],
  }
  const input = { ...props, toolName: 'split_text_to_canvases', block: { meta } }
  const view = render(<Card {...input as ComponentProps<typeof Card>} />)
  expect(view.getByText(messages.splitChoose)).toBeTruthy()
  const changed = { ...input, block: { meta: { ...meta, copyOnly: true,
    canvases: [...meta.canvases, { canvasId: newCanvasId(), title: '回信' }],
  } } }
  view.rerender(<Card {...changed as ComponentProps<typeof Card>} />)
  expect(view.queryByText(messages.splitChoose)).toBeNull()
  expect(view.getByText(messages.splitCopyOnly)).toBeTruthy()
  expect(view.getByText(messages.splitMissing)).toBeTruthy()
  expect(view.getAllByRole('button')).toHaveLength(1)
})
