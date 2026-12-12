import { describe, expect, test } from 'bun:test'
import { readdirSync, readFileSync } from 'node:fs'
import { join } from 'node:path'

import { parseHelpArticleFile } from './article-files'

const root = join(import.meta.dir, '../../../../../../docs/help')

describe('help article files', () => {
  test('frontmatter is read; quotes are optional; a bad area is refused', () => {
    const file = parseHelpArticleFile('---\nkey: ai-services\ntitle: "AI: keys"\nsummary: s\nareas: canvas, general\n---\n\n# A\nbody', 'en', 'x.md')
    expect(file).toEqual({ key: 'ai-services', locale: 'en', title: 'AI: keys', summary: 's', areas: ['canvas', 'general'], body: '# A\nbody' })
    expect(() => parseHelpArticleFile('---\nkey: a-b\ntitle: t\nareas: nowhere\n---\nx', 'en', 'x.md')).toThrow('unknown area')
    expect(() => parseHelpArticleFile('no frontmatter', 'en', 'x.md')).toThrow('frontmatter')
  })

  test('every shipped article parses, and each one exists in both languages', () => {
    const keys = (locale: 'zh-Hans' | 'en') => readdirSync(join(root, locale)).filter(name => name.endsWith('.md')).map(name => {
      const file = parseHelpArticleFile(readFileSync(join(root, locale, name), 'utf8'), locale, name)
      expect(`${file.key}.md`).toBe(name)
      expect(file.body.length).toBeGreaterThan(0)
      return file.key
    }).sort()
    expect(keys('zh-Hans').length).toBeGreaterThan(0)
    expect(keys('en')).toEqual(keys('zh-Hans'))
  })
})
