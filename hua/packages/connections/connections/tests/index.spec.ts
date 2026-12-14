import { describe, expect, it } from 'vitest'
import { ConnectionSelector } from '../src/index.ts'
import { ConnectionIdSchema, ModelKeySchema } from '@hua/contracts'

const model = ModelKeySchema.parse('image/openai/gpt-image-1')
const id = (suffix: string) => ConnectionIdSchema.parse(`018f2f4e-7a50-7cc0-8a12-0d8d4ef00${suffix}`)
const connection = (suffix: string, source: 'byok' | 'cloud', overrides: Record<string, unknown> = {}) => ({
  id: id(suffix), kind: 'image' as const, source, upstream: 'openai', format: 'openai-images',
  baseUrl: 'https://api.example.test', models: [model], weight: 1, enabled: true, health: 'healthy' as const, healthScore: 1,
  ...overrides,
})

describe('ConnectionSelector', () => {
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
