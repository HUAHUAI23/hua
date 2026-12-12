import { describe, expect, test } from 'bun:test'

import { byPrice, creditsPerYuan, nextPack, packTotal, worseValuePacks } from './credit-top-up-packs'

const pack = (id: string, yuan: number, credits: number, bonusCredits = 0) => ({ id, amountMinor: yuan * 100, credits, bonusCredits })

describe('credit top-up packs', () => {
  test('a pack is read as its total and its credits per yuan', () => {
    expect(packTotal(pack('a', 30, 3_000, 150))).toBe(3_150)
    expect(creditsPerYuan(pack('a', 30, 3_000, 150))).toBe(105)
  })

  test('flags a dearer pack that gives fewer credits per yuan than a cheaper one', () => {
    const packs = [pack('big', 100, 9_000), pack('small', 10, 1_000), pack('mid', 30, 3_300)]
    expect(byPrice(packs).map(item => item.id)).toEqual(['small', 'mid', 'big'])
    expect([...worseValuePacks(packs)]).toEqual(['big'])
    expect(worseValuePacks([pack('a', 10, 1_000), pack('b', 20, 2_000)]).size).toBe(0)
  })

  test('a new pack doubles the dearest one, or starts at ten yuan', () => {
    expect(nextPack([pack('a', 10, 1_000), pack('b', 68, 6_800, 500)], 'n')).toEqual({ id: 'n', amountMinor: 13_600, credits: 13_600, bonusCredits: 0 })
    expect(nextPack([], 'n')).toEqual({ id: 'n', amountMinor: 1_000, credits: 1_000, bonusCredits: 0 })
  })
})
