import { describe, expect, test } from 'bun:test'
import { connect, createServer, type LookupFunction } from 'node:net'
import { EventEmitter } from 'node:events'
import type { request as HttpsRequest } from 'node:https'
import type { IncomingMessage } from 'node:http'

import type { CredentialHttpTransport, SafeCredentialRequest } from './credential-http-transport'
import { createCredentialFetch, createPinnedCredentialLookup, HttpsCredentialHttpTransport } from './credential-http-transport'
import { TrafficMeter } from '../../lib/http/traffic-meter'

describe('credential fetch adapter', () => {
  test('the pinned transport meters each request body under its destination host', async () => {
    const response = Object.assign(new EventEmitter(), { statusCode: 200, complete: false, headers: {} })
    const send = ((_url: unknown, _options: unknown, onResponse: (response: IncomingMessage) => void) => Object.assign(new EventEmitter(), {
      destroy: () => {}, setTimeout: () => {}, write: () => {},
      end: () => queueMicrotask(() => onResponse(response as unknown as IncomingMessage)),
    })) as unknown as typeof HttpsRequest
    const meter = new TrafficMeter()
    const transport = new HttpsCredentialHttpTransport(async () => [{ address: '8.8.8.8', family: 4 }], send, meter)
    const body = JSON.stringify({ model: 'm', messages: [{ role: 'user', content: '你好' }] })
    const incoming = await transport.requestStream({ url: 'https://relay.example.com/v1/chat/completions', method: 'POST', body })
    response.emit('data', Buffer.from('ok')); response.complete = true; response.emit('end')
    await incoming.text()
    expect(meter.drain().top).toEqual([{ key: 'outbound relay.example.com', count: 1, rawBytes: Buffer.byteLength(body), sentBytes: Buffer.byteLength(body) }])
  })
  test('a completed TLS connection may wait for model response headers beyond the connect deadline', async () => {
    const socket = new EventEmitter()
    const response = Object.assign(new EventEmitter(), { statusCode: 200, complete: false, headers: {} })
    let destroyed = false
    const send = ((_url: unknown, _options: unknown, onResponse: (response: IncomingMessage) => void) => {
      const request = Object.assign(new EventEmitter(), {
        destroy: () => { destroyed = true }, setTimeout: () => {}, write: () => {},
        end: () => {
          queueMicrotask(() => { request.emit('socket', socket); socket.emit('secureConnect') })
          setTimeout(() => onResponse(response as unknown as IncomingMessage), 40)
        },
      })
      return request
    }) as unknown as typeof HttpsRequest
    const transport = new HttpsCredentialHttpTransport(async () => [{ address: '8.8.8.8', family: 4 }], send)
    const incoming = await transport.requestStream({ url: 'https://models.example.com/v1', connectTimeoutMs: 15, timeoutMs: 200 })
    response.emit('data', Buffer.from('ok')); response.complete = true; response.emit('end')
    expect(await incoming.text()).toBe('ok'); expect(destroyed).toBe(false)
  })
  test('a TLS handshake that never completes fails early as a request that was not sent', async () => {
    let destroyed = false
    const send = (() => Object.assign(new EventEmitter(), { destroy: () => { destroyed = true }, setTimeout: () => {}, write: () => {}, end: () => {} })) as unknown as typeof HttpsRequest
    const transport = new HttpsCredentialHttpTransport(async () => [{ address: '8.8.8.8', family: 4 }], send)
    await expect(transport.requestStream({ url: 'https://models.example.com/v1', connectTimeoutMs: 10, timeoutMs: 1000 }))
      .rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT', details: { phase: 'connect', failureSource: 'network', requestOutcome: 'not_sent' } })
    expect(destroyed).toBe(true)
  })
  test('a deadline that expires before any answer says the provider never answered', async () => {
    const socket = new EventEmitter()
    const send = (() => {
      const request = Object.assign(new EventEmitter(), {
        destroy: () => {}, setTimeout: () => {}, write: () => {},
        end: () => queueMicrotask(() => { request.emit('socket', socket); socket.emit('secureConnect') }),
      })
      return request
    }) as unknown as typeof HttpsRequest
    const transport = new HttpsCredentialHttpTransport(async () => [{ address: '8.8.8.8', family: 4 }], send)
    await expect(transport.request({ url: 'https://relay.example.com/v1/images/generations', method: 'POST', timeoutMs: 30 }))
      .rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT', responseProgress: { bytesReceived: 0 } })
    const error = await transport.request({ url: 'https://relay.example.com/v1/images/generations', method: 'POST', timeoutMs: 30 }).catch(e => e)
    expect(error.responseProgress.headersAfterMs).toBeUndefined()
  })
  test('a deadline that expires mid-response says when the answer began and how much of it came', async () => {
    const socket = new EventEmitter()
    const response = Object.assign(new EventEmitter(), { statusCode: 200, complete: false, headers: {} })
    const send = ((_url: unknown, _options: unknown, onResponse: (response: IncomingMessage) => void) => {
      const request = Object.assign(new EventEmitter(), {
        destroy: () => {}, setTimeout: () => {}, write: () => {},
        end: () => {
          queueMicrotask(() => { request.emit('socket', socket); socket.emit('secureConnect') })
          setTimeout(() => {
            onResponse(response as unknown as IncomingMessage)
            response.emit('data', Buffer.from('  '))
          }, 10)
        },
      })
      return request
    }) as unknown as typeof HttpsRequest
    const transport = new HttpsCredentialHttpTransport(async () => [{ address: '8.8.8.8', family: 4 }], send)
    const error = await transport.request({ url: 'https://relay.example.com/v1/images/generations', method: 'POST', timeoutMs: 60 }).catch(e => e)
    expect(error).toMatchObject({ code: 'AI_PROVIDER_TIMEOUT', responseProgress: { bytesReceived: 2 } })
    expect(error.responseProgress.headersAfterMs).toBeGreaterThanOrEqual(5)
    expect(error.responseProgress.headersAfterMs).toBeLessThan(60)
  })
  test('the pinned fetch exposes an SSE chunk before the provider closes and enforces limits after headers', async () => {
    const response = Object.assign(new EventEmitter(), { statusCode: 200, complete: false, headers: { 'content-type': 'text/event-stream' } })
    let destroyed = false
    const send = ((_url: unknown, _options: unknown, onResponse: (response: IncomingMessage) => void) => Object.assign(new EventEmitter(), {
      destroy: () => { destroyed = true }, setTimeout: () => {}, write: () => {},
      end: () => queueMicrotask(() => onResponse(response as unknown as IncomingMessage)),
    })) as unknown as typeof HttpsRequest
    const transport = new HttpsCredentialHttpTransport(async () => [{ address: '8.8.8.8', family: 4 }], send)
    const fetcher = createCredentialFetch(transport, { maxResponseBytes: 20, timeoutMs: 1000 })
    const incoming = await fetcher('https://models.example.com/v1')
    const reader = incoming.body!.getReader()
    response.emit('data', Buffer.from('data: first\n\n'))
    expect(new TextDecoder().decode((await reader.read()).value)).toBe('data: first\n\n')
    expect(response.complete).toBe(false)
    response.emit('data', Buffer.from('data: exceeds the configured byte limit\n\n'))
    await expect(reader.read()).rejects.toThrow('response body exceeds')
    expect(destroyed).toBe(true)
  })
  test('pinned lookup works with the runtime all-address socket connection path', async () => {
    const server = createServer(socket => socket.end())
    await new Promise<void>(resolve => server.listen(0, '127.0.0.1', resolve))
    const address = server.address()
    if (!address || typeof address === 'string') throw new Error('Missing test listener')
    // Test the callback contract against the real socket implementation. Production
    // supplies only addresses that have passed resolveCredentialEndpoint validation.
    const lookup = createPinnedCredentialLookup([{ address: '127.0.0.1', family: 4 }])
    const requestedModes: Array<boolean | undefined> = []
    const socket = connect({
      host: 'does-not-resolve.invalid', port: address.port, autoSelectFamily: true,
      lookup: (hostname, options, callback) => { requestedModes.push(options.all); lookup(hostname, options, callback) },
    })
    try {
      await new Promise<void>((resolve, reject) => {
        socket.once('connect', resolve); socket.once('error', reject)
        socket.setTimeout(1000, () => socket.destroy(new Error('Test socket timed out')))
      })
      expect(requestedModes).toEqual([true])
      expect(socket.remoteAddress).toBe('127.0.0.1')
    } finally {
      socket.destroy()
      await new Promise<void>((resolve, reject) => server.close(error => error ? reject(error) : resolve()))
    }
  })

  test('pinned lookup supports single-address and family-filtered callbacks without a new DNS query', () => {
    const lookup = createPinnedCredentialLookup([{ address: '8.8.8.8', family: 4 }, { address: '2606:4700:4700::1111', family: 6 }])
    const replies: Array<Parameters<Parameters<LookupFunction>[2]>> = []
    const callback: Parameters<LookupFunction>[2] = (...args) => { replies.push(args) }
    lookup('provider.example', {}, callback)
    lookup('provider.example', { all: true }, callback)
    lookup('provider.example', { all: true, family: 6 }, callback)
    expect(replies).toEqual([
      [null, '8.8.8.8', 4],
      [null, [{ address: '8.8.8.8', family: 4 }, { address: '2606:4700:4700::1111', family: 6 }]],
      [null, [{ address: '2606:4700:4700::1111', family: 6 }]],
    ])
  })

  test('forwards buffered POST requests and enforces transport limits', async () => {
    const requests: SafeCredentialRequest[] = []
    const transport: CredentialHttpTransport = {
      async request(input) {
        requests.push(input)
        return {
          status: 201,
          headers: { 'content-type': 'application/json' },
          body: Buffer.from('{"ok":true}'),
        }
      },
    }
    const credentialFetch = createCredentialFetch(transport, {
      maxResponseBytes: 4_096,
      timeoutMs: 2_500,
    })
    const response = await credentialFetch('https://models.example.com/v1/chat/completions', {
      method: 'POST',
      headers: {
        authorization: 'Bearer secret',
        'content-length': '999999',
        host: 'metadata.internal',
      },
      body: '{"model":"writer"}',
    })

    expect(response.status).toBe(201)
    expect(await response.json()).toEqual({ ok: true })
    expect(requests[0]).toMatchObject({
      url: 'https://models.example.com/v1/chat/completions',
      method: 'POST',
      timeoutMs: 2_500,
      maxRequestBytes: 1_048_576,
      maxResponseBytes: 4_096,
      headers: { authorization: 'Bearer secret' },
    })
    expect(Buffer.from(requests[0]!.body!).toString('utf8')).toBe('{"model":"writer"}')

    await credentialFetch(new Request('https://models.example.com/v1/responses', {
      method: 'POST',
      body: '{"input":"hello"}',
    }))
    expect(Buffer.from(requests[1]!.body!).toString('utf8')).toBe('{"input":"hello"}')
  })

  test('rejects methods and streaming bodies outside the safe transport contract', async () => {
    const credentialFetch = createCredentialFetch({
      async request() {
        throw new Error('should not execute')
      },
    })

    await expect(credentialFetch('https://models.example.com/v1', { method: 'DELETE' }))
      .rejects.toThrow('method DELETE is not allowed')
    await expect(credentialFetch('https://models.example.com/v1', {
      method: 'POST',
      body: new Blob(['streaming-not-buffered']),
    })).rejects.toThrow('only accepts buffered request bodies')

    const boundedFetch = createCredentialFetch({
      async request() {
        throw new Error('should not execute')
      },
    }, { maxRequestBytes: 4 })
    await expect(boundedFetch(new Request('https://models.example.com/v1', {
      method: 'POST', body: 'oversized',
    }))).rejects.toThrow('request body exceeds the configured limit')
  })

  test('applies the request deadline and cancellation while DNS is resolving', async () => {
    const neverResolves = () => new Promise<Array<{ address: string; family: number }>>(() => undefined)
    const transport = new HttpsCredentialHttpTransport(neverResolves)
    await expect(transport.request({
      url: 'https://models.example.com/v1',
      timeoutMs: 5,
    })).rejects.toMatchObject({ code: 'AI_PROVIDER_TIMEOUT', details: { phase: 'connect', failureSource: 'network', requestOutcome: 'not_sent' } })

    const controller = new AbortController()
    const pending = transport.request({
      url: 'https://models.example.com/v1',
      timeoutMs: 1_000,
      signal: controller.signal,
    })
    controller.abort(new Error('caller stopped'))
    await expect(pending).rejects.toThrow('caller stopped')
  })

  for (const reason of ['close', 'aborted', 'error', 'timeout', 'cancel'] as const) test(`a buffered response settles after ${reason}, even when destroy emits no error`, async () => {
    const response = Object.assign(new EventEmitter(), { statusCode: 200, complete: false, headers: {} })
    const controller = new AbortController()
    let destroyed = false
    const send = ((_url: unknown, _options: unknown, onResponse: (response: IncomingMessage) => void) => Object.assign(new EventEmitter(), {
      destroy: () => { destroyed = true }, setTimeout: () => {}, write: () => {},
      end: () => queueMicrotask(() => {
        onResponse(response as unknown as IncomingMessage)
        if (reason === 'cancel') controller.abort(new Error('Test cancellation'))
        else if (reason !== 'timeout') response.emit(reason, new Error('Test response failure'))
      }),
    })) as unknown as typeof HttpsRequest
    const transport = new HttpsCredentialHttpTransport(async () => [{ address: '8.8.8.8', family: 4 }], send)
    const pending = transport.request({ url: 'https://models.example.com/v1', timeoutMs: 25, signal: controller.signal })
    await expect(pending).rejects.toThrow()
    expect(destroyed).toBe(true)
  })
})
