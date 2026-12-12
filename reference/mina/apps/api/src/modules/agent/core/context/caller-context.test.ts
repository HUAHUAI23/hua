import { describe, expect, test } from 'bun:test'

import { callerContextText, withCallerContext } from './caller-context'

const input = (callerContext?: { personWords?: string; brief?: string }) => ({ locale: 'zh-Hans' as const, run: { callerContext } as never })

describe('the session background a chain called by the agent reads', () => {
  test('the person\'s words verbatim and the brief, each with its source, before the call', () => {
    const text = callerContextText(input({ personWords: '女主是美国人\n场景可以自己造，只要求风格', brief: '- 女主是美国人（出处：人）' }))
    expect(text).toContain('# 会话背景')
    expect(text).toContain('出处：人；按时间顺序，原话照录')
    expect(text).toContain('女主是美国人\n场景可以自己造，只要求风格')
    expect(text).toContain('需求摘要（每条注明出处）')
  })

  test('nothing when the run was not called by an agent', () => {
    expect(callerContextText(input())).toBe('')
    expect(callerContextText(input({ personWords: '  ' }))).toBe('')
    const messages = [{ role: 'user' as const, content: 'x' }]
    expect(withCallerContext(input(), messages)).toBe(messages)
  })

  test('comes first in the chain\'s history', () => {
    const messages = withCallerContext(input({ personWords: '用我的资产' }), [{ role: 'user', content: '写分镜' }])
    expect(messages).toHaveLength(2)
    expect(JSON.stringify(messages[0])).toContain('用我的资产')
    expect(messages[1]).toEqual({ role: 'user', content: '写分镜' })
  })
})
