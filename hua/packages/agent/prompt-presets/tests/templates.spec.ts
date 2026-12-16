import { brandString } from '@deepseek-ai/dsh-brand'
import { expect, it } from 'vitest'
import { builtins, preset, renderTemplate } from '../src/templates.ts'
import type { PromptPresetId } from '../src/types.ts'

function example(template: string) {
  return preset(brandString<PromptPresetId>('example'), { name: '示例', category: '故事', template })
}

it('给每条内置预设分配唯一标识并按变量列表渲染', () => {
  expect(new Set(builtins.map(item => item.id)).size).toBe(builtins.length)
  for (const item of builtins) {
    const values = Object.fromEntries(item.variables.map(key => [key, '雨夜']))
    expect(renderTemplate(item, values)).toContain('雨夜')
  }
})

it('变量按首次出现去重，保留替换文本中的美元符号和花括号', () => {
  const item = example('{{ 角色 }}和{{role_2}}，{{角色}}。')
  expect(item.variables).toEqual(['角色', 'role_2'])
  expect(renderTemplate(item, { 角色: '$&', role_2: '{{角色}}' })).toBe('$&和{{角色}}，$&。')
  expect(renderTemplate(example('无变量'), {})).toBe('无变量')
})

it.each(['{{}}', '{{1x}}', '{{a.b}}', '{{a', 'a}}', '{{a{{b}}', '雨'.repeat(22000)])('拒绝非法模板 #%#', template => {
  expect(() => example(template)).toThrowError(expect.objectContaining({ code: 'HUA_PROMPT_PRESET_INVALID' }))
})

it('拒绝继承属性、多余变量和超出字节上限的展开结果', () => {
  const item = example('{{constructor}}')
  expect(() => renderTemplate(item, { x: 'x' })).toThrow()
  expect(() => renderTemplate(item, { constructor: 'x', y: 'y' })).toThrow()
  expect(() => renderTemplate(example('{{x}}{{x}}'), { x: '雨'.repeat(11000) })).toThrow()
  expect(() => renderTemplate(example('a{{x}}'), { x: 'x'.repeat(65536) })).toThrow()
})
