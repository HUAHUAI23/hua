import { afterEach, describe, expect, test } from 'bun:test'

import { VolcengineProviderClient, videoTaskFailure } from './client'

const originalFetch = globalThis.fetch
const client = () => new VolcengineProviderClient({
  apiBaseUrl: 'https://relay.example/api/v3',
  apiKey: 'key',
})
const respondWith = (body: string, init: ResponseInit) => {
  globalThis.fetch = (async () => new Response(body, init)) as unknown as typeof fetch
}

afterEach(() => { globalThis.fetch = originalFetch })

describe('VolcengineProviderClient error handling', () => {
  test('keeps the status code and message when a relay rejects credentials in plain text', async () => {
    respondWith('Request denied by Key Auth check. Invalid credentials.', { status: 401 })

    await expect(client().createVideoTask('doubao-seedance-2-5-260628', {})).rejects.toMatchObject({
      message: 'Request denied by Key Auth check. Invalid credentials.',
      statusCode: 401,
    })
  })

  test('summarizes an HTML error page instead of failing to parse it', async () => {
    respondWith(`<!DOCTYPE html>\n<html>\n<head><title>404</title></head>\n${'<p>filler</p>\n'.repeat(80)}</html>`, {
      status: 404,
      headers: { 'content-type': 'text/html' },
    })

    const error = await client().getVideoTask('cgt-1', 'doubao-seedance-2-5-260628').catch((failure: unknown) => failure)

    expect(error).toMatchObject({ statusCode: 404 })
    expect((error as Error).message.length).toBeLessThanOrEqual(300)
    expect((error as Error).message).toStartWith('<!DOCTYPE html>')
  })

  test('reads the Volcengine error shape that puts code and message at the top level', async () => {
    respondWith(JSON.stringify({ code: 'InvalidApiKey', message: 'No API-key provided.', request_id: 'req-1' }), { status: 401 })

    await expect(client().createVideoTask('doubao-seedance-2-5-260628', {})).rejects.toMatchObject({
      code: 'InvalidApiKey',
      message: 'No API-key provided.',
      statusCode: 401,
    })
  })

  test('keeps a non-numeric upstream code verbatim rather than turning it into NaN', async () => {
    respondWith(JSON.stringify({ error: { code: 'task_not_found', message: 'video task not found', type: 'invalid_request_error' } }), { status: 422 })

    await expect(client().getVideoTask('cgt-missing', 'doubao-seedance-2-5-260628')).rejects.toMatchObject({
      code: 'task_not_found',
      message: 'video task not found',
      statusCode: 422,
    })
  })

  test('reports a successful response that is not JSON instead of returning it', async () => {
    respondWith('accepted', { status: 200 })

    await expect(client().createVideoTask('doubao-seedance-2-5-260628', {})).rejects.toMatchObject({
      message: 'Volcengine API returned a non-JSON response: accepted',
      statusCode: 200,
    })
  })

  test('still fails on an error nested in an otherwise successful body', async () => {
    respondWith(JSON.stringify({ error: { code: 50411, message: 'input image is not allowed' } }), { status: 200 })

    await expect(client().generateImages('doubao-seedream-4-5-251128', {})).rejects.toMatchObject({
      code: 50411,
      message: 'input image is not allowed',
    })
  })

  test('returns a failed task with its error to the caller instead of throwing it as a failed request', async () => {
    const verdict = 'The request failed because the output video may be related to copyright restrictions. Request id: 0217933689080850000ffffac18033c80af9e'
    respondWith(JSON.stringify({ id: 'vidtask_1', status: 'failed', error: { code: 'upstream_create_failed', message: verdict } }), { status: 200 })

    const task = await client().getVideoTask('vidtask_1', 'doubao-seedance-2-0')

    expect(task).toMatchObject({ status: 'failed', error: { code: 'upstream_create_failed', message: verdict } })
    expect(videoTaskFailure(task, 'Seedance')).toEqual({ code: 'upstream_create_failed', message: verdict, providerStatus: 'failed' })
  })

  test('a task answer with only an error is a failed task, unless it asks to come back later', () => {
    expect(videoTaskFailure({ error: { code: 'failed', message: 'blocked by review' } }, 'Seedance'))
      .toEqual({ code: 'failed', message: 'blocked by review', providerStatus: 'failed' })
    expect(() => videoTaskFailure({ error: { code: 'rate_limited', message: 'Too many requests, try again later' } }, 'Seedance'))
      .toThrow('Too many requests')
    expect(videoTaskFailure({ status: 'running' }, 'Seedance')).toBeUndefined()
    expect(videoTaskFailure({ status: 'expired' }, 'Seedance')).toEqual({ code: 'VOLCENGINE_EXPIRED', message: 'Seedance task expired.', providerStatus: 'expired' })
  })

  test('keeps the request id from the response headers on a failed request', async () => {
    respondWith(JSON.stringify({ error: { code: 'ModelNotOpen', message: 'not open' } }), { status: 404, headers: { 'x-request-id': 'req-abc-123' } })

    await expect(client().createVideoTask('doubao-seedance-2-5-260628', {})).rejects.toMatchObject({ requestId: 'req-abc-123', statusCode: 404 })
  })

  test('returns the payload when the call succeeds', async () => {
    respondWith(JSON.stringify({ id: 'cgt-1', output: { task_id: 'cgt-1', task_status: 'PENDING' } }), { status: 200 })

    expect(await client().createVideoTask('doubao-seedance-2-5-260628', {})).toMatchObject({ id: 'cgt-1' })
  })
})

describe('VolcengineProviderClient addresses', () => {
  test('sends a relay path to the root of its host and the rest below the address', async () => {
    const urls: string[] = []
    globalThis.fetch = (async (url: string) => {
      urls.push(url)
      return new Response(JSON.stringify(url.endsWith('/videos/generations') ? { id: 'cgt-1' } : { id: 'cgt-1', status: 'running', data: [] }), { status: 200 })
    }) as unknown as typeof fetch
    const relay = new VolcengineProviderClient({
      apiBaseUrl: 'https://relay.example/volcengine/v3', apiKey: 'key',
      endpoints: { videoCreate: '/v1/videos/generations', videoQuery: '/v1/videos/generations/{id}' },
    })

    await relay.createVideoTask('seedance-2.0', {})
    await relay.getVideoTask('cgt-1', 'seedance-2.0')
    await relay.generateImages('seedream-5.0', {})

    expect(urls).toEqual([
      'https://relay.example/v1/videos/generations',
      'https://relay.example/v1/videos/generations/cgt-1',
      'https://relay.example/volcengine/v3/images/generations',
    ])
  })
})

