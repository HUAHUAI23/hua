import { access } from 'node:fs/promises'
import { createServer } from 'node:http'
import { describe, expect, it } from 'vitest'
import { createEnvironment } from '../src/environment.ts'
import { listenLoopback } from '../src/http-server.ts'
import { bytesResponse, createMockHttpServer, createTestEnvironment, jsonResponse } from '../src/index.ts'

describe('@hua/test-support', () => {
  it('creates separate homes and real SQLite databases without changing process.env', async () => {
    const originalHome = process.env.HUA_HOME
    const first = await createTestEnvironment()
    const second = await createTestEnvironment()
    try {
      expect(first.home).not.toBe(second.home)
      expect(first.databasePath).not.toBe(second.databasePath)
      expect(first.home).toMatch(/hua-test-/)
      expect(first.databasePath).toMatch(/hua-db-test-/)
      expect(process.env.HUA_HOME).toBe(originalHome)
      first.database.read((session) => {
        expect(session.get('PRAGMA integrity_check')?.integrity_check).toBe('ok')
      })
    } finally {
      await Promise.all([first.cleanup(), second.cleanup()])
    }
    await expect(access(first.home)).rejects.toThrow()
    await expect(access(first.databasePath)).rejects.toThrow()
  })

  it('removes the temporary home when SQLite startup fails', async () => {
    const original = process.env.HUA_HOME
    let home = ''
    await expect(createEnvironment((directory) => {
      home = directory
      throw new Error('simulated SQLite startup failure')
    })).rejects.toThrow('simulated SQLite startup failure')
    expect(process.env.HUA_HOME).toBe(original)
    await expect(access(home)).rejects.toThrow()
  })

  it('rejects an occupied port and releases the failed server setup', async () => {
    const blocker = createServer()
    const occupied = await listenLoopback(blocker)
    const unavailable = createServer()
    try {
      await expect(listenLoopback(unavailable, occupied.port)).rejects.toMatchObject({ code: 'EADDRINUSE' })
      expect(unavailable.listening).toBe(false)
    } finally {
      await new Promise<void>((resolve, reject) => {
        blocker.close((error) => {
          if (error === undefined) resolve()
          else reject(error)
        })
      })
    }
  })

  it('serves dynamic JSON and byte routes on an ephemeral loopback port', async () => {
    const server = await createMockHttpServer()
    try {
      const removeJson = server.route('get', '/json', (_request, response) => {
        jsonResponse(response, { ok: true })
      })
      server.route('GET', '/bytes', (_request, response) => {
        bytesResponse(response, Uint8Array.from([1, 2, 3]), 'image/png')
      })
      const json = await fetch(`${server.baseUrl}/json?ignored=query`)
      expect(json.status).toBe(200)
      expect(await json.json()).toEqual({ ok: true })
      const bytes = await fetch(`${server.baseUrl}/bytes`)
      expect(bytes.headers.get('content-type')).toBe('image/png')
      expect([...new Uint8Array(await bytes.arrayBuffer())]).toEqual([1, 2, 3])
      removeJson()
      expect((await fetch(`${server.baseUrl}/json`)).status).toBe(404)
    } finally {
      await server.cleanup()
    }
    await expect(fetch(`${server.baseUrl}/json`)).rejects.toThrow()
    await server.cleanup()
  })

  it('returns a bounded error response when a route handler throws', async () => {
    const server = await createMockHttpServer()
    try {
      server.route('GET', '/failure', () => { throw new Error('test failure') })
      const response = await fetch(`${server.baseUrl}/failure`)
      expect(response.status).toBe(500)
      expect(await response.json()).toEqual({ error: 'handler_failed' })
    } finally {
      await server.cleanup()
    }
  })
})
