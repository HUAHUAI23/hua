// @vitest-environment jsdom
import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react'
import { afterEach, describe, expect, it, onTestFinished, vi } from 'vitest'
import { allowAllAccess, contextMenuHook, responsiveHooks, SlotTestRuntime, themeHooks } from '@deepseek-ai/dsh-client-test-runtime'
import { LocaleRuntime } from '@deepseek-ai/dsh-client-locale/client'
import type { GlobalStandardProps, SessionStandardProps } from '@deepseek-ai/dsh-client-ui-slots/client'
import { SessionId } from '@deepseek-ai/dsh-session/types'
import { RemoteError, type RemoteResult } from '@deepseek-ai/dsh-typert-protocol'
import { apply, inject } from '../src/client/index.ts'
import type { SampleNote } from '../src/types.ts'
import { readPresentation } from '../src/client/presentation.ts'
import { NotesPanel } from '../src/client/notes-panel.tsx'

afterEach(cleanup)

const success = (value: readonly SampleNote[]): RemoteResult<readonly SampleNote[]> => ({ ok: true, value })
const failure = (): RemoteResult<readonly SampleNote[]> => ({
  ok: false,
  error: new RemoteError('gateway/internal', 'Remote unavailable', {}),
})
const t = (key: string): string => key
const unused = (): never => { throw new Error('The isolated panel does not consume framework hooks') }
const standard: GlobalStandardProps & SessionStandardProps = {
  sessionId: 's-sample-notes' as SessionId, useSession: unused, useProjection: unused, useConversation: unused,
  useInput: unused, useChat: unused, useTrajectory: unused,
  usePanelInfo: unused, useSessions: unused, useSessionStatus: unused,
  useSessionRetainInfo: unused, useResource: unused, useWorkspaces: unused,
  ...allowAllAccess,
  useContextMenu: contextMenuHook(),
  ...responsiveHooks(), ...themeHooks(),
  inputActions: { insertQuote: () => false, captureInsertion: unused, insertText: unused, setDraft: unused, persistDraft: unused,
    addAttachments: unused, removeAttachment: unused, pruneAttachments: unused, submit: unused },
}
const panelProps = {
  ...standard,
  t,
  useTabInfo: (): never => { throw new Error('The panel does not consume sidebar tab information') },
}

describe('sample-notes card projection', () => {
  it('reads the versioned metadata recorded with a tool result', () => {
    expect(readPresentation({
      version: 1,
      action: 'added',
      notes: [{ id: 'call-1', text: 'Remember this' }],
    })).toEqual({
      version: 1,
      action: 'added',
      notes: [{ id: 'call-1', text: 'Remember this' }],
    })
  })

  it('rejects missing and unsupported presentation metadata for replay fallback', () => {
    expect(readPresentation(null)).toBeNull()
    expect(readPresentation({ version: 2, action: 'added', notes: [] })).toBeNull()
    expect(readPresentation({ version: 1, action: 'updated', notes: [] })).toBeNull()
    expect(readPresentation({ version: 1, action: 'added', notes: [{ id: 1, text: 'bad' }] })).toBeNull()
    expect(readPresentation({ version: 1, action: 'added', notes: [null] })).toBeNull()
  })
})

