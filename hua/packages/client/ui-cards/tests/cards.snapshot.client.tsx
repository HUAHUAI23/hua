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
import * as cards from '../src/client/index.tsx'

function Root({ renderSlot }: PropsRenderSlots<'main'>) {
  return <>{renderSlot('main', {}, { entryKey: 'conversation' })}</>
}

it('replays recorded canvas calls through chat and keyed tool views without edits', async () => {
  const log = readFileSync(join(import.meta.dirname, 'session.v4.jsonl'), 'utf8')
  const events = parseSessionLog(log)
  const id = SessionId('canvas-cards')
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
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  const { ctx, sessions } = runtime
  const canUndoAgentCall = vi.fn(async () => ({ ok: true, value: 'history-cleared' }))
  const write = vi.fn()
  runtime.remote.provideNamespaces({
    session: {}, desktopFiles: {},
    canvas: { canUndoAgentCall, undoAgentCall: write, apply: write },
    genTasks: { create: write }, mediaDerive: write,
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
  const view = runtime.renderRoot()
  const rows = view.getAllByText('Agent', { selector: 'small[title]' })
  expect(rows.map(row => row.title)).toEqual(['add-scene', 'rename-scene', 'read-scene'])
  expect(rows[2]?.closest('details')?.open).toBe(false)
  expect(await view.findAllByText('Undo history was cleared on restart.')).toHaveLength(2)
  expect(rows.map(row => row.closest('section, details')?.textContent)).toMatchInlineSnapshot(`
    [
      "Nodes added · 1AgentSunriseTextLocateUndo history was cleared on restart.Undo",
      "Node updatedAgentDaybreakTitleLocateUndo history was cleared on restart.Undo",
      "AgentCanvas read · 1 nodeDaybreakTextLocate",
    ]
  `)
  expect(canUndoAgentCall.mock.calls).toEqual([
    [{ canvasId: '01a280f2-fc39-758c-886e-10acc0ae2fb5' }, 'add-scene'],
    [{ canvasId: '01a280f2-fc39-758c-886e-10acc0ae2fb5' }, 'rename-scene'],
  ])
  expect(view.container.textContent).not.toContain('private prompt')
  expect(write).not.toHaveBeenCalled()
})
