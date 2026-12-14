import { describe, expect, it } from 'vitest'
import { ModelCatalog, BUILT_IN_CATALOG } from '../src/index.ts'
import { ModelKeySchema } from '@hua/contracts'

describe('ModelCatalog', () => {
  it('ships a public image model entry', () => {
    const catalog = new ModelCatalog(BUILT_IN_CATALOG)
    expect(catalog.list('image')).toHaveLength(1)
    expect(catalog.list('image')[0]).toMatchObject({ key: 'image/openai/gpt-image-1', kind: 'image' })
  })

  it('rejects duplicate keys within and across merges', () => {
    const entry = BUILT_IN_CATALOG[0]
    if (entry === undefined) throw new Error('built-in catalog is empty')
    const catalog = new ModelCatalog([entry])
    expect(() => { catalog.merge([entry]) }).toThrow(expect.objectContaining({ code: 'HUA_GEN_DUPLICATE_MODEL' }))
  })

  it('keeps a failed batch out of the catalog', () => {
    const existing = BUILT_IN_CATALOG[0]
    if (existing === undefined) throw new Error('built-in catalog is empty')
    const existingKey = ModelKeySchema.parse(existing.key)
    const pending = { ...existing, key: ModelKeySchema.parse('image/openai/gpt-image-2'), displayName: 'GPT image 2' }
    const catalog = new ModelCatalog([existing])

    expect(() => { catalog.merge([pending, existing]) })
      .toThrow(expect.objectContaining({ code: 'HUA_GEN_DUPLICATE_MODEL' }))
    expect(catalog.has(pending.key)).toBe(false)
    expect(catalog.get(existingKey)).toEqual(existing)

    expect(() => { catalog.merge([pending, { ...pending, version: -1 }]) }).toThrow()
    expect(catalog.has(pending.key)).toBe(false)
    expect(catalog.get(existingKey)).toEqual(existing)
  })

  it('returns defensive public views', () => {
    const catalog = new ModelCatalog(BUILT_IN_CATALOG)
    const view = catalog.publicView()
    const key = ModelKeySchema.parse('image/openai/gpt-image-1')
    const stored = catalog.get(key)
    expect(view[0]?.apiFormats).not.toBe(stored.apiFormats)
    expect(view[0]?.capabilities).not.toBe(stored.capabilities)
    expect(view[0]?.pricing).not.toBe(stored.pricing)
    expect(catalog.get(key)).not.toHaveProperty('paramsSchema')
  })
})
