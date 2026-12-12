import { describe, expect, test } from 'bun:test'

import { answerParts } from './markers'
import { buildLexicalIndex, fuse, rankWithArea, type RankableSection } from './ranking'
import { cutSections, sectionContentHash } from './sections'

describe('cutting articles into sections', () => {
  test('cuts at headings and keeps each section whole, with its heading path', () => {
    const sections = cutSections({ title: 'AI', body: 'Intro line.\n\n# Connect\nUse your key.\n\n## Relay\nA relay address.\nSecond sentence of the same section.\n\n# Models\nPick one.' })
    expect(sections.map(section => section.headingPath)).toEqual([[], ['Connect'], ['Connect', 'Relay'], ['Models']])
    expect(sections[2]!.body).toBe('## Relay\nA relay address.\nSecond sentence of the same section.')
  })

  test('a heading inside a code fence is text, not a cut', () => {
    const sections = cutSections({ title: 'T', body: '# Real\n```md\n# not a heading\n```\nafter' })
    expect(sections).toHaveLength(1)
    expect(sections[0]!.body).toContain('# not a heading')
  })

  test('a long section is never shortened', () => {
    const long = 'word '.repeat(20_000)
    expect(cutSections({ title: 'T', body: `# A\n${long}` })[0]!.body.length).toBeGreaterThan(long.length)
  })

  test('the content hash follows the content only', () => {
    expect(sectionContentHash({ title: 'T', headingPath: ['A'], body: 'x' })).toBe(sectionContentHash({ title: 'T', headingPath: ['A'], body: 'x' }))
    expect(sectionContentHash({ title: 'T', headingPath: ['A'], body: 'x' })).not.toBe(sectionContentHash({ title: 'T', headingPath: ['B'], body: 'x' }))
  })
})

describe('marks in an answer', () => {
  const known = {
    section: (id: string) => id === 's1' ? { sectionId: 's1', articleKey: 'ai', title: 'AI', headingPath: ['Connect'] } : undefined,
    destination: (key: string) => key === 'account.ai_credentials',
  }

  test('known sources and destinations become parts; unknown ids stay as the model wrote them', () => {
    expect(answerParts('Add a key [[source:s1]] here [[go:account.ai_credentials]]. See [[source:nope]] and [[go:nowhere]].', known)).toEqual([
      { type: 'text', text: 'Add a key ' },
      { type: 'source', section: { sectionId: 's1', articleKey: 'ai', title: 'AI', headingPath: ['Connect'] } },
      { type: 'text', text: ' here ' },
      { type: 'go', destination: 'account.ai_credentials' },
      { type: 'text', text: '. See [[source:nope]] and [[go:nowhere]].' },
    ])
  })
})

describe('ranking', () => {
  const sections: RankableSection[] = [
    { id: 'a', title: '配置 AI', headingPath: ['自有密钥'], body: '在设置里添加你的 API 密钥。', areas: ['account.ai_credentials'], locale: 'zh-Hans' },
    { id: 'b', title: '画布', headingPath: ['节点'], body: '选中节点后可以修改提示词。', areas: ['canvas'], locale: 'zh-Hans' },
    { id: 'c', title: 'Canvas', headingPath: ['Nodes'], body: 'Select a node to edit its prompt.', areas: ['canvas'], locale: 'en' },
  ]
  const index = buildLexicalIndex(sections)

  test('lexical search matches Chinese by characters and pairs, within one locale', () => {
    const scores = index.score('怎么添加密钥', 'zh-Hans')
    expect([...scores.keys()]).toContain('a')
    expect(scores.has('c')).toBe(false)
  })

  test('the page area orders results but never removes one', () => {
    const scores = new Map([['a', 1], ['b', 0.95]])
    const byId = new Map(sections.map(section => [section.id, section]))
    expect(rankWithArea(scores, byId, 'canvas')).toEqual(['b', 'a'])
    expect(rankWithArea(scores, byId, undefined)).toEqual(['a', 'b'])
  })

  test('fusion rewards agreement between the two rankings', () => {
    const fused = fuse([new Map([['a', 9], ['b', 1]]), new Map([['b', 0.9], ['a', 0.8]])])
    expect(fused.get('a')).toBe(fused.get('b'))
  })
})
