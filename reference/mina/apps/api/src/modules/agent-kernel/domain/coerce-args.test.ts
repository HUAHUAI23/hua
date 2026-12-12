import { describe, expect, test } from 'bun:test'
import { z } from 'zod'

import { coerceArgs } from './coerce-args'

const schema = z.object({
  seconds: z.number().int().positive(),
  draft: z.boolean().optional(),
  shots: z.union([z.literal('all'), z.array(z.string()).min(1)]),
  mode: z.enum(['generate', 'revise_all']),
  basis: z.string().optional(),
  plan: z.object({ items: z.array(z.object({ id: z.string(), title: z.string() })) }).optional(),
}).strict()

describe('call arguments aligned with the tool schema', () => {
  test('arguments that fit are returned untouched', () => {
    const args = { seconds: 90, shots: 'all', mode: 'generate' }
    expect(coerceArgs(schema, args)).toEqual({ success: true, data: args, coerced: false })
  })

  test('a value of the wrong JSON type is read as the one value it spells', () => {
    const read = coerceArgs(schema, {
      seconds: '90', draft: 'TRUE', shots: 'sh_1', mode: 'Revise-All', basis: null,
      plan: '{"items":[{"id":"a","title":"A"}]}',
    })
    expect(read).toEqual({ success: true, coerced: true, data: {
      seconds: 90, draft: true, shots: ['sh_1'], mode: 'revise_all', plan: { items: [{ id: 'a', title: 'A' }] },
    } })
  })

  test('the caller\'s arguments are never changed in place', () => {
    const args = { seconds: '90', shots: 'all', mode: 'generate' }
    coerceArgs(schema, args)
    expect(args.seconds).toBe('90')
  })

  test('nothing is guessed: words are not numbers, an unknown key is not dropped, an ambiguous option is not picked', () => {
    expect(coerceArgs(schema, { seconds: 'ninety', shots: 'all', mode: 'generate' }).success).toBe(false)
    expect(coerceArgs(schema, { seconds: 90, shots: 'all', mode: 'generate', secs: 90 }).success).toBe(false)
    expect(coerceArgs(z.object({ mode: z.enum(['a_b', 'a-b']) }), { mode: 'A B' }).success).toBe(false)
  })

  test('a required field written as null still fails, naming the field', () => {
    const read = coerceArgs(schema, { seconds: null, shots: 'all', mode: 'generate' })
    expect(read.success).toBe(false)
    if (!read.success) expect(read.error.issues[0]?.path).toEqual(['seconds'])
  })
})
