import { expect, test } from 'bun:test'
import { z } from 'zod'
import { jsonOutputParser, parseJsonValue, unwrapJsonFence } from './json-output'

test('JSON wrappers preserve string data and behave identically across both workbenches', () => {
  const value = { text: '甲：不要改这里。\r\n```js\n{}\n```', number: 3 }
  for (const wrap of [(text: string) => text, (text: string) => `\uFEFF \n\`\`\`json\n${text}\n\`\`\` \n`,
    (text: string) => `\`\`\`JSON\r\n${text}\r\n\`\`\``, (text: string) => `\`\`\`\n${text}\n\`\`\``]) {
    expect(parseJsonValue(wrap(JSON.stringify(value)))).toEqual({ ok: true, value })
  }
})

test('invalid, truncated, multiple and narrated outputs remain invalid', () => {
  for (const raw of ['{"text":', '{"text":"x",}', '{} {}', 'Here is JSON: {}', '```json\n{}\n```\n```json\n{}\n```']) {
    expect(parseJsonValue(raw).ok).toBe(false)
  }
  const parse = jsonOutputParser(z.object({ episodes: z.array(z.object({ startLine: z.number().int().positive() })) }).strict())
  const result = parse('{"episodes":[{"startLine":0}]}')
  expect(result.ok).toBe(false)
  if (!result.ok) expect(result.errors[0]).toContain('episodes.0.startLine')
  expect(parse('{"episodes":[],"script":"rewrite"}').ok).toBe(false)
})

test('invisible marks around the JSON are transport noise', () => {
  expect(unwrapJsonFence('\u200b {"a":1}\ufeff')).toBe('{"a":1}')
})
