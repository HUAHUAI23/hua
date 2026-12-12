import { describe, expect, test } from 'bun:test'

const originalFetch = globalThis.fetch
const originalNavigator = globalThis.navigator
const successResponse = () => new Response(JSON.stringify({ success: true }), {
  headers: { 'content-type': 'application/json' },
  status: 200,
})

const captureRequests = () => {
  const requests: Array<{ method: string; pathname: string }> = []
  Object.defineProperty(globalThis, 'navigator', {
    configurable: true,
    value: { language: 'en-US', languages: ['en-US'] },
  })
  globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
    requests.push({
      method: init?.method ?? 'GET',
      pathname: new URL(String(input), 'http://mina.test').pathname,
    })
    return successResponse()
  }) as typeof fetch
  return requests
}

describe('story asset client', () => {
  test('accepts the success response from image delete routes', async () => {
    const requests = captureRequests()
    try {
      const { deleteStoryAssetImage } = await import('./story-assets.client')
      const result = await deleteStoryAssetImage('asset_1', 'image_1')

      expect(result).toBeUndefined()
      expect(requests).toEqual([{
        method: 'DELETE',
        pathname: '/api/story-assets/asset_1/images/image_1',
      }])
    } finally {
      globalThis.fetch = originalFetch
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator })
    }
  })

  test('accepts the success response from voice delete routes', async () => {
    const requests = captureRequests()
    try {
      const { deleteStoryAssetVoice } = await import('./story-assets.client')
      const result = await deleteStoryAssetVoice('asset_1', 'voice_1')

      expect(result).toBeUndefined()
      expect(requests).toEqual([{
        method: 'DELETE',
        pathname: '/api/story-assets/asset_1/voices/voice_1',
      }])
    } finally {
      globalThis.fetch = originalFetch
      Object.defineProperty(globalThis, 'navigator', { configurable: true, value: originalNavigator })
    }
  })
})
