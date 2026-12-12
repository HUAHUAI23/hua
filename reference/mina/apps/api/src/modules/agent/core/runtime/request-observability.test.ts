import { describe, expect, test } from 'bun:test'
import type { ModelMessage } from 'ai'

import { requestComposition } from './llm-stream'
import { serializeModelMessages } from './llm-trace'

const messages: ModelMessage[] = [
  { role: 'user', content: 'make it' },
  { role: 'assistant', content: [{ type: 'text', text: 'Reading.' }, { type: 'tool-call', toolCallId: 'c1', toolName: 'read_ref', input: { layers: ['cast'] } }] },
  { role: 'tool', content: [{ type: 'tool-result', toolCallId: 'c1', toolName: 'read_ref', output: { type: 'json', value: { text: '参考片'.repeat(3_000) } } }] },
]

describe('what a request was made of', () => {
  test('tool calls and results are counted, not left out', () => {
    const composition = requestComposition('system', messages, [{ name: 'read_ref' }])
    expect(composition).toMatchObject({ system: 6, messages: 'make it'.length + 'Reading.'.length, media: 0 })
    expect(composition.toolCalls).toBeGreaterThan(0)
    expect(composition.toolResults).toBeGreaterThan(9_000)
    expect(composition.tools).toBeGreaterThan(0)
  })

  test('the trace keeps tool calls and the opening of tool results as text', () => {
    const trace = serializeModelMessages(messages)
    expect(trace[1]?.parts[1]).toMatchObject({ type: 'tool-call', text: expect.stringContaining('"layers":["cast"]') })
    const result = trace[2]?.parts[0]
    expect(result?.text).toContain('read_ref c1')
    expect(result?.note).toContain('characters; the first 4000 are kept')
  })
})
