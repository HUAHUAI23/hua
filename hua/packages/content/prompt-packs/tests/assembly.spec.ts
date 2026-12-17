import { describe, expect, test } from 'vitest'
import { assemblePrompt, getPromptPack } from '@hua/prompt-packs'

describe('three-layer prompt assembly', () => {
  test('keeps protocol ends around enabled modules in authored order', () => {
    const pack = getPromptPack('writing.screenplay', 'en')
    const modules = pack.order.slice(0, 2).map(key => ({
      ...pack.byKey[key]!,
      source: 'default' as const,
      rev: null,
    }))
    const prompt = assemblePrompt({
      locale: 'en',
      modules,
      protocols: { system: 'SYSTEM', output: 'OUTPUT' },
    })
    expect(prompt.indexOf('## 1. System protocol')).toBeLessThan(prompt.indexOf('SYSTEM'))
    expect(prompt.indexOf('SYSTEM')).toBeLessThan(prompt.indexOf('## 2. Prompt modules'))
    expect(prompt.indexOf('### 1.')).toBeLessThan(prompt.indexOf('### 2.'))
    expect(prompt.indexOf('### 2.')).toBeLessThan(prompt.indexOf('## 3. Output protocol'))
    expect(prompt.endsWith('OUTPUT')).toBe(true)
  })

  test('does not expose disabled module content in the assembled middle layer', () => {
    const pack = getPromptPack('style.bind', 'zh-Hans')
    const module = { ...pack.byKey[pack.order[0]!]!, source: 'default' as const, rev: null, isEnabled: false }
    const prompt = assemblePrompt({
      locale: 'zh-Hans',
      modules: [module],
      protocols: { system: '系统协议', output: '输出协议' },
    })
    expect(prompt).toContain('没有启用的用户提示词模块。')
    expect(prompt).not.toContain(module.content)
  })
})
