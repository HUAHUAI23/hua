import { describe, expect, it } from 'vitest'
import { ConnectionSelector } from '../src/index.ts'
import { ConnectionIdSchema, ModelKeySchema } from '@hua/contracts'

const model = ModelKeySchema.parse('image/openai/gpt-image-1')
const request = { kind: 'image', source: 'byok', model } as const
const id = (suffix: string) => ConnectionIdSchema.parse(`018f2f4e-7a50-7cc0-8a12-0d8d4ef00${suffix}`)
const connection = (suffix: string, source: 'byok' | 'cloud', overrides: Record<string, unknown> = {}) => ({
  id: id(suffix), kind: 'image' as const, source, upstream: 'openai', format: 'openai-images',
  baseUrl: 'https://api.example.test', models: [model], weight: 1, enabled: true, health: 'healthy' as const, healthScore: 1,
  ...overrides,
})

describe('ConnectionSelector', () => {
  it('interleaves weighted shares per model without advancing on inspection', () => {
    const selector = new ConnectionSelector()
    const models = [model, 'other']
    selector.register(connection('001', 'byok', { models, weight: 3 }))
    selector.register(connection('002', 'byok', { models }))
    selector.register(connection('003', 'byok', { models }))
    selector.register(connection('004', 'byok', { weight: 100, enabled: false }))
    selector.register(connection('005', 'cloud', { weight: 100 }))
    const cycle = ['001', '002', '001', '003', '001'].map(id)
    for (const expected of [...cycle, ...cycle]) {
      expect(selector.candidates(request).map(item => item.id)).toEqual(['001', '002', '003'].map(id))
      expect(selector.select(request).id).toBe(expected)
      expect(selector.select({ ...request, model: 'other' }).id).toBe(expected)
    }
  })

  it('starts a fresh rotation after a weight change or removal', () => {
    const selector = new ConnectionSelector()
    selector.register(connection('001', 'byok'))
    const remove = selector.register(connection('002', 'byok'))
    expect(selector.select(request).id).toBe(id('001'))
    selector.replace(connection('001', 'byok', { weight: 2 }))
    expect(selector.select(request).id).toBe(id('001'))
    remove()
    expect(selector.select(request).id).toBe(id('001'))
  })

  it('keeps BYOK selection isolated from cloud', () => {
    const selector = new ConnectionSelector()
    selector.register(connection('001', 'cloud'))
    expect(() => selector.select({ kind: 'image', model, source: 'byok' })).toThrow(
      expect.objectContaining({ code: 'HUA_GEN_CONNECTION_MISSING' }),
    )
  })

  it('orders healthy same-source candidates by health and weight', () => {
    const selector = new ConnectionSelector()
    selector.register(connection('001', 'byok', { weight: 100, healthScore: 0.4 }))
    selector.register(connection('002', 'byok', { weight: 1, healthScore: 0.9 }))
    selector.register(connection('003', 'byok', { health: 'degraded', healthScore: 1 }))
    expect(selector.select({ kind: 'image', model, source: 'byok' }).id).toBe(id('002'))
  })

  it('rejects duplicate ids and invalid protocols', () => {
    const selector = new ConnectionSelector()
    const first = connection('001', 'byok')
    selector.register(first)
    expect(() => selector.register(first)).toThrow(expect.objectContaining({ code: 'HUA_GEN_DUPLICATE_CONNECTION' }))
    expect(() => selector.register(connection('002', 'byok', { baseUrl: 'ftp://api.example.test' }))).toThrow()
  })

  it('returns copies without exposing mutable arrays', () => {
    const selector = new ConnectionSelector()
    selector.register(connection('001', 'byok'))
    const listed = selector.list()
    expect(listed[0]?.models).not.toBe(selector.list()[0]?.models)
    expect(listed[0]?.models).toEqual([model])
  })
})
