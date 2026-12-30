import { describe, expect, test } from 'bun:test'

import { parseStoryboardProtocol } from '../../../compiler/envelope-parser'
import { promptPackModules } from '../../prompt-pack'
import { storyboardWritingPrompts } from './prompt'

const pack = (locale: 'zh-Hans' | 'en') => promptPackModules('writing.storyboard')(locale).map(module => module.content).join('\n')

describe('storyboard generation units', () => {
  test('the same running time can carry a single composition, internal cuts, or separate units', () => {
    const block = (id: string, index: number, seconds: number, body: string) =>
      `#shot ${index} [${id}]\nduration: ${seconds}s\n---\n${body}`
    for (const blocks of [
      [block('sh_abcd', 1, 8, '同一构图，两人先后说话。')],
      [block('sh_abcd', 1, 8, '甲说话。切。乙回答。')],
      [block('sh_abcd', 1, 3, '甲说话。'), block('sh_efgh', 2, 5, '乙回答。')],
    ]) {
      const result = parseStoryboardProtocol(blocks.join('\n\n'))
      expect(result.errors).toEqual([])
      expect(result.value).toHaveLength(blocks.length)
      expect(result.value?.map(shot => shot.shotId)).toEqual(['sh_abcd', 'sh_efgh'].slice(0, blocks.length))
      expect(result.value?.reduce((total, shot) => total + (shot.duration?.kind === 'seconds' ? shot.duration.seconds : 0), 0)).toBe(8)
    }
  })

  test('a length only has the authority of its source and does not prescribe a division', () => {
    expect(pack('zh-Hans')).toContain('约束强度取决于用户原话和交付格式')
    expect(pack('en')).toContain('The original request and delivery format determine how binding a target duration is')
    expect(pack('zh-Hans')).toContain('差值本身不能证明需要重写')
    expect(pack('en')).toContain('no fixed ratio between units, compositions, actions or speakers')
    for (const locale of ['zh-Hans', 'en'] as const) {
      expect(pack(locale)).not.toMatch(/按对话的段落划分|换人说话都是|Divide a dialogue scene by|a change of speaker are cuts/i)
    }
  })

  test('a change in screen direction has observable conditions and more than one possible reading', () => {
    expect(pack('zh-Hans')).toContain('机位跨越主轴时')
    expect(pack('zh-Hans')).toContain('观众可能误判')
    expect(pack('zh-Hans')).toContain('视点有意变化时')
    expect(pack('en')).toContain('screen order, gaze or apparent motion may reverse')
    expect(pack('en')).toContain('the viewpoint deliberately changes')
    expect(pack('zh-Hans')).not.toMatch(/禁止越轴|必须.*过渡镜头|越轴时先/)
    expect(pack('en')).not.toMatch(/never cross the axis|must insert a neutral shot/i)
  })

  test('format conversion and scoped edits preserve the requested content and the identifiers for retained units', () => {
    expect(pack('zh-Hans')).toContain('局部修订仅授权变更指定范围')
    expect(pack('en')).toContain('the content, timing, order and established choices are part of the preservation scope')
    const zh = storyboardWritingPrompts.outputProtocol('zh-Hans'), en = storyboardWritingPrompts.outputProtocol('en')
    for (const protocol of [zh, en]) {
      for (const token of ['#shot', 'sh_', 'duration: <n>s', 'duration: default', '---']) expect(protocol).toContain(token)
    }
    expect(zh).toContain('延续原单元时沿用原标识')
    expect(en).toContain('An id alone is no reason to retain a unit')
  })
})
