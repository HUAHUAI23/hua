import { describe, expect, test } from 'bun:test'

import { compareSections, contentSections } from './content-diff'
import { priceSplit } from './market-format'

const labels = { chain: (key: string) => key, stage: (stage: number, title: string) => `${stage} ${title}` }

describe('market domain', () => {
  test('the price split matches the server: the two parts add up to the price', () => {
    expect(priceSplit(5, 2000)).toEqual({ commission: 1, seller: 4 })
    const split = priceSplit(7, 1500)
    expect(Math.round((split.commission + split.seller) * 100) / 100).toBe(7)
  })

  test('review marks sections that are new or changed since the previous version', () => {
    const previous = contentSections({ kind: 'studio', locale: 'zh-Hans', studio: { chains: { 'writing.screenplay': [{ name: 'A', content: 'one', isEnabled: true }], 'conversation.general': [{ name: 'B', content: 'b', isEnabled: true }] } } }, labels)
    const current = contentSections({ kind: 'studio', locale: 'zh-Hans', studio: { chains: { 'writing.screenplay': [{ name: 'A', content: 'two', isEnabled: true }, { name: 'C', content: 'c', isEnabled: true }] } } }, labels)
    const { changes, removed } = compareSections(current, previous)
    expect(changes.map(change => change.change)).toEqual(['changed', 'added'])
    expect(removed.map(section => section.title)).toEqual(['conversation.general · B'])
    expect(compareSections(current, undefined).changes.every(change => change.change === 'same')).toBe(true)
  })
})
