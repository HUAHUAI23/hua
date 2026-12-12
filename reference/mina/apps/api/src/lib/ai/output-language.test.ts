import { describe, expect, test } from 'bun:test'

import { mandatoryOutputLanguageProtocol } from './output-language'

describe('working language protocol', () => {
  test('words spoken in the video keep the work\'s language, and the person may ask for another', () => {
    const zh = mandatoryOutputLanguageProtocol('zh-Hans')
    expect(zh).toContain('成片里说出或唱出的话（台词、口播、旁白、歌词）属于作品，用作品的语言')
    expect(zh).toContain('用户要求某部分用别的语言时，按用户的要求')
    expect(zh).not.toContain('不得因')
    const en = mandatoryOutputLanguageProtocol('en')
    expect(en).toContain('Words spoken or sung in the video')
    expect(en).toContain('follow the person')
    expect(en).not.toContain('overrides')
  })
})
