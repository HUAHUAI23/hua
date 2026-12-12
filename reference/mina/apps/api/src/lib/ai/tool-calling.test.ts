import { describe, expect, test } from 'bun:test'
import { APICallError } from 'ai'
import { MockLanguageModelV3, simulateReadableStream } from 'ai/test'

import { isToolCallingRejection, probeToolCalling } from './tool-calling'

const rejection = (status: number, message: string) => new APICallError({ message, url: 'https://relay.example/v1/chat/completions', requestBodyValues: {},
  statusCode: status, responseBody: JSON.stringify({ error: { message, param: 'tools' } }) })

const usage = { inputTokens: { total: 1, noCache: 1, cacheRead: undefined, cacheWrite: undefined }, outputTokens: { total: 1, text: 1, reasoning: undefined } }
const streamOf = (chunks: unknown[]) => new MockLanguageModelV3({ doStream: async () => ({
  stream: simulateReadableStream({ chunks: chunks as never[], initialDelayInMs: null, chunkDelayInMs: null }) }) })

describe('native tool calling', () => {
  test('only a definitive rejection of the tools parameter counts', () => {
    expect(isToolCallingRejection(rejection(400, 'tools is not supported for this model'))).toBe(true)
    expect(isToolCallingRejection(rejection(422, 'Unrecognized request argument supplied: tool_choice'))).toBe(true)
    expect(isToolCallingRejection(new Error('wrapped', { cause: rejection(400, 'function calling is not enabled') }))).toBe(true)
    expect(isToolCallingRejection(rejection(429, 'tools are not available right now'))).toBe(false)
    expect(isToolCallingRejection(rejection(400, 'max_tokens is too large'))).toBe(false)
    expect(isToolCallingRejection(new Error('socket closed'))).toBe(false)
    // What was sent was invalid; that says nothing about whether the route takes tools.
    expect(isToolCallingRejection(rejection(400, "Invalid 'tools[13].name': string does not match pattern."))).toBe(false)
    expect(isToolCallingRejection(rejection(400, "Invalid parameter: messages with role 'tool' must be a response to a preceding message with 'tool_calls'."))).toBe(false)
    expect(isToolCallingRejection(rejection(400, "Invalid schema for function 'write_script': array schema missing items."))).toBe(false)
  })

  test('the first request names the probe tool as the one to call; a route that drops tools answers it in words, and so does a second request', async () => {
    const choices: unknown[] = []
    const model = new MockLanguageModelV3({ doStream: async options => {
      choices.push(options.toolChoice)
      return { stream: simulateReadableStream({ chunks: [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Sure.' }, { type: 'text-end', id: 't' },
        { type: 'finish', finishReason: { raw: 'stop', unified: 'stop' }, usage }] as never[], initialDelayInMs: null, chunkDelayInMs: null }) }
    } })
    expect(await probeToolCalling(model)).toBe('unsupported')
    expect(choices).toEqual([{ type: 'tool', toolName: 'probe_tool' }, { type: 'auto' }])
  })

  test('a provider that refuses the forced choice itself is asked again with the choice left to the model', async () => {
    const choiceRejection = new APICallError({ message: 'tool_choice of type "tool" is not supported', url: 'https://relay.example/v1/chat/completions', requestBodyValues: {},
      statusCode: 400, responseBody: JSON.stringify({ error: { message: 'tool_choice of type "tool" is not supported', param: 'tool_choice' } }) })
    const choices: unknown[] = []
    const model = new MockLanguageModelV3({ doStream: async options => {
      choices.push(options.toolChoice)
      if (options.toolChoice?.type === 'tool') throw choiceRejection
      return { stream: simulateReadableStream({ chunks: [{ type: 'tool-call', toolCallId: 'c1', toolName: 'probe_tool', input: '{"value":"probe"}' },
        { type: 'finish', finishReason: { raw: 'tool_calls', unified: 'tool-calls' }, usage }] as never[], initialDelayInMs: null, chunkDelayInMs: null }) }
    } })
    expect(await probeToolCalling(model)).toBe('supported')
    expect(choices).toEqual([{ type: 'tool', toolName: 'probe_tool' }, { type: 'auto' }])
  })

  test('one plain answer is not a verdict: the probe asks again, and only two in a row read as unsupported', async () => {
    const replies = [
      [{ type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'Sure.' }, { type: 'text-end', id: 't' }, { type: 'finish', finishReason: { raw: 'stop', unified: 'stop' }, usage }],
      [{ type: 'tool-call', toolCallId: 'c1', toolName: 'probe_tool', input: '{"value":"probe"}' }, { type: 'finish', finishReason: { raw: 'tool_calls', unified: 'tool-calls' }, usage }],
    ]
    let calls = 0
    const model = new MockLanguageModelV3({ doStream: async () => ({ stream: simulateReadableStream({ chunks: replies[calls++]! as never[], initialDelayInMs: null, chunkDelayInMs: null }) }) })
    expect(await probeToolCalling(model)).toBe('supported')
    expect(calls).toBe(2)
  })

  test('the probe reads a call as supported, a plain answer as unsupported, and a cut-off or failure as unknown', async () => {
    expect(await probeToolCalling(streamOf([
      { type: 'tool-call', toolCallId: 'c1', toolName: 'probe_tool', input: '{"value":"probe"}' },
      { type: 'finish', finishReason: { raw: 'tool_calls', unified: 'tool-calls' }, usage },
    ]))).toBe('supported')
    expect(await probeToolCalling(streamOf([
      { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'probe_tool("probe")' }, { type: 'text-end', id: 't' },
      { type: 'finish', finishReason: { raw: 'stop', unified: 'stop' }, usage },
    ]))).toBe('unsupported')
    expect(await probeToolCalling(streamOf([
      { type: 'text-start', id: 't' }, { type: 'text-delta', id: 't', delta: 'thinking' }, { type: 'text-end', id: 't' },
      { type: 'finish', finishReason: { raw: 'length', unified: 'length' }, usage },
    ]))).toBe('unknown')
    expect(await probeToolCalling(new MockLanguageModelV3({ doStream: async () => { throw rejection(400, 'tools is not supported') } }))).toBe('unsupported')
    expect(await probeToolCalling(new MockLanguageModelV3({ doStream: async () => { throw new Error('socket closed') } }))).toBe('unknown')
  })
})
