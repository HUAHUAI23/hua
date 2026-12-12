import { describe,expect,test } from 'bun:test'

const originalFetch = globalThis.fetch
const originalNavigator = globalThis.navigator
const originalWindow = globalThis.window

describe('screenwriting client', () => {
  test('downloads finalized scripts with the stored bearer credential', async () => {
    const token = 'session-token-with-enough-length-for-auth-schema'
    try {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: {
          localStorage: {
            getItem: (key: string) => key === 'mina.auth.session' ? JSON.stringify({
              session: { expiresAt: '2999-01-01T00:00:00.000Z', id: 'session_1', token, userId: 'user_1' },
              user: {
                createdAt: '2026-09-02T00:00:00.000Z', email: 'writer@example.test', id: 'user_1',
                role: 'user', updatedAt: '2026-09-02T00:00:00.000Z',
              },
            }) : null,
            removeItem: () => {},
            setItem: () => {},
          },
        },
      })
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { language: 'en-US', languages: ['en-US'] },
      })
      let captured: { headers: Headers; path: string } | undefined
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        captured = { headers: new Headers(init?.headers), path: String(input) }
        return new Response('Episode 1', { headers: { 'content-type': 'text/plain' }, status: 200 })
      }) as typeof fetch
      const { screenwritingClient } = await import('./screenwriting.client')

      const blob = await screenwritingClient.scripts.export('script_1', 3, 7)

      expect(await blob.text()).toBe('Episode 1')
      expect(captured?.headers.get('authorization')).toBe(`Bearer ${token}`)
      expect(captured?.path).toContain('/api/scripts/script_1/export?format=text&from=3&to=7')
    } finally {
      globalThis.fetch = originalFetch
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator })
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow })
    }
  })

  test('deletes a method module through the unified success response', async () => {
    try {
      Object.defineProperty(globalThis, 'window', {
        configurable: true,
        value: { localStorage: { getItem: () => null, removeItem: () => {}, setItem: () => {} } },
      })
      Object.defineProperty(globalThis, 'navigator', {
        configurable: true,
        value: { language: 'en-US', languages: ['en-US'] },
      })
      let captured: { method: string | undefined; path: string } | undefined
      globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
        captured = { method: init?.method, path: String(input) }
        return Response.json({ success: true })
      }) as typeof fetch
      const { screenwritingClient } = await import('./screenwriting.client')

      expect(await screenwritingClient.playbooks.deleteModule('method-a', 'en', 'X_review')).toEqual({ success: true })
      expect(captured?.method).toBe('DELETE')
      expect(captured?.path).toContain('/api/script-playbooks/method-a/modules/X_review?locale=en')
    } finally {
      globalThis.fetch = originalFetch
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator })
      Object.defineProperty(globalThis, 'window', { configurable: true, value: originalWindow })
    }
  })
})
