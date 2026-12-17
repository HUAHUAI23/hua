/** 七链两种语言的静态包及离线构建校验。 */
import { createHash } from 'node:crypto'
import { describe, expect, test } from 'vitest'
import { getPromptModule, getPromptPack, promptChainKeys, promptLocales } from '@hua/prompt-packs'
import { checkGenerated, compile, readSources } from '../src/compile.ts'
import { parseModules } from '../src/loader.ts'

const sources = readSources()

describe('CHN built-in modules', () => {
  test('indexes the seven mina entries in both languages, in authored order', () => {
    expect(promptChainKeys).toEqual([
      'writing.screenplay', 'style.bind', 'assets.extract', 'writing.storyboard',
      'production.storyboard_to_video', 'production.review', 'production.watch',
    ])
    expect(promptLocales).toEqual(['zh-Hans', 'en'])
    expect(sources.size).toBe(14)
    for (const locale of promptLocales) {
      for (const chain of promptChainKeys) {
        const file = `${locale}/${chain}.md`
        const modules = parseModules(sources.get(file) ?? '', file)
        const pack = getPromptPack(chain, locale)
        expect(pack.order).toEqual(modules.map(item => item.key))
        expect(pack.order.map(key => getPromptModule(chain, locale, key))).toEqual(modules)
        expect(pack.digest).toBe(createHash('sha256').update(JSON.stringify(modules)).digest('hex'))
      }
    }
  })

  test('resolves the same stable key to localized material', () => {
    expect(getPromptModule('production.watch', 'zh-Hans', 'observation').content).toContain('按源素材的秒数')
    expect(getPromptModule('production.watch', 'en', 'observation').content).toContain('source timestamps')
    expect(() => getPromptModule('production.watch', 'en', 'constructor')).toThrow('missing module constructor')
  })

  test('keeps the person’s intent ahead of a conflicting reference in both languages', () => {
    const chains = [
      'writing.screenplay', 'assets.extract', 'writing.storyboard', 'production.storyboard_to_video', 'production.review',
    ] as const
    for (const chain of chains) {
      for (const locale of promptLocales) {
        const phrase = locale === 'zh-Hans' ? '两者不一致时，本片是人要的那一版' : 'where the two differ, this film is the one the person wants'
        const { byKey } = getPromptPack(chain, locale)
        expect(Object.values(byKey).some(item => item.content.includes(phrase)), `${locale}/${chain}`).toBe(true)
      }
    }
  })
})

describe('offline prompt build', () => {
  test('reproduces the committed artifact regardless of file enumeration order', () => {
    checkGenerated(compile(new Map([...sources].reverse())))
  })

  test('rejects drift after changing an authored body', () => {
    const changed = new Map(sources)
    const file = 'zh-Hans/production.watch.md'
    changed.set(file, `${sources.get(file)}\n补充观察要求。\n`)
    expect(() => { checkGenerated(compile(changed)) }).toThrow('Stale generated.ts')
  })

  test('accepts independent module order and detects a reorder in one language', () => {
    const file = 'en/production.review.md'
    const [intro, ...sections] = (sources.get(file) ?? '').split(/^## /m)
    const changed = new Map(sources).set(file, [intro, ...sections.reverse()].join('## '))
    const reordered = compile(changed)
    expect(() => { checkGenerated(reordered) }).toThrow('Stale generated.ts')
  })

  test('rejects a missing language', () => {
    const chineseOnly = new Map([...sources].filter(([file]) => file.startsWith('zh-Hans/')))
    expect(() => compile(chineseOnly)).toThrow('Missing prompt file: en/writing.screenplay.md')
  })

  test('rejects a missing chain even when both languages omit it', () => {
    const incomplete = new Map(sources)
    for (const locale of promptLocales) incomplete.delete(`${locale}/style.bind.md`)
    expect(() => compile(incomplete)).toThrow('Missing prompt file: zh-Hans/style.bind.md')
  })

  test('rejects extra chain files', () => {
    const extra = new Map(sources).set('en/other.md', '## [x] X\nBody')
    expect(() => compile(extra)).toThrow('Unexpected prompt files: en/other.md')
  })

  test('reports a module missing from the other language', () => {
    const file = 'en/production.watch.md'
    const changed = new Map(sources).set(file, `${sources.get(file)}\n## [new] New\nMore`)
    expect(() => compile(changed)).toThrow('zh-Hans/production.watch.md: missing module new')
  })
})
