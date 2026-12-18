/** `shots_compile` 单镜协议的确定性解析测试。 */
import { ShotIdSchema } from '@hua/contracts'
import type { StoryboardDocumentShot } from '../src/writing/storyboard/protocol.ts'
import { parseShotsCompileOutput } from '../src/chains/shots-compile/chain.ts'
import { describe, expect, it } from 'vitest'

const shot: StoryboardDocumentShot = {
  index: 3,
  shotId: ShotIdSchema.parse('sh_c3d4'),
  title: '渡口',
  duration: { kind: 'seconds', seconds: 7 },
  body: '@char_lin 走到 @scene_dock。',
  raw: '',
}

describe('shots_compile production output', () => {
  it('parses a video body and optional opening keyframe', () => {
    const result = parseShotsCompileOutput([
      'duration: 9s',
      '---',
      '@char_lin 走到 @scene_dock，镜头缓慢推进。',
      '--- keyframe ---',
      '@char_lin 站在 @scene_dock 的木栈道边。',
    ].join('\n'), shot)

    expect(result).toEqual({
      ok: true,
      value: {
        body: '@char_lin 走到 @scene_dock，镜头缓慢推进。',
        firstFrame: '@char_lin 站在 @scene_dock 的木栈道边。',
        duration: 9,
      },
    })
  })

  it('accepts a fenced envelope because providers may preserve the protocol fence', () => {
    const result = parseShotsCompileOutput([
      '```text',
      'duration: 7s',
      '---',
      '保留手改对白：“别走。”',
      '```',
    ].join('\n'), { ...shot, body: '“别走。”' })

    expect(result).toMatchObject({
      ok: true,
      value: { body: '保留手改对白：“别走。”', duration: 7 },
    })
  })

  it('returns a repairable format issue for an empty body', () => {
    const result = parseShotsCompileOutput('duration: 7s\n---\n', shot)

    expect(result).toMatchObject({
      ok: false,
      kind: 'format',
      issues: [{ code: 'INVALID_SHOT_PRODUCTION', path: '$' }],
    })
  })
})
