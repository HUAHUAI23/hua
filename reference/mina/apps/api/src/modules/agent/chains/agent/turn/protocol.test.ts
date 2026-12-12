import { describe, expect, test } from 'bun:test'

import { ActionStreamSplitter, actionProtocol, parseActionReply, parseActionsOnly, renderEntries, renderNativeEntries } from './protocol'

const stream = (chunks: string[]): string => {
  const splitter = new ActionStreamSplitter()
  return chunks.map(chunk => splitter.push(chunk)).join('')
}

describe('action envelope', () => {
  test('the person sees the text and never the actions block, however the stream is cut', () => {
    const reply = 'Writing the script now.\n\n<actions>\n[{"tool":"write_script","args":{"request":"x"}}]\n</actions>'
    for (const size of [1, 2, 3, 5, 8, 13, 200]) {
      const chunks = reply.match(new RegExp(`[\\s\\S]{1,${size}}`, 'g')) ?? []
      expect(stream(chunks)).toBe('Writing the script now.')
    }
  })

  test('text that only looks like the start of a block is released once it is not one', () => {
    expect(stream(['a <act', 'ors> b'])).toBe('a <actors> b')
    expect(stream(['1 < 2', ' and 3 <', ' 4'])).toBe('1 < 2 and 3 < 4')
  })

  test('parses calls, tolerating a fence and a missing closing tag', () => {
    expect(parseActionReply('Hi')).toEqual({ text: 'Hi', calls: [] })
    expect(parseActionReply('Go.\n<actions>[{"tool":"a","args":{"n":1}},{"tool":"b"}]</actions>')).toEqual({
      text: 'Go.', calls: [{ name: 'a', args: { n: 1 } }, { name: 'b', args: {} }] })
    expect(parseActionReply('<actions>\n```json\n[{"tool":"a","args":{}}]\n```\n').calls).toEqual([{ name: 'a', args: {} }])
    expect(parseActionReply('<actions>{"tool":"solo","args":{"k":"v"}}</actions>').calls).toEqual([{ name: 'solo', args: { k: 'v' } }])
  })

  test('a block that cannot be read is reported and runs nothing', () => {
    const broken = parseActionReply('On it.\n<actions>[{"tool":"a", args: }]</actions>')
    expect(broken.text).toBe('On it.')
    expect(broken.calls).toEqual([])
    expect(broken.problem).toContain('not valid JSON')
    expect(parseActionReply('<actions>[{"args":{}}]</actions>').problem).toContain('no "tool" name')
  })

  test('mechanical slips in the block are repaired instead of losing the calls', () => {
    const repaired = parseActionReply('提交生成。\n<actions>\n[{"tool":"generate_shot_videos","args":{"scope":"all","instruction":"保持"同一人物"外观"}]\n</actions>')
    expect(repaired.calls).toEqual([{ name: 'generate_shot_videos', args: { scope: 'all', instruction: '保持"同一人物"外观' } }])
    expect(repaired.repaired).toBe(true)
    expect(repaired.problem).toBeUndefined()
    // Tag case, a fence around the whole block, arguments as a JSON string, other key spellings.
    const variants = parseActionReply('Go.\n```\n<ACTIONS>\n[{"name":"a","arguments":"{\\"n\\":1}"},]\n</Actions>\n```')
    expect(variants).toEqual({ text: 'Go.', calls: [{ name: 'a', args: { n: 1 } }], repaired: true })
    // Two blocks are both read; a wrapping object is unwrapped.
    expect(parseActionReply('<actions>[{"tool":"a"}]</actions>\n<actions>{"actions":[{"tool":"b"}]}</actions>').calls.map(call => call.name)).toEqual(['a', 'b'])
  })

  test('an unreadable entry is reported on its own and the readable ones still run', () => {
    const partial = parseActionReply('<actions>[{"tool":"a","args":{}},{"args":{}},{"tool":"c","args":"{oops"}]</actions>')
    expect(partial.calls).toEqual([{ name: 'a', args: {} }])
    expect(partial.problem).toContain('Action 2 has no "tool" name.')
    expect(partial.problem).toContain('Action 3 (c) has arguments that are not valid JSON')
  })

  test('the stream hides a block whatever the case of its tag', () => {
    expect(stream(['Now.', '\n<ACT', 'IONS>[{"tool":"a"}]</ACTIONS>'])).toBe('Now.')
  })

  test('the block name in Markdown bold is read as a block when JSON follows it, and the notes after it are never shown', () => {
    // canary 2026-11-25: the opener came as **actions** with the calls after it, and nothing ran.
    expect(parseActionReply('先补电脑资产。**actions**\n[{"tool":"revise_assets","args":{"request":"电脑"}}]\n</actions>')).toEqual({
      text: '先补电脑资产。', calls: [{ name: 'revise_assets', args: { request: '电脑' } }], repaired: true })
    // More often it is followed by the model's own working notes: they are dropped and nothing runs.
    expect(parseActionReply('现在设定风格。**actions**... Need actual syntax. Use extract_assets.')).toEqual({ text: '现在设定风格。', calls: [] })
    expect(parseActionReply('Now. ** Actions: ** nope. Proper.')).toEqual({ text: 'Now.', calls: [] })
    // Ordinary bold text is untouched.
    expect(parseActionReply('The **action** shot comes first.')).toEqual({ text: 'The **action** shot comes first.', calls: [] })
    expect(stream(['Setting the style.', ' **act', 'ions** Need proper block.'])).toBe('Setting the style.')
    expect(stream(['A **bold', '** word'])).toBe('A **bold** word')
  })

  test('an answer asked for the block alone is read with or without the tag, and an empty block declines', () => {
    expect(parseActionsOnly('<actions>\n[{"tool":"a","args":{}}]\n</actions>')).toEqual({ text: '', calls: [{ name: 'a', args: {} }] })
    expect(parseActionsOnly('```json\n[{"tool":"a","args":{"n":1}}]\n```')).toEqual({ text: '', calls: [{ name: 'a', args: { n: 1 } }] })
    expect(parseActionsOnly('<actions>[]</actions>')).toEqual({ text: '', calls: [] })
    expect(parseActionsOnly('[]')).toEqual({ text: '', calls: [] })
    expect(parseActionsOnly('Nothing to run.')).toEqual({ text: '', calls: [] })
    expect(parseActionsOnly('<actions>[{"tool":"a", args: }]</actions>').problem).toContain('not valid JSON')
  })

  test('replies recorded with working notes after the bold block name are shown to the model without them', () => {
    const messages = renderEntries([{ role: 'assistant', text: '先设定风格。**actions** nope. Proper.', calls: [] }])
    expect(messages[0]?.content).toBe('先设定风格。')
  })

  test('renders the transcript with call ids, results and system facts as data', () => {
    const messages = renderEntries([
      { role: 'user', text: 'make an ad' },
      { role: 'assistant', text: 'Starting.', calls: [{ id: 'c1', name: 'write_script', args: { request: 'make an ad' } }] },
      { role: 'tool', results: [{ id: 'c1', name: 'write_script', output: { status: 'ok', summary: 'done' } }] },
      { role: 'context', text: '<state>\nautonomy: auto\n</state>' },
      { role: 'assistant', text: '', calls: [] },
    ])
    expect(messages.map(message => message.role)).toEqual(['user', 'assistant', 'user', 'user'])
    expect(messages[1]?.content).toBe('Starting.\n\n<actions>\n[{"id":"c1","tool":"write_script","args":{"request":"make an ad"}}]\n</actions>')
    expect(messages[2]?.content).toBe('<results>\n[{"id":"c1","tool":"write_script","status":"ok","summary":"done"}]\n</results>')
  })

  test('renders native tool calls and results as provider message parts', () => {
    const messages = renderNativeEntries([
      { role: 'user', text: 'make it' },
      { role: 'assistant', text: 'Working.', calls: [{ id: 'call_1', name: 'write', args: { value: 1 } }] },
      { role: 'tool', results: [{ id: 'call_1', name: 'write', output: { status: 'ok', summary: 'Done.' } }] },
    ])
    expect(messages[1]).toEqual({ role: 'assistant', content: [
      { type: 'text', text: 'Working.' }, { type: 'tool-call', toolCallId: 'call_1', toolName: 'write', input: { value: 1 } },
    ] })
    expect(messages[2]).toEqual({ role: 'tool', content: [
      { type: 'tool-result', toolCallId: 'call_1', toolName: 'write', output: { type: 'json', value: { status: 'ok', summary: 'Done.' } } },
    ] })
  })

  test('a message recorded while a call ran comes after its result, so every call is answered before the next user turn', () => {
    const messages = renderNativeEntries([
      { role: 'user', text: 'make it' },
      { role: 'assistant', text: '', calls: [{ id: 'call_1', name: 'report_blocked', args: {} }] },
      { role: 'context', text: '<notice>\nYou reported the task blocked.\n</notice>' },
      { role: 'tool', results: [{ id: 'call_1', name: 'report_blocked', output: { status: 'ok', summary: 'Blocked.' } }] },
      { role: 'user', text: 'next' },
    ])
    expect(messages.map(message => message.role)).toEqual(['user', 'assistant', 'tool', 'user', 'user'])
    expect(messages[3]).toEqual({ role: 'user', content: '<notice>\nYou reported the task blocked.\n</notice>' })
  })

  test('a call that never got a result does not hold back what follows it', () => {
    const messages = renderNativeEntries([
      { role: 'assistant', text: '', calls: [{ id: 'call_1', name: 'write', args: {} }] },
      { role: 'context', text: 'later' },
    ])
    expect(messages.map(message => message.role)).toEqual(['assistant', 'user'])
  })

  test('the protocol names every tool with its schema, in the session language', () => {
    const tools = [{ name: 'read_demo', description: 'Reads.', inputSchema: { type: 'object', properties: {} } }]
    expect(actionProtocol(tools, 'en')).toContain('<tool name="read_demo">\nReads.\narguments: {"type":"object","properties":{}}\n</tool>')
    expect(actionProtocol(tools, 'zh-Hans')).toContain('## 回复格式')
  })
})
