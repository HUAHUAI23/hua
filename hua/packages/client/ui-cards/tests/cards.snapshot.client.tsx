// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { act, fireEvent, waitFor, within } from '@testing-library/react'
import { expect, it, onTestFinished, vi } from 'vitest'
import { parseSessionLog } from '@deepseek-ai/dsh-llm-replay'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { SlotTestRuntime, stubConfigForm, syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import * as approvalUi from '@deepseek-ai/dsh-client-ui-approval/client'
import * as menus from '@deepseek-ai/dsh-client-ui-context-menu/client'
import * as conversation from '@deepseek-ai/dsh-client-ui-conversation/client'
import * as chat from '@deepseek-ai/dsh-client-ui-chat/client'
import * as tool from '@deepseek-ai/dsh-client-ui-tool/client'
import * as workbench from '@hua/ui-playbooks/client'
import type { CanvasId } from '@hua/ids'
import type {
  CardAssetSnapshot,
  CardAssetTarget,
  CardDocumentSnapshot,
  CardFlowRunSnapshot,
  CardFlowRunTarget,
  CardTaskSnapshot,
  CardTaskTarget,
} from '../src/types.ts'
import * as cards from '../src/client/index.tsx'

Element.prototype.scrollIntoView = vi.fn() // jsdom 不实现滚动

function Root({ renderSlot }: PropsRenderSlots<'main'>) {
  return <>{renderSlot('main', {}, { entryKey: 'conversation' })}</>
}

function WritingRoot({ renderSlot }: PropsRenderSlots<'main'>) {
  return <>
    {renderSlot('main', {}, { entryKey: 'conversation' })}
    {renderSlot('main', {}, { entryKey: workbench.PLAYBOOKS_PANEL_ID })}
  </>
}

function stubDomApis() {
  const fonts = Object.getOwnPropertyDescriptor(document, 'fonts')
  vi.stubGlobal('ResizeObserver', class {
    observe() {}
    unobserve() {}
    disconnect() {}
  })
  Object.defineProperty(document, 'fonts', { configurable: true, value: new EventTarget() })
  onTestFinished(() => {
    vi.unstubAllGlobals()
    if (fonts) Object.defineProperty(document, 'fonts', fonts)
    else Reflect.deleteProperty(document, 'fonts')
  })
}

async function mountReplay(
  fixtureFile: string,
  sessionName: string,
  namespaces: Readonly<Record<string, object>>,
  withWorkbench = false,
) {
  const log = readFileSync(join(import.meta.dirname, fixtureFile), 'utf8')
  const events = parseSessionLog(log)
  const id = SessionId(sessionName)
  const runtime = await SlotTestRuntime.create()
  const { ctx, sessions } = runtime
  runtime.remote.provideNamespaces({
    storyAssets: {},
    session: {},
    desktopFiles: {},
    chains: {},
    ...(withWorkbench ? {
      knowledge: {},
      compose: {},
      composeAudio: {},
      writingContext: { follow: async function* (_session: SessionId, _focus: object, signal: AbortSignal) {
        yield true
        if (!signal.aborted) await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
      } },
    } : {}),
    ...namespaces,
  })
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  ctx.provide('configForms', { developerTools: { enabled: createSnapshotStore(true) }, get: () => stubConfigForm().scope })
  ctx.provide('connection', { state: createSnapshotStore('connected') })
  ctx.provide('fileDrag', { read: () => undefined })
  ctx.provide('sidebarRight', { openResource: vi.fn() })
  ctx.provide('uiWorkspace', { openSession: vi.fn(), openWorkspace: vi.fn() })
  ctx.provide('shortcuts', { catalog: createSnapshotStore([]) })
  await runtime.mount(menus, syncedConfig({ resolutionTimeoutMs: 1000 }))
  await sessions.add({
    id, summary: { title: 'Canvas', displayTitle: 'Canvas', cwd: '/w' },
    events: events.map(event => ({ type: 'event', event })),
  })
  await sessions.retainFor(ctx, id, { source: 'mainView', facets: { conversation: true } }).ready
  if (withWorkbench) {
    ctx.on('hua/workspace/wait-for-session', async () => {})
    ctx.provide('layout', { selectPanel: vi.fn() } as never)
    await runtime.root.declare({
      main: { kind: 'keyed', scope: 'root' },
      'sidebar.panellist': { kind: 'list', scope: 'root' },
    }, WritingRoot)
  } else {
    await runtime.root.declare({ main: { kind: 'keyed', scope: 'root' } }, Root)
  }
  await runtime.mount(conversation, syncedConfig({ busyEnter: 'queue', maxConcurrentFileUploads: 2 }))
  await runtime.mount(chat)
  await runtime.mount(tool)
  let approvalListener: ((this: unknown, req: Record<string, unknown>, next: () => Promise<string>) => Promise<string>) | undefined
  const origOn = runtime.remote.$on.bind(runtime.remote)
  vi.spyOn(runtime.remote, '$on').mockImplementation((event, listener) => {
    if (event === 'approval/request') {
      approvalListener = listener as typeof approvalListener
    }
    return origOn(event, listener)
  })
  await runtime.mount(approvalUi)
  vi.spyOn(runtime.remote, '$mount').mockResolvedValue(async () => {})
  await runtime.mount(cards)
  if (withWorkbench) {
    await runtime.mount(workbench)
    expect(runtime.slots.entries('main').map(entry => entry.options.key)).toContain(workbench.PLAYBOOKS_PANEL_ID)
  }
  return { runtime, view: runtime.renderRoot(), approvalListener }
}

it('replays recorded canvas calls through chat and keyed tool views without edits', async () => {
  stubDomApis()
  const canUndoAgentCall = vi.fn(async (_target: unknown, callId: string) =>
    ({ ok: true, value: callId === 'rename-scene' ? 'already-undone' : 'history-cleared' }))
  const write = vi.fn()
  const { runtime, view } = await mountReplay('session.v4.jsonl', 'canvas-cards', {
    canvas: { canUndoAgentCall, undoAgentCall: write, redoAgentCall: write, apply: write },
    cardTasks: { get: vi.fn(async () => ({ ok: true, value: null })), retry: write },
    genTasks: { create: write },
    mediaDerive: write,
  })
  onTestFinished(() => runtime.dispose())
  const rows = view.getAllByText('Agent', { selector: 'small[title]' })
  expect(rows.map(row => row.title)).toEqual(['add-scene', 'rename-scene', 'read-scene'])
  expect(rows[2]?.closest('details')?.open).toBe(false)
  await view.findByText('Undo history was cleared on restart.')
  await view.findByText('Redo', { selector: 'button' })
  expect(rows.map(row => row.closest('section, details')?.textContent)).toMatchInlineSnapshot(`
    [
      "Nodes added · 2AgentSunriseTextLocateCatImage generationLocateUndo history was cleared on restart.Undo this change",
      "Node updatedAgentDaybreakTitleLocateAlready undone.Redo",
      "AgentCanvas read · 2 nodesDaybreakTextLocate",
    ]
  `)
  expect(canUndoAgentCall.mock.calls).toEqual([
    [{ canvasId: '01a280f2-fc39-758c-886e-10acc0ae2fb5' }, 'add-scene', 1],
    [{ canvasId: '01a280f2-fc39-758c-886e-10acc0ae2fb5' }, 'rename-scene', 2],
  ])
  expect(view.container.textContent).not.toContain('private prompt')
  expect(write).not.toHaveBeenCalled()
})

it('replays a recorded composition result without task or model services', async () => {
  stubDomApis()
  const write = vi.fn()
  const getTask = vi.fn()
  const watchTask = vi.fn()
  const { runtime, view } = await mountReplay('compose.session.v4.jsonl', 'compose-card', {
    canvas: { canUndoAgentCall: write, undoAgentCall: write, redoAgentCall: write, apply: write },
    cardTasks: { get: getTask, retry: write, cancel: write, watch: watchTask },
    genTasks: { create: write },
    mediaDerive: write,
  })
  onTestFinished(() => runtime.dispose())
  const open = vi.fn()
  runtime.ctx.provide('huaMedia', { open, close: vi.fn(), isOpen: () => false })
  const card = await view.findByText('Final cut · Ready')
  expect(open).not.toHaveBeenCalled()
  fireEvent.click(view.getByText('Preview final cut'))
  expect(open).toHaveBeenCalledWith({ source: 'card', items: [{ kind: 'video', mediaId: '018f2f4e-7a50-7cc0-8a12-0d8d4ef0b103' }] })
  const submitted = (await view.findByText('Final cut · Queued')).closest('section')
  expect(submitted?.textContent).toContain('2 shots · 1920x1080')
  expect(submitted?.textContent).toContain('Checking · 0/1 · 8.0s')
  expect(submitted?.textContent).not.toContain('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b102')
  const failure = (await view.findByText('Final cut · Failed')).closest('section')
  expect(failure?.textContent).toContain('HUA_COMPOSE_RENDER_FAILED · Transcoding · Item 0')
  expect(await view.findByText('Final cut · Cancelled')).toBeTruthy()
  expect(card.closest('section')?.textContent).not.toContain('018f2f4e-7a50-7cc0-8a12-0d8d4ef0b103')
  expect(getTask).not.toHaveBeenCalled()
  expect(watchTask).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it('replays paused BYOK cards with stage-specific actions and a local cancellation warning', async () => {
  stubDomApis()
  const write = vi.fn()
  const stages = ['queued', 'submitting', 'running', 'cancelled'] as const
  const get = async ({ taskId }: CardTaskTarget) => {
    const status = stages[Number(taskId.slice(-1)) - 1]
    if (!status) return { ok: true, value: null }
    const value: CardTaskSnapshot = {
      taskId, source: 'byok', status, statusVersion: 10, media: [],
      ...(status === 'cancelled'
        ? { errorCode: 'HUA_TASK_CANCELLED', localCancellation: true as const }
        : { modelDisplay: { revision: 1, unavailable: true } }),
    }
    return { ok: true, value }
  }
  const { runtime, view } = await mountReplay('generate-image.session.v4.jsonl', 'paused-byok', {
    canvas: { apply: write }, genTasks: { create: write },
    cardTasks: { get, retry: write, cancel: write, watch: async function* (_target: CardTaskTarget, signal: AbortSignal) {
      if (!signal.aborted) await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
    } },
  })
  onTestFinished(() => runtime.dispose())
  await waitFor(() => {
    const card = (status: string) => view.container.querySelector(`[data-task-status="${status}"]`)
    expect(card('queued')?.textContent).toContain('has not been sent')
    expect(card('submitting')?.textContent).toContain('Do not resubmit')
    expect(card('submitting')?.querySelector('footer button')).toBeNull()
    expect(card('running')?.textContent).toContain('Stop tracking')
    expect(card('cancelled')?.textContent).toContain('Local tracking stopped')
  })
  expect(write).not.toHaveBeenCalled()
})

it('replays cloud phases and account pauses on recorded image cards without submitting or downloading', async () => {
  stubDomApis()
  const write = vi.fn()
  const scenarios = [
    ['queued', 'queued', undefined, 'Queued'],
    ['running', 'running', undefined, 'Generating'],
    ['running', 'cancel_pending', undefined, 'Cancelling'],
    ['running', 'reconciling', undefined, 'Checking charges'],
    ['downloading', 'downloading', undefined, 'Retrieving result'],
    ['failed', 'expired', undefined, 'Result expired'],
    ['failed', 'download_failed', undefined, 'Retry retrieval'],
    ['running', 'running', 'offline', 'Offline. Reconnect'],
    ['downloading', 'downloading', 'signed_out', 'Signed out.'],
    ['failed', 'download_failed', 'account_mismatch', 'Account changed.'],
    ['failed', 'failed', 'account_mismatch', 'Account changed.'],
    ['unknown', 'unknown', 'signed_out', 'Signed out.'],
    ['running', 'running', 'plugin', 'Turn the model plugin back on to check its status'],
    ['downloading', 'downloading', 'plugin', 'Turn the model plugin back on to resume the download'],
  ] as const
  for (let offset = 0; offset < scenarios.length; offset += 4) {
    const batch = scenarios.slice(offset, offset + 4)
    const get = async ({ taskId }: CardTaskTarget) => {
      const scenario = batch[Number(taskId.slice(-1)) - 1]
      if (!scenario) return { ok: true, value: null }
      const [status, phase, pause] = scenario
      const value: CardTaskSnapshot = {
        taskId, source: 'cloud', status, statusVersion: 10, media: [],
        cloudDisplay: { phase, revision: 1, ...(pause && pause !== 'plugin' && { pause }) },
        ...(pause === 'plugin' && { modelDisplay: { revision: 1, unavailable: true } }),
        ...((phase === 'expired' || phase === 'download_failed') && { errorCode: phase === 'expired' ? 'HUA_TASK_RESULT_EXPIRED' : 'HUA_TASK_DOWNLOAD_FAILED' }),
      }
      return { ok: true, value }
    }
    const { runtime, view } = await mountReplay('generate-image.session.v4.jsonl', `cloud-cards-${offset}`, {
      canvas: { apply: write }, cardTasks: { get, retry: write, cancel: write, watch: async function* (_target: CardTaskTarget, signal: AbortSignal) {
        if (!signal.aborted) await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
      } },
      genTasks: { create: write },
    })
    onTestFinished(() => runtime.dispose())
    await waitFor(() => {
      for (const [index, [, , pause, text]] of batch.entries()) {
        const card = view.container.querySelector(`[data-task-id$="000${index + 1}"]`)
        expect(card?.textContent).toContain(text)
        if (pause === 'plugin') {
          expect(card?.textContent).toContain('Paused')
          expect(card?.textContent).not.toContain('Check progress in the task queue')
        }
        expect(card?.textContent).not.toMatch(/HUA_|01a28100|https?:/)
      }
    })
  }
  expect(write).not.toHaveBeenCalled()
})

it('cold-recovers generate_image cards from Session events and ctx.remote without writes', async () => {
  stubDomApis()
  const mediaId = '01a28100-0000-7000-8000-000000000099'
  const snapshots: Record<string, CardTaskSnapshot> = {
    '01a28100-0000-7000-8000-000000000001': {
      taskId: '01a28100-0000-7000-8000-000000000001' as CardTaskSnapshot['taskId'],
      status: 'running',
      statusVersion: 2,
      source: 'byok',
      media: [],
    },
    '01a28100-0000-7000-8000-000000000002': {
      taskId: '01a28100-0000-7000-8000-000000000002' as CardTaskSnapshot['taskId'],
      status: 'succeeded',
      statusVersion: 4,
      source: 'cloud',
      media: [{
        id: mediaId as CardTaskSnapshot['media'][number]['id'],
        thumbUrl: `/hua/media/${mediaId}?v=thumb&rev=1`,
        fullUrl: `/hua/media/${mediaId}`,
      }],
    },
    '01a28100-0000-7000-8000-000000000003': {
      taskId: '01a28100-0000-7000-8000-000000000003' as CardTaskSnapshot['taskId'],
      status: 'failed',
      statusVersion: 3,
      errorCode: 'HUA_TASK_DOWNLOAD_FAILED',
      source: 'byok',
      media: [],
    },
    '01a28100-0000-7000-8000-000000000004': {
      taskId: '01a28100-0000-7000-8000-000000000004' as CardTaskSnapshot['taskId'],
      status: 'unknown',
      statusVersion: 2,
      source: 'byok',
      media: [],
    },
  }
  const write = vi.fn()
  const getTask = vi.fn(async (target: CardTaskTarget) => ({
    ok: true,
    value: snapshots[target.taskId] ?? null,
  }))
  const watchTask = vi.fn(async function* (_target: CardTaskTarget, signal: AbortSignal) {
    if (signal.aborted) return
    await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
  })

  let firstTexts: (string | null)[] = []
  for (let boot = 0; boot < 2; boot++) {
    const { runtime, view } = await mountReplay('generate-image.session.v4.jsonl', `gen-cards-${boot}`, {
      canvas: { canUndoAgentCall: write, undoAgentCall: write, redoAgentCall: write, apply: write },
      cardTasks: { get: getTask, retry: write, watch: watchTask },
      genTasks: { create: write },
      mediaDerive: write,
    })
    await view.findByText('Could not download the generated image. You can retry.')
    await view.findByText('Image generation · Completed')
    const cardsRendered = Array.from(view.container.querySelectorAll('section[data-task-id]'))
    expect(cardsRendered).toHaveLength(4)
    expect(cardsRendered.map(el => el.getAttribute('data-task-status'))).toEqual([
      'running', 'succeeded', 'failed', 'unknown',
    ])
    const thumb = view.container.querySelector('section[data-task-status="succeeded"] button[aria-label="Open image preview"] img')
    expect(thumb?.getAttribute('src')).toBe(`/hua/media/${mediaId}?v=thumb&rev=1`)
    expect(view.queryByText('Undo this change')).toBeNull()
    const confirmBtn = view.container.querySelector('section[data-task-status="unknown"] footer button')
    expect(confirmBtn?.textContent).toBe('Confirm retry')
    expect(confirmBtn?.hasAttribute('disabled')).toBe(true)
    const texts = cardsRendered.map(el => el.textContent)
    if (boot === 0) firstTexts = texts
    else expect(texts).toEqual(firstTexts)
    view.unmount()
    await runtime.dispose()
  }

  expect(firstTexts).toMatchInlineSnapshot(`
    [
      "Image generation · Generating…AgentGPT Image 1Est. USD 0.25 · BYOKView on canvasQueuedSubmittingGenerating…DownloadingReadyCancel",
      "Image generation · CompletedAgentGPT Image 1Est. USD 0.25 · Cloud creditsEditRegenerateDownloadSave to assetsView on canvas",
      "Image generation · Generation failedAgentSeedream 3.0Est. USD 0.12 · BYOKView on canvasCould not download the generated image. You can retry.Retry",
      "Image generation · Status unconfirmedAgentSeedream 3.0Est. USD 0.12 · BYOKView on canvasSubmission outcome is unconfirmed. Check task records before deciding to retry.I checked the task record and want to retryConfirm retry",
    ]
  `)
  expect(getTask).toHaveBeenCalledTimes(8)
  expect(write).not.toHaveBeenCalled()
})

it('cold-recovers asset and document change cards from Session events without writes', async () => {
  stubDomApis()
  const mediaId = '01a28200-0000-7000-8000-000000000099'
  const canvasId = '01a28200-0000-7000-8000-000000000010'
  const assetId = '01a28200-0000-7000-8000-000000000030'
  const docId = '01a28200-0000-7000-8000-000000000020'
  const assetSnapshot: CardAssetSnapshot = {
    assetId: assetId as CardAssetSnapshot['assetId'],
    scope: { kind: 'canvas', id: canvasId as CanvasId },
    ref: '@char_lin',
    name: 'Lin',
    type: 'character',
    media: {
      id: mediaId as NonNullable<CardAssetSnapshot['media']>['id'],
      thumbUrl: `/hua/media/${mediaId}?v=thumb&rev=1`,
      fullUrl: `/hua/media/${mediaId}`,
    },
  }
  const docSnapshot: CardDocumentSnapshot = {
    documentId: docId as CardDocumentSnapshot['documentId'],
    scope: { kind: 'canvas', id: canvasId as CanvasId },
    kind: 'script',
    title: 'Episode 1',
    currentVersion: 2,
  }
  const write = vi.fn()
  const getAsset = vi.fn(async (target: CardAssetTarget) => ({
    ok: true,
    value: target.ref === '@char_lin' ? assetSnapshot : null,
  }))
  const getDocument = vi.fn(async (id: string) => ({
    ok: true,
    value: id === docId ? docSnapshot : null,
  }))

  let firstTexts: (string | null)[] = []
  for (let boot = 0; boot < 2; boot++) {
    const { runtime, view } = await mountReplay('asset-document.session.v4.jsonl', `asset-doc-cards-${boot}`, {
      canvas: { canUndoAgentCall: write, undoAgentCall: write, redoAgentCall: write, apply: write },
      cardTasks: { get: vi.fn(async () => ({ ok: true, value: null })), retry: write, getAsset, getDocument },
      storyAssets: { upsert: write, addImage: write },
      documents: { create: write, save: write },
      genTasks: { create: write },
      mediaDerive: write,
    })
    await view.findByText('This story asset is unavailable or may have been deleted.')
    await view.findByText('This document is unavailable or may have been deleted.')
    const cardsRendered = Array.from(view.container.querySelectorAll('section[data-card-kind]'))
    expect(cardsRendered).toHaveLength(6)
    expect(cardsRendered.map(el => el.getAttribute('data-call-id'))).toEqual([
      'upsert-lin',
      'attach-lin',
      'upsert-deleted',
      'create-script',
      'save-script',
      'save-deleted-doc',
    ])
    const open = vi.fn(async () => true)
    runtime.ctx.on('hua/documents/navigate', open)
    await act(async () => {
      fireEvent.click(within(cardsRendered[3] as HTMLElement).getByText('Open in editor'))
    })
    expect(open).toHaveBeenCalledWith({ documentId: docId, version: 1, sessionId: `asset-doc-cards-${boot}` })
    const texts = cardsRendered.map(el => el.textContent)
    if (boot === 0) firstTexts = texts
    else expect(texts).toEqual(firstTexts)
    view.unmount()
    await runtime.dispose()
  }

  expect(firstTexts).toMatchInlineSnapshot(`
    [
      "Story asset savedAgentLinCharacter@LinLocate in assets",
      "Asset image attachedAgentLinCharacter@LinImage @img_lin_1Locate in assets",
      "Story asset savedAgentOld KeyProp@Old KeyLocate in assetsThis story asset is unavailable or may have been deleted.",
      "Document createdAgentEpisode 1Scriptv1Open in editor",
      "Document savedAgentEpisode 1Scriptv1 → v21 upstream refOpen in editorView source versions01a28200-0000-7000-8000-000000000019 · v1",
      "Document savedAgentUntitled documentv2 → v3Open in editorThis document is unavailable or may have been deleted.",
    ]
  `)
  expect(write).not.toHaveBeenCalled()
})

it('replays durable hua/approval events as read-only conclusion cards without writes', async () => {
  stubDomApis()
  const write = vi.fn()
  let firstTexts: (string | null)[] = []
  for (let boot = 0; boot < 2; boot++) {
    const { runtime, view } = await mountReplay('approval.session.v4.jsonl', `approval-cards-${boot}`, {
      canvas: { canUndoAgentCall: write, undoAgentCall: write, apply: write },
      cardTasks: {
        get: vi.fn(async () => ({ ok: true, value: null })),
        retry: write,
        claimSessionApproval: write,
        releaseSessionApproval: write,
        grantSessionApproval: write,
        getSpendApprovalStatus: vi.fn(async () => ({ ok: true, value: 'unknown' })),
      },
      genTasks: { create: write },
      mediaDerive: write,
    })
    const cardsRendered = Array.from(view.container.querySelectorAll('section[data-approval-card="history"]'))
    expect(cardsRendered).toHaveLength(7)
    expect(cardsRendered.map(el => el.getAttribute('data-approval-status'))).toEqual([
      'approved-once',
      'approved-session',
      'auto-allowed',
      'rejected',
      'timed-out',
      'unavailable',
      'budget-exceeded',
    ])
    const buttons = cardsRendered.flatMap(card => Array.from(card.querySelectorAll('button')))
    expect(buttons).toHaveLength(1)
    expect(buttons[0]?.textContent).toBe('Shot 2 · CorridorSeedance 1.0 · 720p · 16:9 · 6 sLocate')
    const texts = cardsRendered.map(el => el.textContent)
    if (boot === 0) firstTexts = texts
    else expect(texts).toEqual(firstTexts)
    view.unmount()
    await runtime.dispose()
  }

  expect(firstTexts).toMatchInlineSnapshot(`
    [
      "Spend approvalApproved (once)AgentActionImage generationTargetShot 1 · SunriseModelGPT Image 1Estimated costUSD 0.25 (BYOK reference)Quota sourceBYOKApproved for this single execution.",
      "Spend approvalApproved (session)AgentActionImage generationTargetShot 1B · RooftopModelGPT Image 1Estimated costUSD 0.25 (BYOK reference)Quota sourceBYOKApproved for this tool in the current session.",
      "Spend approvalAllowed automaticallyAgentActionVideo generationAct 1Shot 2 · CorridorSeedance 1.0 · 720p · 16:9 · 6 sLocateEstimated cost80 creditsQuota sourceCloud creditsAllowed automatically by session policy.",
      "Spend approvalRejectedAgentActionRun groupTargetGroup · Act 1ModelSeedream 3.0Estimated costCNY 3.50 (BYOK reference)Quota sourceBYOKRejected by user. No paid request was submitted.",
      "Spend approvalTimed outAgentActionImage generationTargetShot 3 · SkylineModelGPT Image 1Estimated costUSD 0.25 (Cloud credits)Quota sourceCloud creditsApproval timed out. No paid request was submitted.",
      "Spend approvalApproval unavailableAgentActionImage generationTargetShot 3B · TunnelModelGPT Image 1Estimated costUSD 0.25 (Cloud credits)Quota sourceCloud creditsNo approval channel was available. No paid request was submitted.",
      "Spend approvalBlocked by budgetAgentActionImage generationTargetShot 4 · FinaleModelGPT Image 1Estimated costUSD 12.00 (BYOK reference)Quota sourceBYOKBlocked because this call exceeds the session budget.",
    ]
  `)
  expect(write).not.toHaveBeenCalled()
})

it('keeps the unsent session draft when a director spend request is rejected', async () => {
  stubDomApis()
  const write = vi.fn()
  const { runtime, view, approvalListener } = await mountReplay('approval.session.v4.jsonl', 'director-reject', {
    canvas: { apply: write }, cardTasks: { retry: write }, genTasks: { create: write },
  })
  onTestFinished(() => runtime.dispose())
  const scope = runtime.sessions.scope(SessionId('director-reject'))!
  const input = runtime.ctx.conversation.input.for(scope)
  Object.defineProperty(Range.prototype, 'getBoundingClientRect', { configurable: true, value: () => new DOMRect() })
  onTestFinished(() => { Reflect.deleteProperty(Range.prototype, 'getBoundingClientRect') })
  const draft = 'Keep the storyboard and change shot 2'
  act(() => { input.setDraft(draft) })
  const result = approvalListener!.call(scope, {
    toolName: 'generate_image', callId: 'director-shot-2',
    reason: 'generate_image，目标 Shot 2，模型 GPT Image 1，估算 0.25 USD，额度来源：byok。',
  }, async () => 'unavailable')
  const reject = await view.findByRole('button', { name: 'Reject' })
  expect(view.getByRole('button', { name: 'Allow once' }).hasAttribute('disabled')).toBe(true)
  expect(view.getByRole('button', { name: 'Allow in this session' }).hasAttribute('disabled')).toBe(true)
  await act(async () => { fireEvent.click(reject); expect(await result).toBe('rejected') })
  expect(input.state.getSnapshot().draft).toBe(draft)
  expect(write).not.toHaveBeenCalled()
})

it('keeps the cloud approval actionable when its recorded quote has expired', async () => {
  stubDomApis()
  const { runtime, view, approvalListener } = await mountReplay('approval-cloud.session.v4.jsonl', 'approval-cloud', {
    canvas: { canUndoAgentCall: vi.fn(), undoAgentCall: vi.fn(), apply: vi.fn() },
    cardTasks: { get: vi.fn(), retry: vi.fn() },
  })
  onTestFinished(() => runtime.dispose())
  const result = approvalListener!.call(runtime.sessions.scope(SessionId('approval-cloud')), {
    toolName: 'generate_video', callId: 'appr-cloud',
    reason: 'generate_video，目标 Shot 2 · Corridor，模型 Seedance 1.0，规格 resolution=720p，估算 80 HUA_CREDIT，额度来源：cloud。',
  }, async () => 'unavailable')
  const allow = await view.findByRole('button', { name: 'Allow once' })
  const card = view.container.querySelector('section[data-approval-card="interactive"]')
  expect(card?.textContent).toContain('Resolution 720p')
  expect(card?.textContent).toContain('80 credits')
  expect(card?.textContent).not.toMatch(/expired|valid until/i)
  await act(async () => {
    fireEvent.click(allow)
    expect(await result).toBe('allowed-once')
  })
})

it('takes over only Hua spend approval and delegates subsequent non-spend approvals for the same callId to default panel', async () => {
  stubDomApis()
  const { runtime, view, approvalListener } = await mountReplay('approval-cloud.session.v4.jsonl', 'approval-live', {
    canvas: { canUndoAgentCall: vi.fn(), undoAgentCall: vi.fn(), apply: vi.fn() },
    cardTasks: {
      get: vi.fn(async () => ({ ok: true, value: null })),
      retry: vi.fn(),
    },
  })
  onTestFinished(() => runtime.dispose())
  expect(approvalListener).toBeTypeOf('function')

  const sessionScope = runtime.sessions.scope(SessionId('approval-live'))
  expect(sessionScope).toBeDefined()
  const spendPromise = approvalListener!.call(
    sessionScope,
    {
      toolName: 'generate_video',
      callId: 'appr-cloud',
      reason: 'generate_video，目标 Shot 2 · Corridor，模型 Seedance 1.0，估算 80 HUA_CREDIT，本会话已用 40 HUA_CREDIT，额度来源：cloud。',
      displayReason: {
        en: 'Approve generate_video',
        zh: '批准 generate_video',
      },
    },
    async () => 'unavailable',
  )

  const allowSessionBtn = await view.findByRole('button', { name: 'Allow in this session' })
  const interactiveCard = view.container.querySelector('section[data-approval-card="interactive"]')
  expect(interactiveCard?.textContent).toContain('Spend approval required')
  expect(interactiveCard?.textContent).toContain('Shot 2 · Corridor')
  expect(interactiveCard?.textContent).toContain('80 credits')
  expect(interactiveCard?.textContent).toContain('Session spent')
  expect(interactiveCard?.textContent).toContain('40 credits')

  await act(async () => {
    fireEvent.click(allowSessionBtn)
    expect(await spendPromise).toBe('allowed-session')
  })

  // Same toolName and same callId asking a downstream non-spend approval must fall back to default ApprovalPanel.
  const downstreamController = new AbortController()
  const downstreamPromise = approvalListener!.call(
    sessionScope,
    {
      toolName: 'generate_video',
      callId: 'appr-cloud',
      reason: 'Allow writing generated asset outside workspace?',
      signal: downstreamController.signal,
    },
    async () => 'unavailable',
  )
  expect(await view.findByText('Allow writing generated asset outside workspace?')).toBeTruthy()
  expect(view.queryByText('Spend approval required')).toBeNull()
  await act(async () => {
    downstreamController.abort(new Error('done'))
    await downstreamPromise.catch(() => {})
  })
})

it('cold-replays a session-scoped approval as approved-session without writes', async () => {
  stubDomApis()
  const baseLog = readFileSync(join(import.meta.dirname, 'approval.session.v4.jsonl'), 'utf8')
  const baseEvents = parseSessionLog(baseLog).filter(event => (event.type as string) !== 'hua/approval')
  const nodeId = '018f2f4e-7a50-7cc0-8a12-0d8d4ef0b001'
  const mediaId = '018f2f4e-7a50-7cc0-8a12-0d8d4ef0b003'
  const targets = { canvasId: '018f2f4e-7a50-7cc0-8a12-0d8d4ef0b002', title: 'Episode 6',
    nodes: [{ nodeId, name: 'Shot 6 · Harbor', video: false, thumbnail: { mediaId, video: false } }] }
  const sessionEvents = [
    ...baseEvents.slice(0, 7),
    {
      seq: 8,
      type: 'hua/approval',
      ignorable: true,
      data: {
        callId: 'cold-session-grant-1',
        stage: 'request',
        action: 'generate_image',
        target: nodeId, targets,
        model: 'GPT Image 1',
        estimate: { amount: 0.25, currency: 'USD' },
        quotaSource: 'byok',
        budgetDecision: 'require_approval',
      },
    },
    {
      seq: 9,
      type: 'hua/approval',
      ignorable: true,
      data: {
        callId: 'cold-session-grant-1',
        stage: 'result',
        action: 'generate_image',
        target: nodeId, targets,
        model: 'GPT Image 1',
        estimate: { amount: 0.25, currency: 'USD' },
        quotaSource: 'byok',
        budgetDecision: 'require_approval',
        userConclusion: 'allowed-session',
      },
    },
    ...baseEvents.slice(7).map((event, idx) => ({ ...event, seq: 10 + idx })),
  ]

  const write = vi.fn()
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const { ctx, sessions } = runtime
  runtime.remote.provideNamespaces({
    storyAssets: {},
    session: {},
    desktopFiles: {},
    canvas: { canUndoAgentCall: write, undoAgentCall: write, apply: write },
    cardTasks: { get: vi.fn(async () => ({ ok: true, value: null })), retry: write },
    chains: {},
    genTasks: { create: write },
    mediaDerive: write,
  })
  const locale = new LocaleRuntime(ctx)
  locale.setLocale('en')
  ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  ctx.provide('configForms', { developerTools: { enabled: createSnapshotStore(true) }, get: () => stubConfigForm().scope })
  ctx.provide('connection', { state: createSnapshotStore('connected') })
  ctx.provide('fileDrag', { read: () => undefined })
  ctx.provide('sidebarRight', { openResource: vi.fn() })
  ctx.provide('uiWorkspace', { openSession: vi.fn(), openWorkspace: vi.fn() })
  ctx.provide('shortcuts', { catalog: createSnapshotStore([]) })
  await runtime.mount(menus, syncedConfig({ resolutionTimeoutMs: 1000 }))
  const id = SessionId('approval-session-cold-replay')
  await sessions.add({
    id,
    summary: { title: 'Approval Cold Replay', displayTitle: 'Approval Cold Replay', cwd: '/w' },
    events: sessionEvents.map(event => ({ type: 'event' as const, event: event as never })),
  })
  await sessions.retainFor(ctx, id, { source: 'mainView', facets: { conversation: true } }).ready
  await runtime.root.declare({ main: { kind: 'keyed', scope: 'root' } }, Root)
  await runtime.mount(conversation, syncedConfig({ busyEnter: 'queue', maxConcurrentFileUploads: 2 }))
  await runtime.mount(chat)
  await runtime.mount(tool)
  await runtime.mount(approvalUi)
  vi.spyOn(runtime.remote, '$mount').mockResolvedValue(async () => {})
  await runtime.mount(cards)
  const view = runtime.renderRoot()

  const historyCard = view.container.querySelector('section[data-approval-card="history"][data-call-id="cold-session-grant-1"]')
  expect(historyCard).toBeTruthy()
  expect(historyCard?.getAttribute('data-approval-status')).toBe('approved-session')
  expect(historyCard?.textContent).toContain('Approved (session)')
  expect(historyCard?.textContent).toContain('Approved for this tool in the current session.')
  expect(historyCard?.textContent).toContain('Episode 6')
  expect(historyCard?.textContent).toContain('Shot 6 · Harbor')
  expect(historyCard?.textContent).not.toContain(nodeId)
  expect(historyCard?.querySelector('img')?.src).toContain(`/hua/media/${mediaId}?v=thumb`)
  expect(historyCard?.querySelectorAll('button')).toHaveLength(1)
  expect(historyCard?.querySelector('button')?.textContent).toContain('Locate')
  expect(write).not.toHaveBeenCalled()
})

it('cold-recovers video generation and flow run cards from Session events and ctx.remote without writes', async () => {
  stubDomApis()
  const canvasId = '01a28300-0000-7000-8000-000000000010'
  const videoMediaId = '01a28300-0000-7000-8000-000000000099'
  const taskSnapshots: Record<string, CardTaskSnapshot> = {
    '01a28300-0000-7000-8000-000000000101': {
      taskId: '01a28300-0000-7000-8000-000000000101' as CardTaskSnapshot['taskId'],
      status: 'downloading',
      statusVersion: 3,
      source: 'byok',
      media: [],
    },
    '01a28300-0000-7000-8000-000000000102': {
      taskId: '01a28300-0000-7000-8000-000000000102' as CardTaskSnapshot['taskId'],
      status: 'succeeded',
      statusVersion: 5,
      source: 'cloud',
      media: [{
        id: videoMediaId as CardTaskSnapshot['media'][number]['id'],
        thumbUrl: `/hua/media/${videoMediaId}?v=thumb&rev=1`,
        fullUrl: `/hua/media/${videoMediaId}`,
      }],
    },
  }
  const flowSnapshots: Record<string, CardFlowRunSnapshot> = {
    '01a28300-0000-7000-8000-000000000201': {
      runId: '01a28300-0000-7000-8000-000000000201' as CardFlowRunSnapshot['runId'],
      canvasId: canvasId as CanvasId,
      status: 'failed',
      updatedAt: 300,
      settledAt: 300,
      nodes: [
        {
          nodeId: '01a28300-0000-7000-8000-000000000031' as CardFlowRunSnapshot['nodes'][number]['nodeId'],
          title: 'Shot 1',
          status: 'succeeded',
          updatedAt: 150,
        },
        {
          nodeId: '01a28300-0000-7000-8000-000000000032' as CardFlowRunSnapshot['nodes'][number]['nodeId'],
          title: 'Shot 2',
          submission: { planned: true, model: 'Seedance', prompt: 'Sky', durationSeconds: 6,
            references: [{ kind: 'image', role: 'first_frame' }] },
          status: 'failed',
          errorCode: 'HUA_FLOW_TASK_FAILED',
          updatedAt: 250,
        },
        {
          nodeId: '01a28300-0000-7000-8000-000000000033' as CardFlowRunSnapshot['nodes'][number]['nodeId'],
          title: 'Shot 3',
          status: 'skipped',
          errorCode: 'HUA_FLOW_UPSTREAM_FAILED',
          updatedAt: 300,
        },
      ],
    },
    '01a28300-0000-7000-8000-000000000202': {
      runId: '01a28300-0000-7000-8000-000000000202' as CardFlowRunSnapshot['runId'],
      canvasId: canvasId as CanvasId,
      status: 'running',
      updatedAt: 200,
      nodes: [
        {
          nodeId: '01a28300-0000-7000-8000-000000000021' as CardFlowRunSnapshot['nodes'][number]['nodeId'],
          title: 'Hero Shot',
          submission: { model: 'Seedream', prompt: 'Garden', resolution: '1024x1024', references: [] },
          status: 'running',
          updatedAt: 200,
        },
      ],
    },
  }
  const write = vi.fn()
  const getTask = vi.fn(async (target: CardTaskTarget) => ({
    ok: true,
    value: taskSnapshots[target.taskId] ?? null,
  }))
  const getFlowRun = vi.fn(async (target: CardFlowRunTarget) => ({
    ok: true,
    value: flowSnapshots[target.runId] ?? null,
  }))

  const watchTask = vi.fn(async function* (_target: CardTaskTarget, signal: AbortSignal) {
    if (signal.aborted) return
    await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
  })
  const watchFlowRun = vi.fn(async function* (_target: CardFlowRunTarget, signal: AbortSignal) {
    if (signal.aborted) return
    await new Promise<void>(resolve => { signal.addEventListener('abort', () => { resolve() }, { once: true }) })
  })

  let firstTexts: (string | null)[] = []
  for (let boot = 0; boot < 2; boot++) {
    const { runtime, view } = await mountReplay('video-flow.session.v4.jsonl', `video-flow-cards-${boot}`, {
      canvas: { canUndoAgentCall: write, undoAgentCall: write, apply: write },
      cardTasks: {
        get: getTask,
        retry: write,
        cancel: write,
        watch: watchTask,
        getFlowRun,
        cancelFlowRun: write,
        watchFlowRun,
      },
      flows: { run: write, cancel: write },
      genTasks: { create: write },
      mediaDerive: write,
    })
    await view.findByText('Video generation · Completed')
    await view.findByText('1 done · 1 failed · 1 skipped')
    await view.findByText('Hero Shot')
    const videoCards = Array.from(view.container.querySelectorAll('section[data-card-kind="video"]'))
    const flowCards = Array.from(view.container.querySelectorAll('section[data-run-id]'))
    expect(videoCards).toHaveLength(2)
    expect(flowCards).toHaveLength(2)
    expect(videoCards.map(el => el.getAttribute('data-task-status'))).toEqual(['downloading', 'succeeded'])
    expect(flowCards.map(el => el.getAttribute('data-run-status'))).toEqual(['failed', 'running'])
    const player = view.container.querySelector('section[data-card-kind="video"] video')
    fireEvent.load(view.container.querySelector('section[data-card-kind="video"] img')!)
    expect(player?.getAttribute('poster')).toBe(`/hua/media/${videoMediaId}?v=thumb&rev=1`)
    expect(player?.hasAttribute('controls')).toBe(true)
    expect(player?.getAttribute('src')).toBe(`/hua/media/${videoMediaId}`)
    const texts = [...videoCards, ...flowCards].map(el => el.textContent)
    if (boot === 0) firstTexts = texts
    else expect(texts).toEqual(firstTexts)
    view.unmount()
    await runtime.dispose()
  }

  expect(firstTexts).toMatchInlineSnapshot(`
    [
      "Video generation · Downloading result…AgentSeedance 1.0Est. CNY 2.50 · BYOKView on canvasQueuedSubmittingRenderingDownloadingReadyCancel",
      "Video generation · CompletedAgentSeedance 1.0Est. CNY 2.50 · Cloud creditsEditRegenerateDownloadSave to assetsView on canvasExpand video",
      "Flow run · FailedAgent1 done · 1 failed · 1 skipped3 nodes · Est. CNY 1.50Locate groupShow failed nodes onlyShot 1DoneLocateShot 2Failed · Generation task failed.LocateRun inputs before submissionSeedance · 6 sCopy detailsSky1. First frame · Input not readyShot 3Skipped · Skipped after an upstream node failed.Locate",
      "Flow run · Running…Agent0 done · 0 failed · 0 skipped1 nodes · Est. CNY 0.50Hero ShotRunningLocateSubmitted prompt and settingsSeedream · 1024x1024Copy detailsGardenCancel flow",
    ]
  `)
  expect(getTask).toHaveBeenCalledTimes(4)
  expect(getFlowRun).toHaveBeenCalledTimes(4)
  expect(write).not.toHaveBeenCalled()
})

const writingTarget = {
  scriptId: '018f2f4e-7a50-7cc0-8a12-0d8d4ef0b101',
  scope: { kind: 'project', id: '00000000-0000-7000-8000-000000000001' },
  position: { stageId: 'drafts', stepId: 'write', episode: 1 },
}

const episodicMethod = {
  name: 'Episodic',
  stages: [{
    id: 'drafts', title: 'Drafts',
    episodic: { batchSize: 2, resumeStep: 'write', continuity: 0 },
    steps: [{ id: 'write', scope: 'episode', title: 'Write' }],
  }],
}

it('replays writing approval, candidate, stale inputs and rejection without resolving the latest draft', async () => {
  stubDomApis()
  const read = vi.fn(() => { throw new Error('Current manuscript unavailable') })
  const write = vi.fn()
  const { runtime, view } = await mountReplay('playbook.session.v4.jsonl', 'writing-cards', {
    canvas: {}, playbooks: { read, decide: write, run: write, reconcile: write }, cardTasks: { getDocument: read },
  })
  onTestFinished(() => runtime.dispose())
  const navigate = vi.fn()
  runtime.ctx.on('hua/playbooks/navigate', navigate)
  expect(await view.findByText('Run writing step')).toBeTruthy()
  expect(view.container.querySelector('[data-approval-status="approved-once"]')?.textContent).toContain('CNY 2.00')
  expect((await view.findByText('Writing · In progress')).closest('section')?.textContent).toContain('Est. 2 CNY')
  const candidate = (await view.findByText('Writing · Candidate ready')).closest('section')!
  expect(candidate.textContent).toContain('Episode 1 · drafts / write')
  expect(candidate.textContent).toContain('Used 2 CNY')
  const stale = (await view.findByText('Writing · Outdated inputs')).closest('section')!
  expect(stale.textContent).toContain('v1 → v2')
  expect((await view.findByText('Writing · Candidate rejected')).closest('section')?.textContent).toContain('Revision 1')
  expect((await view.findByText('Writing · Missing draft')).closest('section')?.textContent).toContain('HUA_PLY_MISSING_INPUT')
  expect(navigate).not.toHaveBeenCalled()
  fireEvent.click(candidate.querySelector('summary')!)
  expect(candidate.querySelector('details')?.open).toBe(true)
  fireEvent.click(candidate.querySelector('button')!)
  expect(navigate).toHaveBeenCalledWith(writingTarget)
  expect(read).not.toHaveBeenCalled()
  expect(write).not.toHaveBeenCalled()
})

it.each(['Outdated inputs', 'Checkpoints', 'Input changes'])('opens the recorded episode and work session from %s', async title => {
  stubDomApis()
  const { scope, scriptId, position } = writingTarget
  const sessionId = SessionId('writing-' + scriptId)
  const ensureMainSession = vi.fn(async () => ({ ok: true, value: { sessionId } }))
  const list = vi.fn(async () => ({ ok: true, value: { items: [] } }))
  const watch = vi.fn(async function* () {})
  const estimateAutoWrite = vi.fn(async () => { throw new Error('Estimate unavailable') })
  const read = vi.fn(async (id: string, focus: typeof position = { ...position, episode: 2 }) => ({
    ok: true,
    value: {
      id, scope, focus, title: 'Two episodes', revision: 2, source: { version: 1 },
      episodes: [{ episode: 1, title: 'Arrival' }, { episode: 2, title: 'Return' }],
      episodeKeys: [1, 2],
      method: episodicMethod,
      stages: [{
        stageId: 'drafts', completed: 0, total: 2, batch: { index: 1, from: 1, to: 2 }, locked: false, redo: false, resume: position,
        steps: [{ position: focus, state: 'ready' }],
      }],
      following: focus.episode === 1 ? { position: { ...focus, episode: 2 }, missing: null, writable: true } : null,
      activeRun: null, checkpoints: [], changes: [], waiting: [], actions: [],
    },
  }))
  const { runtime, view } = await mountReplay('playbook.session.v4.jsonl', 'ordinary', {
    canvas: {}, canvasLayout: { ensureMainSession }, documents: {}, cardTasks: {}, playbooks: { list, watch, read, estimateAutoWrite },
  }, true)
  onTestFinished(() => runtime.dispose())
  await runtime.sessions.add({ id: sessionId })
  expect(view.queryByTestId('playbooks-conversation-pane')).toBeNull()
  const refs = () => runtime.sessions.retainInfo(sessionId).getSnapshot().referenceCount
  const card = (await view.findByText(`Writing · ${title}`)).closest('section')!
  expect(read).not.toHaveBeenCalled()
  expect(watch).not.toHaveBeenCalled()
  fireEvent.click(card.querySelector('button')!)
  const episode = await view.findByLabelText('Episode Ep 1 · Arrival')
  expect(view.getByTestId('script-detail-title').textContent).toBe('Two episodes')
  await waitFor(() => {
    const shown = view.getByTestId('playbooks-conversation-pane').querySelector<HTMLElement>('[data-conversation-session]')
    expect(shown?.dataset.conversationSession).toBe(sessionId)
  })
  expect(ensureMainSession).toHaveBeenCalledWith({ scriptId })
  expect(list).toHaveBeenLastCalledWith(scope, undefined)
  expect(watch).toHaveBeenCalledWith({ scriptId, scope }, expect.anything())
  expect(read).toHaveBeenNthCalledWith(1, scriptId, position, false)
  expect(episode.dataset.value).toBe('1')
  const steps = within(view.getByRole('navigation', { name: 'Steps' }))
  expect(steps.getByRole('button', { name: /Write/ }).getAttribute('aria-current')).toBe('step')
  await waitFor(() => { expect(refs()).toBe(1) })

  expect(estimateAutoWrite).not.toHaveBeenCalled()
  fireEvent.click(episode)
  const picker = within(await view.findByTestId('episode-scope-popover'))
  await picker.findByRole('alert')
  expect(estimateAutoWrite).toHaveBeenCalledWith({ scriptId, expectedRevision: 2, stageId: 'drafts', toEpisode: 2 })
  expect(picker.getByTestId<HTMLButtonElement>('auto-write-start').disabled).toBe(true)
  fireEvent.click(picker.getByRole('menuitem', { name: 'Ep 2 · Return' }))
  await waitFor(() => { expect(view.getByLabelText('Episode Ep 2 · Return').dataset.value).toBe('2') })
  fireEvent.click(card.querySelector('button')!)
  await waitFor(() => { expect(view.getByLabelText('Episode Ep 1 · Arrival').dataset.value).toBe('1') })
  expect(watch).toHaveBeenCalledTimes(1)
  fireEvent.click(view.getByTestId('script-detail-back'))
  await waitFor(() => { expect(refs()).toBe(0) })
})

it('opens and reopens the 21st method from its recorded preview after a manual selection', async () => {
  stubDomApis()
  const { scope } = writingTarget
  const methods = Array.from({ length: 21 }, (_, index) => ({
    id: `018f2f4e-7a50-7cc0-8a12-0d8d4ef0b2${String(index).padStart(2, '0')}`,
    name: `Method ${index + 1}`, scope, stageCount: 1, updatedAt: 21 - index,
  }))
  const target = methods[20]!
  const last = methods[19]!
  const listMethods = vi.fn(async () => ({ ok: true, value: {
    items: methods.slice(0, 20), next: { limit: 20, before: { id: last.id, updatedAt: last.updatedAt } },
  } }))
  const method = vi.fn(async (id: string) => ({ ok: true, value: {
    ...methods.find(item => item.id === id), language: 'en', formatVersion: 2,
    delivery: { stageId: 'drafts', stepId: 'write' },
    stages: [{ id: 'drafts', title: 'Drafts', steps: [{
      id: 'write', title: 'Write', scope: 'series', context: [{ kind: 'source' }],
      instruction: 'Draft the story. Keep the original ending.',
    }] }],
  } }))
  const { runtime, view } = await mountReplay('playbook.session.v4.jsonl', 'ordinary', {
    canvas: {},
    canvasLayout: {}, documents: { list: async () => ({ ok: true, value: [] }) }, cardTasks: {},
    playbooks: { list: async () => ({ ok: true, value: { items: [] } }), listMethods, method },
  }, true)
  onTestFinished(() => runtime.dispose())
  const card = (await view.findByText('Writing · Method preview')).closest('section')!
  const openPreviewAndCreate = async () => {
    fireEvent.click(card.querySelector('button')!)
    const detail = within(await view.findByTestId('method-snapshot-detail'))
    await detail.findByText(target.name)
    expect(detail.getByText('Draft the story.')).toBeTruthy()
    expect(method).toHaveBeenLastCalledWith(target.id)
    fireEvent.click(detail.getByTestId('method-use-to-create'))
    expect((await view.findByTestId('playbook-method-picker-trigger')).textContent).toContain(target.name)
    expect(method.mock.calls.every(([id]) => id === target.id)).toBe(true)
  }
  expect(method).not.toHaveBeenCalled()
  await openPreviewAndCreate()
  fireEvent.click(view.getByRole('button', { name: 'Cancel' }))
  await view.findByText('Method 20')
  fireEvent.click(view.getByText('Method 1'))
  const manual = within(await view.findByTestId('method-snapshot-detail'))
  await manual.findByText('Method 1')
  fireEvent.click(manual.getByRole('button', { name: 'Close' }))
  method.mockClear()
  await openPreviewAndCreate()
})

it('replays the recorded chain cost and blockers without a live chain service', async () => {
  stubDomApis()
  const remote = vi.fn()
  const { runtime, view } = await mountReplay('chain.session.v4.jsonl', 'chain-card', {
    canvas: {}, cardTasks: {}, chains: { watch: remote, apply: remote, cancel: remote },
  })
  onTestFinished(() => runtime.dispose())
  const card = await view.findByText('Open the report to see which shots need changes')
  expect(card.closest('section')?.textContent).not.toMatch(/s02|Blocked|[a-f0-9-]{36}/)
  expect(view.getByText('Used 2 CNY')).toBeTruthy()
  expect(view.getByText(/3\/3/)).toBeTruthy()
  expect(remote).not.toHaveBeenCalled()
})

it('cold-replays writing notices once while keeping other jobs and mixed replies', async () => {
  stubDomApis()
  const { scope, scriptId, position } = writingTarget
  const sessionId = SessionId('writing-' + scriptId)
  const chainId = (id: number) => `018f2f4e-7a50-7cc0-8a12-0d8d4ef0b20${String(id)}`
  const runId = 'run'
  const saved = localStorage.getItem('hua.playbooks.place')
  localStorage.setItem('hua.playbooks.place', JSON.stringify({
    open: { scriptId, title: 'Return', position },
    writingSteps: Object.fromEntries([2, 3, 4].map(id => [chainId(id), { ...position, scriptId }])),
    panel: { width: 46, closed: { [scriptId]: runId } },
  }))
  onTestFinished(() => {
    if (saved === null) localStorage.removeItem('hua.playbooks.place')
    else localStorage.setItem('hua.playbooks.place', saved)
  })
  const read = async () => ({
    ok: true, value: {
      id: scriptId, scope, focus: position, title: 'Return', revision: 2, source: { version: 1 },
      episodes: [{ episode: 1, title: 'Arrival' }], episodeKeys: [1],
      method: episodicMethod,
      stages: [{ stageId: 'drafts', completed: 0, total: 1, batch: { index: 1, from: 1, to: 1 },
        locked: false, redo: false, resume: position, steps: [{ position, state: 'ready' }] }],
      activeRun: { id: runId, position, scriptId, chainRunId: chainId(1), state: 'awaiting_checkpoint' },
      writingHistory: [{ stageId: position.stageId, stepId: position.stepId, episodeKey: 1, chainRunId: chainId(1) }],
      following: null, checkpoints: [], changes: [], waiting: [], actions: [],
    },
  })
  const { runtime, view } = await mountReplay('writing-results.session.v4.jsonl', sessionId, {
    canvas: {}, canvasLayout: { ensureMainSession: async () => ({ ok: true, value: { sessionId } }) }, documents: {}, cardTasks: {},
    chains: { outcome: async () => ({ ok: true, value: {
      status: 'succeeded', receipts: [], candidate: { chain: 'screenplay', content: 'Arrival draft' },
    } }), watch: async function* () {
      yield { run: { id: chainId(1), application: 'playbook', status: 'succeeded' },
        outcome: { status: 'succeeded', receipts: [], candidate: { chain: 'screenplay', content: 'Arrival draft' } } }
    } },
    playbooks: { list: async () => ({ ok: true, value: { items: [] } }), watch: async function* () {}, read },
  }, true)
  onTestFinished(() => runtime.dispose())
  const pane = await view.findByTestId('playbooks-conversation-pane')
  const chatView = within(pane)
  await chatView.findByText('Reply 6')
  const change = await chatView.findByTestId('writing-change')
  expect(change.textContent).toContain('Ep 1 · WriteView changes+1−0Changes: 1')
  expect(chatView.getAllByTestId('writing-change')).toHaveLength(1)
  const card = within(await chatView.findByTestId('writing-card'))
  expect(view.queryByTestId('manuscript-panel')).toBeNull()
  const outputs = within(view.getByRole('complementary', { name: 'Stage outputs' }))
  expect(outputs.getByRole('button', { name: /Ep 1 · Arrival · Write/ })).toBeTruthy()
  const toggle = card.getByRole('button', { name: 'Drafts in this stage' })
  expect(toggle.getAttribute('aria-expanded')).toBe('false')
  expect(card.queryByTestId('candidate-excerpt')).toBeNull()
  fireEvent.click(toggle)
  expect((await card.findByTestId('candidate-excerpt')).textContent).toBe('Arrival draft')
  const results = chatView.getAllByRole('region', { name: 'Writing result' })
  expect(results.map(el => el.textContent)).toEqual([
    'Ep 1 · WriteModel quota exhausted. Add credit or switch models.View',
    'Ep 1 · WriteWriting interrupted. Check usage before retrying.View',
    'Auto-writeNo response from the model. Check usage before retrying.',
  ])
  expect(chatView.queryAllByText(/^Reply /).map(el => el.textContent)).toEqual(['Reply 5', 'Reply 6'])
  expect(pane.querySelectorAll('[data-turn-trigger]')).toHaveLength(2)
  expect(view.getByText('Reply 1')).toBeTruthy()
  fireEvent.click(card.getByRole('button', { name: 'Open draft' }))
  expect(await view.findByTestId('manuscript-panel')).toBeTruthy()
  expect((await view.findByLabelText('Episode Ep 1 · Arrival')).dataset.value).toBe('1')
})
