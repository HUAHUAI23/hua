import { expect, test } from 'bun:test'
import { Hono } from 'hono'
import type { HelpStreamEvent } from '@mina/contracts/modules/product-help'

import { streamHelpEventsResponse } from './help.routes'

test('help SSE response keeps anti-buffering headers and sends progress events', async () => {
  let continueTurn: () => void = () => {}
  const paused = new Promise<void>(resolve => { continueTurn = resolve })
  const events: AsyncGenerator<HelpStreamEvent> = (async function* () {
    yield { type: 'progress', messageId: 'answer-1', phase: 'preparing' }
    await paused
    yield { type: 'delta', messageId: 'answer-1', text: 'partial' }
  })()
  const app = new Hono().get('/test', c => streamHelpEventsResponse(c, events))
  const response = await app.request('/test')

  expect(response.headers.get('Content-Type')).toContain('text/event-stream')
  expect(response.headers.get('Cache-Control')).toBe('no-cache, no-transform')
  expect(response.headers.get('X-Accel-Buffering')).toBe('no')
  const reader = response.body!.getReader()
  const first = await reader.read()
  expect(new TextDecoder().decode(first.value)).toContain('"phase":"preparing"')
  continueTurn()
  const rest = await new Response(new ReadableStream({
    async pull(controller) {
      const next = await reader.read()
      if (next.done) controller.close()
      else controller.enqueue(next.value)
    },
    cancel: () => reader.cancel(),
  })).text()
  expect(rest).toContain('"text":"partial"')
})

test('help SSE sends keep-alive comments while waiting for the next event', async () => {
  let continueTurn: () => void = () => {}
  const paused = new Promise<void>(resolve => { continueTurn = resolve })
  const events: AsyncGenerator<HelpStreamEvent> = (async function* () {
    yield { type: 'progress', messageId: 'answer-1', phase: 'generating' }
    await paused
  })()
  const app = new Hono().get('/test', c => streamHelpEventsResponse(c, events, 5))
  const response = await app.request('/test')
  const reader = response.body!.getReader()
  await reader.read()
  const keepAlive = await reader.read()
  expect(new TextDecoder().decode(keepAlive.value)).toContain(': keep-alive')
  continueTurn()
  await reader.cancel()
})
