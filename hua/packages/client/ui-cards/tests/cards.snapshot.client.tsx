// @vitest-environment jsdom
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it, onTestFinished, vi } from 'vitest'
import { parseSessionLog } from '@deepseek-ai/dsh-llm-replay'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { SlotTestRuntime, stubConfigForm, syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import type { PropsRenderSlots } from '@deepseek-ai/dsh-client-ui-slots/client'
import * as menus from '@deepseek-ai/dsh-client-ui-context-menu/client'
import * as conversation from '@deepseek-ai/dsh-client-ui-conversation/client'
import * as chat from '@deepseek-ai/dsh-client-ui-chat/client'
import * as tool from '@deepseek-ai/dsh-client-ui-tool/client'
import type { CanvasId } from '@hua/ids'
import type {
  CardAssetSnapshot,
  CardAssetTarget,
  CardDocumentSnapshot,
  CardTaskSnapshot,
  CardTaskTarget,
} from '../src/types.ts'
import * as cards from '../src/client/index.tsx'

function Root({ renderSlot }: PropsRenderSlots<'main'>) {
  return <>{renderSlot('main', {}, { entryKey: 'conversation' })}</>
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
) {
  const log = readFileSync(join(import.meta.dirname, fixtureFile), 'utf8')
  const events = parseSessionLog(log)
  const id = SessionId(sessionName)
  const runtime = await SlotTestRuntime.create()
  const { ctx, sessions } = runtime
  runtime.remote.provideNamespaces({
    session: {},
    desktopFiles: {},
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
  await runtime.root.declare({ main: { kind: 'keyed', scope: 'root' } }, Root)
  await runtime.mount(conversation, syncedConfig({ busyEnter: 'queue', maxConcurrentFileUploads: 2 }))
  await runtime.mount(chat)
  await runtime.mount(tool)
  await runtime.mount(cards)
  return { runtime, view: runtime.renderRoot() }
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
      "Nodes added · 2AgentSunriseTextLocateCatImage generationLocateUndo history was cleared on restart.Undo",
      "Node updatedAgentDaybreakTitleLocateAlready undone.Redo",
      "AgentCanvas read · 2 nodesDaybreakTextLocate",
    ]
  `)
  expect(canUndoAgentCall.mock.calls).toEqual([
    [{ canvasId: '01a280f2-fc39-758c-886e-10acc0ae2fb5' }, 'add-scene'],
    [{ canvasId: '01a280f2-fc39-758c-886e-10acc0ae2fb5' }, 'rename-scene'],
  ])
  expect(view.container.textContent).not.toContain('private prompt')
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
    expect(view.queryByText('Undo')).toBeNull()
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
      "Image generation · Generating…AgentGPT Image 1Est. USD 0.25 · BYOKLocate",
      "Image generation · CompletedAgentGPT Image 1Est. USD 0.25 · Cloud creditsLocate",
      "Image generation · Generation failedAgentSeedream 3.0Est. USD 0.12 · BYOKLocateCould not download the generated image. You can retry.Retry",
      "Image generation · Status unconfirmedAgentSeedream 3.0Est. USD 0.12 · BYOKLocateSubmission outcome is unconfirmed. Check task records before deciding to retry.I checked the task record and want to retryConfirm retry",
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
    const texts = cardsRendered.map(el => el.textContent)
    if (boot === 0) firstTexts = texts
    else expect(texts).toEqual(firstTexts)
    view.unmount()
    await runtime.dispose()
  }

  expect(firstTexts).toMatchInlineSnapshot(`
    [
      "Story asset savedAgentLinCharacter@char_linLocate in assets",
      "Asset image attachedAgentLinCharacter@char_linImage @img_lin_1Locate in assets",
      "Story asset savedAgentOld KeyProp@prop_old_keyLocate in assetsThis story asset is unavailable or may have been deleted.",
      "Document createdAgentEpisode 1Scriptv1Open in editor",
      "Document savedAgentEpisode 1Scriptv1 → v21 upstream refOpen in editor",
      "Document savedAgentUntitled documentv2 → v3Open in editorThis document is unavailable or may have been deleted.",
    ]
  `)
  expect(write).not.toHaveBeenCalled()
})
