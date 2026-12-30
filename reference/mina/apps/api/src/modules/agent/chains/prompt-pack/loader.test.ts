import { describe, expect, test } from 'bun:test'

import { PromptPackChainKeySchema } from '@mina/contracts/modules/agent/chain'
import { minaLocales } from '@mina/i18n'

import { assemblePrompt } from '../../core/prompting/assemble-prompt'
import { assetIntentSystem } from '../../core/context/asset-intent'
import { chainRegistry } from '..'
import { imagePromptPrompts } from '../assets/extract/prompt'
import { promptPackDescription, promptPackName, promptPackScopes } from '.'
import { loadPromptPack, parsePromptPackSections } from './loader'

describe('parsePromptPackSections', () => {
  test('splits on "## " headings and drops the preamble', () => {
    const sections = parsePromptPackSections([
      '# File title',
      'Maintainer notes that are not compiled.',
      '',
      '## First module',
      'First body.',
      '',
      '## Second module',
      'Second body.',
    ].join('\n'))

    expect(sections.map((section) => section.name)).toEqual(['First module', 'Second module'])
    expect(sections[0]?.body).toBe('First body.')
    expect(sections.every((section) => section.isEnabled)).toBe(true)
  })

  test('keeps headings inside fenced code blocks as content', () => {
    const sections = parsePromptPackSections([
      '## Module with an example',
      'Intro line.',
      '',
      '```markdown',
      '## Not a module heading',
      '```',
      '',
      'Closing line.',
    ].join('\n'))

    expect(sections).toHaveLength(1)
    expect(sections[0]?.body).toContain('## Not a module heading')
  })

  test('reads the disabled marker and strips it from the content', () => {
    const sections = parsePromptPackSections([
      '## Off by default',
      '<!-- enabled: false -->',
      'Body stays.',
    ].join('\n'))

    expect(sections[0]?.isEnabled).toBe(false)
    expect(sections[0]?.body).toBe('Body stays.')
  })
})

describe('prompt pack', () => {
  const pack = loadPromptPack()

  test('covers every chain key in every locale exactly once', () => {
    const expected = minaLocales.flatMap((locale) => PromptPackChainKeySchema.options.map((chainKey) => `${locale}:${chainKey}`))
    const actual = pack.scopes.map((scope) => `${scope.locale}:${scope.chainKey}`)

    expect(actual.toSorted()).toEqual(expected.toSorted())
  })

  test('every scope carries at least one enabled module', () => {
    for (const scope of pack.scopes) {
      expect(scope.items.length).toBeGreaterThan(0)
      expect(scope.items.some((item) => item.isEnabled)).toBe(true)
    }
  })

  test('assembled production defaults contain neither a fictional example nor a prescribed creative solution', () => {
    for (const locale of minaLocales) {
      for (const key of ['writing.screenplay', 'style.bind', 'assets.extract', 'assets.curation', 'writing.storyboard',
        'production.storyboard_to_video', 'production.single_shot', 'production.review'] as const) {
        const prompts = chainRegistry.get(key).prompts
        const modules = prompts.defaultModules(locale)
        const surfaces = key === 'assets.extract' ? [prompts, imagePromptPrompts] : [prompts]
        for (const surface of surfaces) {
          const text = assemblePrompt({ locale, modules, prompts: surface })
          expect(text).not.toMatch(/char_lihua|容黛|快递工作服|courier uniform|harsh flash, lens flare|客厅|hospital-gown|bloodied/i)
          expect(text).not.toMatch(/总时长严格等于|换人说话都是|Divide a dialogue scene by its passages|必须.*过渡镜头/i)
        }
      }
    }
    expect(assetIntentSystem).not.toMatch(/Contrasting examples|陈尘|王严/)
  })

  test('the asset identity context and the extraction protocol use the same public fields', () => {
    for (const locale of minaLocales) {
      const prompts = chainRegistry.get('assets.extract').prompts
      const text = assemblePrompt({ locale, modules: prompts.defaultModules(locale), prompts })
      for (const key of ['assets', 'aliases', 'states', 'unresolved']) expect(text).toContain(key)
      expect(text).not.toMatch(/identityLinks|stateChanges/)
    }
  })

  test('the compiled module matches the authored markdown', () => {
    expect(promptPackScopes()).toEqual(pack.scopes)
    expect(promptPackName).toBe(pack.name)
    expect(promptPackDescription).toBe(pack.description)
  })

  test('every registered chain serves the pack as its default modules', () => {
    for (const chain of chainRegistry.list()) {
      for (const locale of minaLocales) {
        const scope = pack.scopes.find((entry) => entry.locale === locale && entry.chainKey === chain.definition.key)
        expect(chain.prompts.defaultModules(locale)).toEqual(scope?.items ?? [])
      }
    }
  })
})

describe('design 34 fact standards in the default pack', () => {
  // The person's words over the reference, in every chain that reads both.
  const PROVENANCE = { 'zh-Hans': '两者不一致时，本片是人要的那一版', en: 'where the two differ, this film is the one the person wants' } as const
  const chains = ['writing.screenplay', 'assets.extract', 'writing.storyboard', 'production.storyboard_to_video', 'production.review'] as const

  test('each chain that reads the person and the reference says whose word decides, in both locales', async () => {
    const { promptPackModulesByLocale } = await import('./generated')
    for (const locale of ['zh-Hans', 'en'] as const) {
      for (const chain of chains) {
        const text = promptPackModulesByLocale[locale][chain].map(module => module.content).join('\n')
        expect(`${locale} ${chain}: ${text.toLowerCase().includes(PROVENANCE[locale])}`).toBe(`${locale} ${chain}: true`)
      }
    }
  })

  test('the analysis asks for the space and the world; the asset writer knows a dropped fact leaves the picture', async () => {
    const { promptPackModulesByLocale } = await import('./generated')
    const names = (locale: 'zh-Hans' | 'en', chain: 'reference.analyze' | 'assets.extract' | 'assets.curation' | 'writing.storyboard') => promptPackModulesByLocale[locale][chain].map(module => module.name)
    expect(names('zh-Hans', 'reference.analyze')).toEqual(expect.arrayContaining(['空间与调度', '原片的世界']))
    expect(names('en', 'reference.analyze')).toEqual(expect.arrayContaining(['Space and staging', "The reference's world"]))
    expect(names('zh-Hans', 'assets.extract')).toContain('图的来源与世界事实')
    expect(names('zh-Hans', 'assets.curation')).toContain('描述改写与外观事实')
    expect(names('en', 'writing.storyboard')).toContain('Space and camera setups')
  })
})
