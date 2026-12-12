import { describe,expect,test } from 'bun:test'

import { castAttention,castAttentionCount,castAttentionLabel,groupCastEntries } from './cast-presentation'

const entry = (id: string, extra: Partial<Parameters<typeof castAttention>[0]> = {}) =>
  ({ id, name: id, status: 'candidate', ...extra })

describe('cast presentation', () => {
  test('a changed source outranks every other state, because the card stopped informing writing', () => {
    expect(castAttention(entry('a', { sourceChanged: true, status: 'accepted', uncertainty: 'x' }))).toBe('stale')
  })

  test('an author-saved profile is never labelled as a draft candidate', () => {
    expect(castAttention(entry('a', { status: 'accepted' }))).toBe('author')
    expect(castAttention(entry('b', { uncertainty: '同名人物' }))).toBe('needs_check')
    expect(castAttention(entry('c'))).toBe('draft')
  })

  test('grouping puts actionable cards first and keeps the original order inside a group', () => {
    const sections = groupCastEntries([
      entry('draft_1'),
      entry('author_1', { status: 'accepted' }),
      entry('check_1', { uncertainty: '同名人物' }),
      entry('draft_2'),
      entry('stale_1', { sourceChanged: true }),
    ])
    expect(sections.map((section) => section.group)).toEqual(['attention', 'author', 'draft'])
    expect(sections[0]?.items.map((item) => item.id)).toEqual(['check_1', 'stale_1'])
    expect(sections[2]?.items.map((item) => item.id)).toEqual(['draft_1', 'draft_2'])
  })

  test('empty groups do not render a heading', () => {
    expect(groupCastEntries([entry('a')]).map((section) => section.group)).toEqual(['draft'])
    expect(groupCastEntries([])).toEqual([])
  })

  test('the attention count only counts cards the writer has to resolve', () => {
    expect(castAttentionCount([entry('a'), entry('b', { status: 'accepted' }), entry('c', { sourceChanged: true })])).toBe(1)
  })

  test('labels are localized in both directions', () => {
    expect(castAttentionLabel('needs_check', 'zh-Hans')).toBe('待核对')
    expect(castAttentionLabel('needs_check', 'en')).toBe('Check identity')
  })
})
