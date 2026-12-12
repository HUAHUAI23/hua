import { describe, expect, test } from 'bun:test'

import { wsAuthProtocols } from './ws-auth'

const originalWindow = globalThis.window

const withStoredSession = (run: () => void): void => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: () => JSON.stringify({
          session: {
            expiresAt: '2999-01-01T00:00:00.000Z',
            id: 'session_1',
            token: 'session-token-that-must-not-enter-websocket-protocols',
            userId: 'user_1',
          },
          user: {
            createdAt: '2026-06-09T00:00:00.000Z',
            email: 'user@example.test',
            id: 'user_1',
            role: 'user',
            updatedAt: '2026-06-09T00:00:00.000Z',
          },
        }),
      },
    },
  })
  try {
    run()
  } finally {
    Object.defineProperty(globalThis, 'window', {
      configurable: true,
      value: originalWindow,
    })
  }
}

describe('websocket auth protocols', () => {
  test('uses only the browser channel subprotocol', () => {
    expect(wsAuthProtocols('mina-chat')).toEqual(['mina-chat'])
  })

  test('does not expose stored browser session tokens in subprotocols', () => withStoredSession(() => {
    expect(wsAuthProtocols('mina-workflow')).toEqual(['mina-workflow'])
  }))
})
