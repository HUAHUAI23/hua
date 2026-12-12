/**
 * A storyboard shot is one video generation (docs/design/agent-plaza/15). A canary storyboard was
 * re-divided into a one-line-per-shot list of 4 s units because revision anchored on the old shots;
 * these standards are what keeps a revision from doing that. They are prompt standards, so the
 * test holds their presence, not a model's behaviour.
 */
import { describe, expect, test } from 'bun:test'

import { createProductionPack } from '../../../../agent-capabilities/production/pack'
import { promptPackModules } from '../../prompt-pack'
import { storyboardWritingPrompts } from './prompt'

const pack = (locale: 'zh-Hans' | 'en') => promptPackModules('writing.storyboard')(locale).map(module => module.content).join('\n')
const inert = new Proxy({}, { get: () => new Proxy({}, { get: () => async () => undefined }) }) as never

describe('generation units in the storyboard standards', () => {
  test('a dialogue scene is divided by its passages; a change of speaker is a cut inside a unit', () => {
    expect(pack('zh-Hans')).toContain('对话场面按对话的段落划分单元')
    expect(pack('zh-Hans')).toContain('换人说话都是单元内部的构图切换')
    expect(pack('en')).toContain('Divide a dialogue scene by its passages')
    expect(pack('en')).toContain('a change of speaker are cuts between compositions inside it')
  })

  test('the target length is not reached by compressing units below what their content needs', () => {
    expect(pack('zh-Hans')).toContain('目标总时长是要接近的目标，不是压缩单元的理由')
    expect(pack('en')).toContain('The target length is a goal to approach, not a reason to compress units')
  })

  test('a re-division rewrites the storyboard; only a finished storyboard the user gives is normalized as it is', () => {
    expect(pack('zh-Hans')).toContain('就是重新划分：按新的划分重写整份分镜')
    expect(pack('zh-Hans')).toContain('Mina 先前写出的分镜版本、剧本里按段落标出的时间区间，都不是成品分镜')
    expect(pack('en')).toContain('is a re-division: rewrite the whole storyboard on the new division')
    expect(pack('en')).toContain("Mina's own earlier storyboard versions and the time ranges a screenplay puts on its passages are not one")
  })

  test('shot ids follow the division; a unit is never kept only for its id', () => {
    const zh = storyboardWritingPrompts.outputProtocol('zh-Hans'), en = storyboardWritingPrompts.outputProtocol('en')
    expect(zh).toContain('不能只为保留 id 而保留一个单元')
    expect(en).toContain('never keep a unit only to keep its id')
    expect(zh).not.toContain('已有镜头的 id 必须原样保留')
    expect(en).not.toContain("keep every existing shot's id exactly as it is")
  })

  test('the agent works toward the target length and asks for a re-division when the state shows one-composition units', () => {
    const note = createProductionPack(inert).domainNote
    const zh = typeof note === 'function' ? note('zh-Hans') : String(note), en = typeof note === 'function' ? note('en') : String(note)
    expect(zh).toContain('不要要求总时长严格等于目标')
    expect(zh).toContain('要求按每场戏的段落划分单元')
    expect(en).toContain('never require it to equal the target exactly')
    expect(en).toContain('ask for units divided by the passages of each scene')
  })
})
