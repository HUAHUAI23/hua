import { describe, expect, test } from 'bun:test'
import { stat } from 'node:fs/promises'

describe.skipIf(process.env.MINA_OFFLINE_TEST !== 'true')('offline test boundary', () => {
  test('environment files are masked and no inherited provider key is present', async () => {
    const masked = await stat(new URL('../../../../.env', import.meta.url)).catch(error => {
      if (error.code === 'ENOENT') return undefined
      throw error
    })
    if (masked) expect(masked.isCharacterDevice()).toBe(true)
    const names = Object.keys(process.env).filter(name => /(?:API_KEY|ACCESS_KEY|SECRET_KEY)$/.test(name))
    expect(names).toEqual([])
    expect(process.env.MINA_DATABASE_URL).toBe('postgres://mina_test@127.0.0.1:55439/postgres')
  })
  test('local mock traffic works while a documentation-only external address has no route', async () => {
    const server = Bun.serve({ hostname: '127.0.0.1', port: 0, fetch: () => new Response('synthetic') })
    try {
      expect(await (await fetch(`http://127.0.0.1:${server.port}`)).text()).toBe('synthetic')
      await expect(fetch('http://192.0.2.1:443', { signal: AbortSignal.timeout(500) })).rejects.toThrow()
    } finally { await server.stop(true) }
  })
})
