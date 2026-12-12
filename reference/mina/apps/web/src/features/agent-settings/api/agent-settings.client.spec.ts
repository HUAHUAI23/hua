import { describe, expect, test } from 'bun:test'

const originalFetch = globalThis.fetch
const originalNavigator = globalThis.navigator
const successResponse = () => new Response(JSON.stringify({ success: true }), {
  headers: { 'content-type': 'application/json' },
  status: 200,
})
const deletePromptPackageResponse = () => new Response(JSON.stringify({ deleted: true }), {
  headers: { 'content-type': 'application/json' },
  status: 200,
})
const promptPackageResponse = () => new Response(JSON.stringify({
  item: {
    accountId: 'account_1',
    createdAt: '2026-06-21T00:00:00.000Z',
    description: 'Package description',
    id: 'prompt_package_1',
    isActive: false,
    moduleCount: 0,
    name: 'Package',
    updatedAt: '2026-06-21T00:00:00.000Z',
  },
}), {
  headers: { 'content-type': 'application/json' },
  status: 200,
})
const promptPackageItem = async () => JSON.parse(await promptPackageResponse().text()).item

const promptModulesResponse = async () => new Response(JSON.stringify({
  items: [{
    accountId: 'account_1',
    chainKey: 'conversation.general',
    content: 'Prompt body',
    createdAt: '2026-06-21T00:00:00.000Z',
    id: 'prompt_module_1',
    isEnabled: true,
    locale: 'en',
    name: 'Prompt',
    packageId: 'prompt_package_1',
    sortOrder: 0,
    updatedAt: '2026-06-21T00:00:00.000Z',
  }],
  package: await promptPackageItem(),
}), {
  headers: { 'content-type': 'application/json' },
  status: 200,
})

interface CapturedRequest {
  body?: string | undefined
  method: string
  pathname: string
}

const captureRequests = (responseFor: (request: CapturedRequest) => Promise<Response> | Response) => {
  const requests: CapturedRequest[] = []
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { language: 'en-US', languages: ['en-US'] },
  })
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    const request = {
      body: typeof init?.body === 'string' ? init.body : undefined,
      method: init?.method ?? 'GET',
      pathname: new URL(String(input), 'http://mina.test').pathname,
    }
    requests.push(request)
    return responseFor(request)
  }) as typeof fetch
  return requests
}

describe('agent settings client', () => {
  test('accepts the success response from style profile delete routes', async () => {
    const requests = captureRequests(() => successResponse())
    try {
      const { deleteStyleProfile } = await import('./agent-settings.client')
      const result = await deleteStyleProfile({ id: 'project_1', type: 'project' })

      expect(result).toBeUndefined()
      expect(requests).toEqual([{
        body: undefined,
        method: 'DELETE',
        pathname: '/api/agent/style-profile',
      }])
    } finally {
      globalThis.fetch = originalFetch
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator })
    }
  })

  test('passes prompt package route parameters through the typed client surface', async () => {
    const requests = captureRequests((request) => {
      if (request.pathname.endsWith('/prompt-modules')) return promptModulesResponse()
      if (request.method === 'DELETE') return deletePromptPackageResponse()
      return promptPackageResponse()
    })
    try {
      const {
        activatePromptPackage,
        deletePromptPackage,
        replacePromptPackageModules,
        updatePromptPackage,
      } = await import('./agent-settings.client')

      await updatePromptPackage('prompt_package_1', { name: 'Renamed' })
      await activatePromptPackage('prompt_package_1')
      await replacePromptPackageModules('prompt_package_1', 'conversation.general', {
        items: [{ content: 'Prompt body', isEnabled: true, name: 'Prompt' }],
      })
      await deletePromptPackage('prompt_package_1')

      expect(requests.map(({ method, pathname }) => ({ method, pathname }))).toEqual([
        { method: 'PATCH', pathname: '/api/agent/prompt-packages/prompt_package_1' },
        { method: 'POST', pathname: '/api/agent/prompt-packages/prompt_package_1/activate' },
        {
          method: 'PUT',
          pathname: '/api/agent/prompt-packages/prompt_package_1/chains/conversation.general/prompt-modules',
        },
        { method: 'DELETE', pathname: '/api/agent/prompt-packages/prompt_package_1' },
      ])
      expect(JSON.parse(requests[0]?.body ?? '{}')).toEqual({ name: 'Renamed' })
      expect(JSON.parse(requests[2]?.body ?? '{}')).toEqual({
        items: [{ content: 'Prompt body', isEnabled: true, name: 'Prompt' }],
      })
    } finally {
      globalThis.fetch = originalFetch
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator })
    }
  })
})
