import { describe, expect, test } from 'bun:test'

import { appendScriptPrompt, breakdownPrompt, normalizeScriptPrompt } from './stage-prompts'

describe('series studio stage prompts', () => {
  test('AI planning requires episode duration and derives count from the script when omitted', () => {
    const prompt = normalizeScriptPrompt({ episodeSeconds: 180 }, 'zh-Hans')

    expect(prompt).toContain('剧情语义')
    expect(prompt).toContain('每集约 3 分钟')
    expect(prompt).toContain('判断本批应分成多少集')
    expect(prompt).toContain('第N集')
    expect(prompt).toContain('从 1 连续编号')
  })

  test('a duration that is not whole minutes keeps its seconds in the prompt', () => {
    const prompt = normalizeScriptPrompt({ episodeSeconds: 210 }, 'zh-Hans')

    expect(prompt).toContain('每集约 3 分 30 秒')
  })

  test('AI planning accepts an optional episode count reference', () => {
    const prompt = normalizeScriptPrompt({ episodeCount: 12, episodeSeconds: 180 }, 'zh-Hans')

    expect(prompt).toContain('每集约 3 分钟')
    expect(prompt).toContain('本批约 12 集作为参考')
  })

  test('an appended batch continues numbering without touching settled material', () => {
    const prompt = appendScriptPrompt({ plan: { episodeSeconds: 210 }, startingEpisode: 11 }, 'zh-Hans')

    expect(prompt).toContain('第 11 集开始连续编号')
    expect(prompt).toContain('不要改动或重排前面的内容')
  })

  test('finalizing uses the established boundaries without accepting new parameters', () => {
    const prompt = breakdownPrompt('zh-Hans')

    expect(prompt).toContain('直接落实为分集')
    expect(prompt).toContain('不要重写或重排')
    expect(prompt).not.toContain('分钟')
  })
})
