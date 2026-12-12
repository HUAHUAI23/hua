import { expect, test } from 'bun:test'
import { EntityExtractionSchema } from './schema'
import { normalizeExtraction } from './delta'

test('asset extraction accepts custom character properties and generates stable internal state keys', () => {
  const value = EntityExtractionSchema.parse({ newEntities: [{ assetType: 'character', name: '阿岚', description: '旅人', attributes: { 魔法: { 元素: ['风'] } } }], stateChanges: [{ refKey: 'char_one', stateKey: '雨后 / 披风湿透 ☔', title: '雨后', description: '披风湿透' }] })
  const source = [{ name: '旧角色', refKey: 'char_one' }]
  const result = normalizeExtraction(value, source)
  expect(result.newEntities[0]?.attributes).toEqual({ 魔法: { 元素: ['风'] } })
  expect(result.stateChanges[0]?.stateKey).toMatch(/^state-[a-f0-9]{24}$/)
  expect(result.stateChanges[0]?.title).toBe('雨后')
  expect(normalizeExtraction(value, source).stateChanges).toEqual(result.stateChanges)
})