describe('sample-notes panel', () => {
  it('renders the value from a successful Remote result', async () => {
    render(<NotesPanel {...panelProps} list={async () => success([{ id: 'note-1', text: 'Remember this' }])} />)

    expect(await screen.findByText('Remember this')).toBeTruthy()
    expect(screen.getByRole('list', { name: 'panel.title' })).toBeTruthy()
  })

  it('renders the empty state for a successful empty Remote result', async () => {
    render(<NotesPanel {...panelProps} list={async () => success([])} />)

    expect(await screen.findByText('panel.empty')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('offers retry after a Remote error result and renders the next successful value', async () => {
    let calls = 0
    const list = async () => {
      calls += 1
      if (calls === 1) return failure()
      return success([{ id: 'note-1', text: 'Recovered note' }])
    }
    render(<NotesPanel {...panelProps} list={list} />)

    fireEvent.click(await screen.findByRole('button', { name: 'panel.retry' }))

    expect(await screen.findByText('Recovered note')).toBeTruthy()
    expect(screen.queryByRole('alert')).toBeNull()
  })

  it('keeps existing notes visible when a later Remote result is an error', async () => {
    const firstList = async () => success([{ id: 'note-1', text: 'Existing note' }])
    const { rerender } = render(<NotesPanel {...panelProps} list={firstList} />)
    expect(await screen.findByText('Existing note')).toBeTruthy()

    rerender(<NotesPanel {...panelProps} list={async () => failure()} />)

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByText('Existing note')).toBeTruthy()
    await waitFor(() => { expect(screen.queryByRole('status')).toBeNull() })
  })

  it('shows a failure when Remote assembly rejects', async () => {
    render(<NotesPanel {...panelProps} list={async () => { throw new Error('Remote assembly failed') }} />)

    expect(await screen.findByRole('alert')).toBeTruthy()
    expect(screen.getByRole('button', { name: 'panel.retry' })).toBeTruthy()
  })
})

describe('sample-notes Client plugin', () => {
  it('registers the panel only after mounting and injecting its generated Remote service', async () => {
    const runtime = await SlotTestRuntime.create()
    onTestFinished(() => runtime.dispose())
    const { ctx, remote, slots } = runtime
    await runtime.root.declare({
      'sidebar.right.pane.tab': {
        kind: 'keyed', scope: 'session',
        inject: { hooks: { tabInfo: () => () => { throw new Error('The test root does not render sidebar tab bodies') } } },
      },
    }, () => null)
    const list = vi.fn(async () => success([{ id: 'note-1', text: 'Injected note' }]))
    const sampleNotes = { list }
    const mountRemote = vi.spyOn(remote, '$mount').mockImplementation(async () => {
      remote.provideNamespaces({ sampleNotes })
      return async () => {}
    })
    const unregisterTab = vi.fn()
    const registerTab = vi.fn((_definition: {
      readonly id: string
      readonly kind: string
      readonly guide?: readonly { readonly id: string; readonly order: number; readonly title: () => string; readonly description?: () => string }[]
    }) => unregisterTab)
    ctx.provide('sidebarRightTabs', { register: registerTab } as never)
    const locale = new LocaleRuntime(ctx)
    ctx.provide('locale', locale)
    slots.installLocale(locale)

    let mounted = Promise.resolve()
    const feature = await runtime.mount({ inject: [...inject], apply: context => { mounted = apply(context) } })
    await mounted
    expect(mountRemote).toHaveBeenCalledOnce()
    expect(registerTab.mock.calls[0]?.[0].guide?.map(entry => ({
      id: entry.id, order: entry.order, title: entry.title(), description: entry.description?.(),
    }))).toEqual([{
      id: 'notes', order: 30, title: 'Session notes', description: 'View notes saved in this Session',
    }])
    const entry = slots.entries('sidebar.right.pane.tab').find(value => value.options.key === '@hua/sample-notes')
    if (entry === undefined) throw new Error('Missing sample notes panel slot')
    const injectFace = entry.inject as NonNullable<typeof entry.inject> & ((sessionId: SessionId) => {
      list: () => Promise<RemoteResult<readonly SampleNote[]>>
    })
    const face = injectFace(SessionId('client-sample-notes'))
    expect(await face.list()).toEqual(success([{ id: 'note-1', text: 'Injected note' }]))
    expect(list).toHaveBeenCalledOnce()

    await feature.dispose()
    expect(slots.entries('sidebar.right.pane.tab')).toEqual([])
    expect(unregisterTab).toHaveBeenCalledOnce()
    expect(mountRemote).toHaveBeenCalledOnce()
    await runtime.dispose()
  })
})
