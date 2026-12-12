import { describe, expect, test } from 'bun:test'
import { mergeCastAliases, resolveCastIdentity } from './script-cast-identity'

const entry = (id: string, name = '张老师', aliases: string[] = [], status = 'candidate') => ({ id, name, aliases, status })

describe('character identity resolution', () => {
  test('an explicit identity updates the selected profile even when legacy namesakes exist', () => {
    const first = entry('first'), second = entry('second')
    expect(resolveCastIdentity([first, second], { name: '张老师', aliases: [], existingId: second.id }))
      .toEqual({ kind: 'matched', entry: second })
    expect(resolveCastIdentity([first, second], { name: '张老师', aliases: [] })).toEqual({ kind: 'ambiguous' })
  })

  test('invalid supplied IDs never fall back to a name or become a new identity', () => {
    expect(resolveCastIdentity([entry('first')], { name: '张老师', aliases: [], existingId: 'foreign-id' })).toEqual({ kind: 'invalid' })
  })

  test('aliases match in both directions while exact names disambiguate shared aliases', () => {
    const first = entry('first', '林向远', ['小林'])
    expect(resolveCastIdentity([first], { name: '小林', aliases: [] })).toEqual({ kind: 'matched', entry: first })
    expect(resolveCastIdentity([first], { name: '林主任', aliases: ['林向远'] })).toEqual({ kind: 'matched', entry: first })
    expect(resolveCastIdentity([first, entry('second', '小林')], { name: '林向远', aliases: ['小林'] }))
      .toEqual({ kind: 'matched', entry: first })
    expect(resolveCastIdentity([first, entry('second', '林同学', ['小林'])], { name: '小林', aliases: [] }))
      .toEqual({ kind: 'ambiguous' })
  })

  test('merged cards do not obstruct the survivor and dismissed-only identities stay removed', () => {
    const first = entry('first'), removed = entry('removed', '张老师', [], 'dismissed')
    expect(resolveCastIdentity([first, removed], { name: '张老师', aliases: [] })).toEqual({ kind: 'matched', entry: first })
    expect(resolveCastIdentity([removed], { name: '张老师', aliases: [] })).toEqual({ kind: 'matched', entry: removed })
    expect(resolveCastIdentity([entry('accepted', '张老师', [], 'accepted')], { name: '张老师', aliases: [] }).kind).toBe('matched')
  })

  test('normalization handles display variants without matching unrelated names', () => {
    const first = entry('first', 'Alice')
    expect(resolveCastIdentity([first], { name: ' ＡＬＩＣＥ ', aliases: [] })).toEqual({ kind: 'matched', entry: first })
    expect(resolveCastIdentity([first], { name: 'Alicia', aliases: [] })).toEqual({ kind: 'new' })
  })

  test('updates retain previous names and aliases for later extraction', () => {
    expect(mergeCastAliases(entry('first', '林向远', ['小林']), { name: '林主任', aliases: ['小林', '主任'] }))
      .toEqual(['林向远', '小林', '主任'])
    expect(mergeCastAliases(entry('first', 'Alice', ['ＡＬＩＣＥ']), { name: 'alice', aliases: [] })).toEqual([])
  })
})
