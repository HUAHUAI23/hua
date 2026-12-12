import { describe, expect, test } from 'bun:test'

import { readLenientJson, repairJsonText } from './lenient-json'

const read = (text: string) => {
  const result = readLenientJson(text)
  if (!result.ok) throw new Error(result.error)
  return result
}

describe('lenient JSON', () => {
  test('strict JSON is returned untouched', () => {
    expect(read('[{"tool":"a","args":{"n":1}}]')).toEqual({ ok: true, value: [{ tool: 'a', args: { n: 1 } }], repaired: false })
  })

  test('repairs the slips models make by hand', () => {
    // Trailing commas.
    expect(read('[{"tool":"a","args":{"n":1,},},]').value).toEqual([{ tool: 'a', args: { n: 1 } }])
    // A quote inside Chinese text, and a raw line break inside a string.
    expect(read('{"instruction":"做一条"放松"主题的广告\n竖屏"}').value).toEqual({ instruction: '做一条"放松"主题的广告\n竖屏' })
    // A brace forgotten before the array closes (the "Expected '}'" case).
    expect(read('[{"tool":"compile_shots","args":{"scope":"missing"}]').value).toEqual([{ tool: 'compile_shots', args: { scope: 'missing' } }])
    // Brackets left open at the end.
    expect(read('[{"tool":"a","args":{}}').value).toEqual([{ tool: 'a', args: {} }])
    // An invalid escape and zero-width characters between tokens.
    expect(read('\u200b{"path":"C:\\data"}').value).toEqual({ path: 'C:\\data' })
    expect(read('[{"tool":"a"}]').repaired).toBe(false)
  })

  test('never guesses a value that was cut off', () => {
    expect(repairJsonText('[{"tool":"a","args":{"text":"unfinished')).toBeUndefined()
    expect(repairJsonText('[{"tool":"a","args":{"n":')).toBeUndefined()
    expect(readLenientJson('[{"tool":"a", args: }]').ok).toBe(false)
  })

  test('text inside strings keeps its brackets and commas', () => {
    expect(read('{"a":"x, ]} y",}').value).toEqual({ a: 'x, ]} y' })
  })
})
