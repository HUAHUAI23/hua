import { expect,test } from 'bun:test'
import { castAttributes,castFields } from './cast-fields'

test('character fields preserve nested settings and strings while accepting free text edits', () => {
  const original = { 魔法: { 元素: ['风', '雨'] }, 代号: '001', 开关: 'true' }
  expect(castAttributes(castFields(original))).toEqual(original)
  expect(castAttributes([{ name: '擅长', text: '御风，夜行；不需要符号。' }])).toEqual({ 擅长: '御风，夜行；不需要符号。' })
})
