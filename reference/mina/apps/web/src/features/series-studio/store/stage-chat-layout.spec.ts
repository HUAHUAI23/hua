import { afterAll, beforeEach, describe, expect, test } from 'bun:test'

const originalWindow = globalThis.window

// The store reads and writes localStorage directly, so the spec runs
// against a minimal stub the same way the media mutation spec does.
const store = new Map<string, string>()
Object.defineProperty(globalThis, 'window', {
  configurable: true,
  value: {
    localStorage: {
      clear: () => store.clear(),
      getItem: (key: string) => store.get(key) ?? null,
      removeItem: (key: string) => store.delete(key),
      setItem: (key: string, value: string) => store.set(key, value),
    },
  },
})

const { useStageChatLayoutStore } = await import('./stage-chat-layout')

const STORAGE_KEY = 'mina.series-studio.chat-layout'

afterAll(() => {
  Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow })
})

describe('stage chat layout', () => {
  beforeEach(() => {
    store.clear()
    useStageChatLayoutStore.setState({ open: true })
  })

  test('collapsing persists, so a session that hid the conversation keeps it hidden', () => {
    useStageChatLayoutStore.getState().setOpen(false)
    expect(useStageChatLayoutStore.getState().open).toBe(false)
    expect(store.get(STORAGE_KEY)).toBe(JSON.stringify({ open: false }))

    useStageChatLayoutStore.getState().setOpen(true)
    expect(store.get(STORAGE_KEY)).toBe(JSON.stringify({ open: true }))
  })
})
