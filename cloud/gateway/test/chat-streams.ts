/** Provider streams in recorded wire formats. Usage stays within the limits `billing-fixture.ts` freezes. */

export const sse = (...frames: (object | string)[]) =>
  frames.map(frame => `data: ${typeof frame === 'string' ? frame : JSON.stringify(frame)}\n\n`).join('')

const openai = (choices: object[], extra: object = {}) => ({
  id: 'chatcmpl-Abc123', object: 'chat.completion.chunk', created: 1766540000, model: 'vendor-model-2026',
  service_tier: 'default', system_fingerprint: 'fp_vendor', choices, usage: null, ...extra,
})
const delta = (fields: object, finish_reason: string | null = null) =>
  openai([{ index: 0, delta: fields, logprobs: null, finish_reason }])
const tool = (index: number, fields: object) => delta({ tool_calls: [{ index, ...fields }] })

export const usage = {
  prompt_tokens: 12, completion_tokens: 7, total_tokens: 19, prompt_tokens_details: { cached_tokens: 4 },
}
export const finalUsage = openai([], { usage })
export const hello = delta({ role: 'assistant', content: '你好' })
export const stopped = delta({}, 'stop')

export const text = sse(hello, delta({ content: '，画布🎬' }), stopped, finalUsage, '[DONE]')

export const tools = sse(
  delta({ role: 'assistant', content: null }),
  tool(0, { id: 'call_a', type: 'function', function: { name: 'canvas_read', arguments: '' } }),
  tool(0, { function: { arguments: '{"canvas":' } }),
  tool(1, { id: 'call_b', type: 'function', function: { name: 'canvas_list', arguments: '{}' } }),
  tool(0, { function: { arguments: '"主"}' } }),
  delta({}, 'tool_calls'), finalUsage, '[DONE]')

/** CRLF, comments, reasoning text, running usage totals, omitted fields and no closing `[DONE]`. */
export const relay = [
  ': keep-alive', '',
  'data: {"id":"relay-1","choices":[{"delta":{"role":"","reasoning_content":"secret plan"}}],"usage":{"prompt_tokens":12,"completion_tokens":1}}', '',
  'data: {"id":"relay-1","choices":[{"index":0,"delta":{"content":"ok"},"finish_reason":""}],"usage":{"prompt_tokens":12,"completion_tokens":2}}', '',
  'data: {"id":"relay-1","choices":[{"index":0,"delta":null,"finish_reason":"stop"}],"usage":{"prompt_tokens":12,"completion_tokens":7}}', '', '',
].join('\r\n')
