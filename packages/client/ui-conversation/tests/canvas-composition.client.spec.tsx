// @vitest-environment jsdom
import { useState } from 'react'
import { fireEvent } from '@testing-library/react'
import { SlotTestRuntime, stubConfigForm, syncedConfig } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import { createSnapshotStore } from '@deepseek-ai/dsh-client-store'
import * as menus from '@deepseek-ai/dsh-client-ui-context-menu/client'
import * as conversation from '@deepseek-ai/dsh-client-ui-conversation/client'
import type {} from '@deepseek-ai/dsh-client-ui-layout/client'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import { expect, it, onTestFinished, vi } from 'vitest'

declare module '@deepseek-ai/dsh-client-ui-slots/client' {
  interface SlotMap {
    'hua.spike.session-probe': { kind: 'single'; scope: 'session-maybe' }
    'hua.spike.canvas-conversation': { kind: 'single'; scope: 'session-maybe' }
  }
}

const canvasSession = 'canvas-session' as SessionId
const globalSession = 'global-session' as SessionId
const canvasPanel = 'hua-canvas'

it('binds the public Conversation factory to the keyed canvas panel Session', async () => {
  const previousFonts = Object.getOwnPropertyDescriptor(document, 'fonts')
  Object.defineProperty(document, 'fonts', { configurable: true, value: new EventTarget() })
  onTestFinished(() => {
    if (previousFonts) Object.defineProperty(document, 'fonts', previousFonts)
    else Reflect.deleteProperty(document, 'fonts')
  })
  const runtime = await SlotTestRuntime.create()
  onTestFinished(() => runtime.dispose())
  await runtime.sessions.add({ id: canvasSession })
  await runtime.sessions.add({ id: globalSession })
  const primary = runtime.sessions.retainFor(runtime.ctx, canvasSession)
  const main = runtime.sessions.retainFor(runtime.ctx, globalSession)
  const openWorkspace = vi.fn(async () => {})
  runtime.ctx.provide('uiWorkspace', { openWorkspace, openSession: vi.fn() } as never)
  runtime.ctx.provide('configForms', {
    developerTools: { enabled: createSnapshotStore(false) },
    get: () => stubConfigForm().scope,
  } as never)
  const locale = new LocaleRuntime(runtime.ctx)
  runtime.ctx.provide('locale', locale)
  runtime.slots.installLocale(locale)
  runtime.ctx.provide('shortcuts', { catalog: createSnapshotStore([]) })
  await runtime.mount(menus, syncedConfig({ resolutionTimeoutMs: 1000 }))
  await runtime.root.declare({
    main: { kind: 'keyed', scope: 'root' },
    'settings.general.group.interaction.item': { kind: 'list', scope: 'root' },
    'hua.spike.session-probe': { kind: 'single', scope: 'session-maybe' },
  }, ({ renderSlot, SessionProvider }) => {
    const [panel, select] = useState('conversation')
    return (
      <>
        <button onClick={() => { select(canvasPanel) }}>Canvas</button>
        <button onClick={() => { select('conversation') }}>Conversation</button>
        <SessionProvider session={main}>
          {renderSlot('hua.spike.session-probe', {})}
          {renderSlot('main', {}, { entryKey: panel })}
        </SessionProvider>
      </>
    )
  })
  runtime.slots.register({ name: 'hua.spike.session-probe' }, ({ sessionId }) => (
    <span data-global-session={sessionId} />
  ))
  await runtime.mount(conversation, syncedConfig({ busyEnter: 'queue', maxConcurrentFileUploads: 2 }))
  runtime.slots.register({
    name: 'main', key: canvasPanel,
    children: { 'hua.spike.canvas-conversation': { kind: 'single', scope: 'session-maybe' } },
  }, ({ SessionProvider, renderSlot }) => {
    const [hasSession, setHasSession] = useState(true)
    return (
      <div data-canvas-fixture="">
        <button onClick={() => { setHasSession(false) }}>Show unbound canvas</button>
        <button onClick={() => { setHasSession(true) }}>Restore canvas Session</button>
        <SessionProvider
          session={hasSession ? primary : undefined}
          empty={() => renderSlot('hua.spike.canvas-conversation', {})}
        >
          {renderSlot('hua.spike.canvas-conversation', {})}
        </SessionProvider>
      </div>
    )
  })
  runtime.slots.register({ name: 'hua.spike.canvas-conversation' }, ({ sessionId, renderFactorySlot }) => (
    renderFactorySlot('conversation.content', {
      variant: 'embedded',
      phase: sessionId === undefined ? 'hero' : 'active',
      hero: sessionId === undefined,
      onWorkspaceSelected: openWorkspace,
    })
  ))

  const view = runtime.renderRoot()
  const shown = () => view.container.querySelector('[data-conversation-content]')
  expect(shown()?.getAttribute('data-conversation-session')).toBe(globalSession)
  fireEvent.click(view.getByRole('button', { name: 'Canvas' }))
  expect(shown()?.getAttribute('data-conversation-variant')).toBe('embedded')
  expect(shown()?.getAttribute('data-conversation-session')).toBe(canvasSession)
  expect(view.container.querySelector('[data-global-session]')?.getAttribute('data-global-session')).toBe(globalSession)
  fireEvent.click(view.getByRole('button', { name: 'Show unbound canvas' }))
  expect(shown()?.hasAttribute('data-conversation-session')).toBe(false)
  expect(shown()?.querySelector('[data-composer-seat]')).not.toBeNull()
  expect(shown()?.querySelector('[data-composer-input]')?.getAttribute('contenteditable')).toBe('false')
  fireEvent.click(view.getByRole('button', { name: 'Restore canvas Session' }))
  expect(shown()?.getAttribute('data-conversation-session')).toBe(canvasSession)
  fireEvent.click(view.getByRole('button', { name: 'Conversation' }))
  expect(shown()?.getAttribute('data-conversation-session')).toBe(globalSession)
})
