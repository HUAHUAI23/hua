import { brandString } from '@deepseek-ai/dsh-brand'
import type { PromptPreset, PromptPresetId } from '@hua/prompt-presets/types'
import { describe, expect, it } from 'vitest'
import {
  buildPresetVariableValues,
  en,
  errorMessage,
  extractTemplateVariables,
  formatMessage,
  groupPresetsByCategory,
  validatePresetForm,
  zh,
} from '../src/client/index.ts'

const makePreset = (
  id: string,
  name: string,
  category: string,
  template: string,
  builtin: boolean,
  variables: readonly string[] = [],
): PromptPreset => ({
  id: brandString<PromptPresetId>(id),
  name,
  category,
  template,
  builtin,
  variables,
})

describe('free-chat domain helpers', () => {
  it('groups presets by category with built-ins before custom presets', () => {
    const customStory = makePreset('u1', '自定义大纲', '故事', '大纲模板', false)
    const builtinStory = makePreset('builtin:synopsis', '故事梗概', '故事', '梗概 {{主题}}', true, ['主题'])
    const builtinScript = makePreset('builtin:scene', '场景对白', '剧本', '对白 {{情节}}', true, ['情节'])

    const grouped = groupPresetsByCategory([customStory, builtinStory, builtinScript], '')
    expect(grouped.map(group => group.category)).toEqual(['故事', '剧本'])
    expect(grouped[0]?.presets.map(item => item.id)).toEqual([builtinStory.id, customStory.id])

    const searched = groupPresetsByCategory([customStory, builtinStory, builtinScript], '对白')
    expect(searched).toHaveLength(1)
    expect(searched[0]?.presets).toEqual([builtinScript])
  })

  it('extracts deduplicated variables and rejects malformed placeholders or oversized templates', () => {
    expect(extractTemplateVariables('普通无变量模板')).toEqual({ ok: true, variables: [] })
    expect(extractTemplateVariables('围绕 {{主题}} 写 {{集数}} 集，再强调 {{ 主题 }}')).toEqual({
      ok: true,
      variables: ['主题', '集数'],
    })
    expect(extractTemplateVariables('未闭合 {{主题')).toEqual({
      ok: false,
      errorKey: 'validationPresetPlaceholder',
    })
    expect(extractTemplateVariables('非法 {{123bad}}')).toEqual({
      ok: false,
      errorKey: 'validationPresetPlaceholder',
    })
    expect(extractTemplateVariables('a'.repeat(65_537))).toEqual({
      ok: false,
      errorKey: 'validationPresetTemplateLimit',
    })
  })

  it('validates preset forms', () => {
    expect(validatePresetForm({ name: ' ', category: '故事', template: 'hi' })).toBe('validationPresetName')
    expect(validatePresetForm({ name: 'ok', category: '', template: 'hi' })).toBe('validationPresetCategory')
    expect(validatePresetForm({ name: 'ok', category: '故事', template: '  ' })).toBe('validationPresetTemplateRequired')
    expect(validatePresetForm({ name: 'ok', category: '故事', template: '{{bad var}}' })).toBe('validationPresetPlaceholder')
    expect(validatePresetForm({ name: 'ok', category: '故事', template: '围绕 {{主题}}' })).toBeNull()
  })

  it('builds exact variable maps and formats localized templates', () => {
    expect(buildPresetVariableValues(['主题', '集数'], { 主题: '科幻', 多余: 'x' })).toEqual({
      主题: '科幻',
      集数: '',
    })
    expect(formatMessage(en.presetVariablesCount, { count: 2 })).toBe('Required fields: 2')
    expect(formatMessage(zh.presetVariablesCount, { count: 2 })).toBe('需填 2 项')
    expect(formatMessage('keep {unknown}', {})).toBe('keep {unknown}')
    expect(errorMessage(new Error('boom'), 'fallback')).toBe('boom')
    expect(errorMessage('raw', 'fallback')).toBe('fallback')
    expect(Object.keys(zh).sort()).toEqual(Object.keys(en).sort())
  })
})
