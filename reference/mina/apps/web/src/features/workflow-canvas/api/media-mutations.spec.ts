import { describe, expect, test } from 'bun:test'

const originalFetch = globalThis.fetch
const originalNavigator = globalThis.navigator
const originalWindow = globalThis.window

const storedSession = {
  session: {
    expiresAt: '2999-01-01T00:00:00.000Z',
    id: 'session_1',
    token: 'session-token-with-enough-length-for-auth-schema',
    userId: 'user_1',
  },
  user: {
    createdAt: '2026-06-24T00:00:00.000Z',
    email: 'editor@example.test',
    id: 'user_1',
    role: 'user',
    updatedAt: '2026-06-24T00:00:00.000Z',
  },
}

const installStoredSession = () => {
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: {
      localStorage: {
        getItem: (key: string) => key === 'mina.auth.session' ? JSON.stringify(storedSession) : null,
        removeItem: () => {},
        setItem: () => {},
      },
    },
  })
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: {
      language: 'en-US',
      languages: ['en-US'],
    },
  })
}

const restoreGlobals = () => {
  globalThis.fetch = originalFetch
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: originalNavigator,
  })
  Object.defineProperty(globalThis, 'window', {
    configurable: true,
    value: originalWindow,
  })
}

const mediaResponse = () => new Response(JSON.stringify({
  item: {
    accountId: 'account_owner',
    bucket: 'media',
    byteSize: 3,
    createdAt: '2026-06-24T00:00:00.000Z',
    createdByUserId: 'user_1',
    id: 'media_1',
    kind: 'image',
    mimeType: 'image/png',
    origin: 'user_upload',
    purpose: 'workflow_slot',
    retention: 'project_scoped',
    status: 'ready',
    storageKey: 'users/account_owner/media/media_1/original.png',
    updatedAt: '2026-06-24T00:00:00.000Z',
    url: 'fake://media/media_1',
    workflowId: 'workflow_1',
  },
}), {
  headers: { 'content-type': 'application/json' },
  status: 201,
})

describe('workflow media mutations', () => {
  test('keeps auth headers when adding the shared canvas workflow preflight header', async () => {
    try {
      installStoredSession()
      let capturedInit: RequestInit | undefined
      globalThis.fetch = (async (_input: RequestInfo | URL, init?: RequestInit) => {
        capturedInit = init
        return mediaResponse()
      }) as typeof fetch
      const { uploadMediaObject } = await import('./media-mutations')

      await uploadMediaObject(new File([new Uint8Array([1, 2, 3])], 'input.png', { type: 'image/png' }), {
        workflowId: 'workflow_1',
      })

      const headers = new Headers(capturedInit?.headers)
      expect(headers.get('authorization')).toBe(`Bearer ${storedSession.session.token}`)
      expect(headers.get('x-mina-workflow-id')).toBe('workflow_1')
    } finally {
      restoreGlobals()
    }
  })
})
