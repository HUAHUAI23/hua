import { describe, expect, test } from 'bun:test'

import { collapseRepeatedLead } from './repeated-text'

describe('collapseRepeatedLead', () => {
  const passage = '我会把“真人风格”理解为写实真人呈现，并暂按保留原片的故事、节奏来推进。'

  test('an opening passage sent again at once is kept once, with what follows', () => {
    expect(collapseRepeatedLead(`${passage}${passage}`)).toBe(passage)
    expect(collapseRepeatedLead(`${passage}${passage}依照这个理解，我先拆解参考片。`)).toBe(`${passage}依照这个理解，我先拆解参考片。`)
    expect(collapseRepeatedLead(`${passage}\n\n${passage}\n\n然后继续。`)).toBe(`${passage}\n\n然后继续。`)
  })

  test('anything that is not an exact repeat of the opening is left as written', () => {
    expect(collapseRepeatedLead(`${passage} **${passage}**`)).toBe(`${passage} **${passage}**`)
    expect(collapseRepeatedLead(`${passage}${passage.slice(0, -2)}。`)).toBe(`${passage}${passage.slice(0, -2)}。`)
    expect(collapseRepeatedLead('好的。好的。')).toBe('好的。好的。')
    expect(collapseRepeatedLead(`Intro. ${passage}${passage}`)).toBe(`Intro. ${passage}${passage}`)
    expect(collapseRepeatedLead('')).toBe('')
  })
})
