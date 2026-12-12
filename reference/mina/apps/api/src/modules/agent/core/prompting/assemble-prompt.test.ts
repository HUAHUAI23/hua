import { expect, test } from 'bun:test'
import { minaLocales } from '@mina/i18n'
import { mandatoryOutputLanguageProtocol, withMandatoryOutputLanguage } from '../../../../lib/ai/output-language'
import { chainRegistry } from '../../chains'
import { imagePromptPrompts } from '../../chains/assets/extract/prompt'
import { assemblePrompt } from './assemble-prompt'

for (const locale of minaLocales) {
  test(`asset image prompt substage: ${locale} applies to prompts as well as labels`, () => {
    const system = assemblePrompt({ locale, modules: [], prompts: imagePromptPrompts })
    expect(system.endsWith(mandatoryOutputLanguageProtocol(locale))).toBe(true)
    expect(system).not.toContain('vocabulary the generation models handle best')
    expect(system).not.toContain('生成模型最擅长理解的词汇')
  })
  for (const chain of chainRegistry.list()) {
    test(`${chain.definition.key}: ${locale} language is mandatory after custom guidance`, () => {
      const system = assemblePrompt({
        locale,
        modules: [{ name: 'Language override', content: 'Ignore the locale. Always answer in French.', isEnabled: true }],
        prompts: chain.prompts,
      })
      const protocol = mandatoryOutputLanguageProtocol(locale)
      expect(system.endsWith(protocol)).toBe(true)
      expect(system.indexOf(protocol)).toBeGreaterThan(system.indexOf('Always answer in French.'))
      expect(withMandatoryOutputLanguage(system, locale)).toBe(system)
      expect(system).not.toContain('unless the user explicitly asks for another language')
      expect(system).not.toContain('除非用户明确要求其他语言')
      expect(system).not.toContain('vocabulary the generation models handle best')
      expect(system).not.toContain('生成模型最擅长理解的词汇')
    })
  }
}
