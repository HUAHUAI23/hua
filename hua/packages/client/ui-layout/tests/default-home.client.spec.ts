import { expect, it, vi } from 'vitest'
import type { Context } from '@deepseek-ai/cordis'
import { apply } from '../src/client/index.ts'

function createContext(initialPanel: string | null) {
  let activePanelId = initialPanel
  const selectPanel = vi.fn((panelId: string | null) => { activePanelId = panelId })
  const context = {
    sessions: { list: {} },
    remote: { $mount: vi.fn(async () => vi.fn(async () => {})) },
    inject: (_services: readonly string[], register: (ctx: Context) => void) => { register(context as never) },
    effect: vi.fn(),
    provide: vi.fn(),
    locale: { register: vi.fn() },
    on: vi.fn(() => vi.fn()),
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
  expect(selectPanel).toHaveBeenCalledWith('hua-canvas')
})

it('preserves an explicitly selected main panel', async () => {
  const { context, selectPanel } = createContext('hua-documents')

  await apply(context as never)

  expect(selectPanel).not.toHaveBeenCalled()
})
