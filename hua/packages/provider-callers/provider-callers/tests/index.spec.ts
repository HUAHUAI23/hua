import { describe, expect, it, vi } from 'vitest'
import { createHttpTransport, type ProviderCallContext } from '../src/index.ts'

describe('provider caller transport', () => {
  it('uses the injected Fetch implementation', async () => {
    const response = new Response('{"ok":true}', { status: 200 })
    const fetchImpl: typeof fetch = vi.fn(async () => response)
    const transport = createHttpTransport(fetchImpl)
    await expect(transport.request('https://example.test/v1/images', { method: 'POST' })).resolves.toBe(response)
    expect(fetchImpl).toHaveBeenCalledWith('https://example.test/v1/images', { method: 'POST' })
  })

  it('keeps the caller context runtime-neutral', () => {
    const context: ProviderCallContext = {
      connectionId: '018f2f4e-7a50-7cc0-8a12-0d8d4ef0b002' as never,
      source: 'byok',
      transport: createHttpTransport(fetch),
    }
    expect(context.source).toBe('byok')
    expect(context.transport).toHaveProperty('request')
  })
})
