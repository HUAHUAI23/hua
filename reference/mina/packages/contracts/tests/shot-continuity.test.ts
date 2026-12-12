import { describe, expect, test } from 'bun:test'

import { replaceStoryboardShot } from '../src/modules/series/storyboard-edit'
import { parseStoryboardProtocol } from '../src/modules/series/storyboard-protocol'
import { shotCompileStaleness, shotTextDigest, type ShotCompileInputs } from '../src/modules/series/shot-compile-inputs'
import { continuationShotText, continuityOffFact, firstFrameContinuationFact, noImageInputFact, seamReviewText, storyboardContinuityText } from '../src/modules/series/shot-continuity-facts'

const storyboard = [
  '#shot 1 [sh_a1b2]',
  'duration: 12s',
  '---',
  'She walks down the corridor.',
  '',
  '#shot 2 [sh_c3d4]',
  'duration: 8s',
  '接续: sh_a1b2｜同一条走廊，镜头一直跟着她',
  '---',
  'She reaches the door.',
].join('\n')

describe('shot continuity in the storyboard protocol', () => {
  test('a continuation line names an earlier unit and its basis', () => {
    const parsed = parseStoryboardProtocol(storyboard)
    expect(parsed.ok).toBe(true)
    expect(parsed.value[0]!.continues).toBeUndefined()
    expect(parsed.value[1]!.continues).toEqual({ shotId: 'sh_a1b2', basis: '同一条走廊，镜头一直跟着她' })
    expect(parsed.value[1]!.body.trim()).toBe('She reaches the door.')
  })

  test('the English key, bracketed ids and no basis read the same', () => {
    const parsed = parseStoryboardProtocol(storyboard.replace('接续: sh_a1b2｜同一条走廊，镜头一直跟着她', 'continues: [sh_a1b2]'))
    expect(parsed.value[1]!.continues).toEqual({ shotId: 'sh_a1b2' })
  })

  test('a unit cannot continue itself or a later unit: it is read as a cut, with a warning', () => {
    const forward = [
      '#shot 1 [sh_a1b2]', 'duration: 6s', 'continues: sh_c3d4 | same take', '---', 'One.', '',
      '#shot 2 [sh_c3d4]', 'duration: 6s', 'continues: sh_c3d4', '---', 'Two.',
    ].join('\n')
    const parsed = parseStoryboardProtocol(forward)
    expect(parsed.value.every(shot => !shot.continues)).toBe(true)
    expect(parsed.warnings.length).toBeGreaterThanOrEqual(2)
    // Kept on the unit, with why, so the people and the agent see a line that does nothing (design 39).
    expect(parsed.value[0]!.unreadContinuation).toEqual({ written: 'sh_c3d4 | same take', reason: 'later' })
    expect(parsed.value[1]!.unreadContinuation).toEqual({ written: 'sh_c3d4', reason: 'itself' })
  })

  test('a line naming no shot id, or an id the storyboard has not, is read as a cut and says why (design 39)', () => {
    const parsed = parseStoryboardProtocol(storyboard.replace('接续: sh_a1b2｜同一条走廊，镜头一直跟着她', '接续: 上一镜｜同一条走廊'))
    expect(parsed.value[1]!.unreadContinuation).toEqual({ written: '上一镜｜同一条走廊', reason: 'no_shot_id' })
    const gone = parseStoryboardProtocol(storyboard.replace('接续: sh_a1b2', '接续: sh_zz99'))
    expect(gone.value[1]!.continues).toBeUndefined()
    expect(gone.value[1]!.unreadContinuation?.reason).toBe('missing')
    expect(parseStoryboardProtocol(storyboard).value[1]!.unreadContinuation).toBeUndefined()
  })

  test('editing a continued shot keeps its line unless the edit changes it', () => {
    const content = (result: ReturnType<typeof replaceStoryboardShot>) => { if (!result.ok) throw new Error(JSON.stringify(result.errors)); return result.content }
    const kept = content(replaceStoryboardShot(storyboard, 'sh_c3d4', { body: 'She opens the door.' }))
    expect(parseStoryboardProtocol(kept).value[1]!.continues?.shotId).toBe('sh_a1b2')
    expect(parseStoryboardProtocol(kept).value[1]!.body.trim()).toBe('She opens the door.')
    const cut = content(replaceStoryboardShot(storyboard, 'sh_c3d4', { body: 'She opens the door.', continues: null }))
    expect(parseStoryboardProtocol(cut).value[1]!.continues).toBeUndefined()
  })
})

describe('shot continuity staleness', () => {
  const shot = { body: 'She reaches the door.', duration: { kind: 'seconds', seconds: 8 }, title: '' }
  const recorded = (continues?: string): ShotCompileInputs => ({ shot: shotTextDigest(shot), refs: [], ...(continues ? { continues } : {}) })

  test('compiled as a continuation and still one: current', () => {
    expect(shotCompileStaleness(recorded('sh_a1b2'), { shot: { ...shot, continues: { shotId: 'sh_a1b2' } }, continuity: true })).toEqual([])
  })

  test('the storyboard adds, drops or re-points the continuation: out of date', () => {
    expect(shotCompileStaleness(recorded(), { shot: { ...shot, continues: { shotId: 'sh_a1b2' } }, continuity: true })).toEqual(['continuity_changed'])
    expect(shotCompileStaleness(recorded('sh_a1b2'), { shot, continuity: true })).toEqual(['continuity_changed'])
    expect(shotCompileStaleness(recorded('sh_a1b2'), { shot: { ...shot, continues: { shotId: 'sh_zz99' } }, continuity: true })).toEqual(['continuity_changed'])
  })

  test('compiled as a continuation but not reading that frame: its image numbers are one off (design 39)', () => {
    const continued = { shot: { ...shot, continues: { shotId: 'sh_a1b2' } }, continuity: true }
    expect(shotCompileStaleness(recorded('sh_a1b2'), { ...continued, continuationLinked: false })).toEqual(['continuation_unlinked'])
    expect(shotCompileStaleness(recorded('sh_a1b2'), { ...continued, continuationLinked: true })).toEqual([])
    // Re-pointed as well: one reason, the one that says what changed.
    expect(shotCompileStaleness(recorded('sh_a1b2'), { shot, continuity: true, continuationLinked: false })).toEqual(['continuity_changed'])
    expect(shotCompileStaleness(recorded(), { shot, continuity: true, continuationLinked: false })).toEqual([])
  })

  test('switching continuity off makes a compiled continuation out of date, and a plain shot stays current', () => {
    expect(shotCompileStaleness(recorded('sh_a1b2'), { shot: { ...shot, continues: { shotId: 'sh_a1b2' } }, continuity: false })).toEqual(['continuity_changed'])
    expect(shotCompileStaleness(recorded(), { shot: { ...shot, continues: { shotId: 'sh_a1b2' } }, continuity: false })).toEqual([])
  })

  test('a caller that does not know the switch does not judge continuity', () => {
    expect(shotCompileStaleness(recorded(), { shot: { ...shot, continues: { shotId: 'sh_a1b2' } } })).toEqual([])
  })
})

describe('shot continuity facts', () => {
  test('facts state conditions and results; they never tell the model what to choose', () => {
    const texts = [
      storyboardContinuityText('en', { maxSeconds: 15, reference: true }), storyboardContinuityText('zh-Hans', { reference: false }),
      continuationShotText('en', { previousLabel: 'shot 1', previousShotId: 'sh_a1b2', basis: 'same corridor' }), seamReviewText('zh-Hans'), continuityOffFact,
    ]
    for (const text of texts) {
      expect(text).not.toMatch(/\b(should|prefer|must|for example|e\.g\.)\b/i)
      expect(text).not.toMatch(/应该|应当|尽量|优先|建议|例如|比如/)
    }
    expect(texts[0]).toContain('15 seconds')
    expect(texts[1]).not.toContain('参考片')
    // Design 39: a continuation of a unit further back, and a model that takes no image.
    expect(texts[1]).toContain('中间的单元播完后，本单元从被接续单元最后一帧的状态接起')
    // Design 40: the role of image 1 is the body's, and a seam is judged by the role the compiled prompt gave it.
    expect(texts[1]).toContain('图1起什么作用，由本单元正文怎么写它决定')
    expect(seamReviewText('en')).toContain('when the body writes this shot\'s own camera, the seam is a cut')
    expect(storyboardContinuityText('zh-Hans', { reference: false, takesImages: false })).toContain(noImageInputFact('zh-Hans'))
    // A first-frame-only model: the body cannot move a continuation's opening (design 40).
    expect(storyboardContinuityText('en', { reference: false, firstFrameOnly: true })).toContain(firstFrameContinuationFact('en'))
    expect(continuationShotText('zh-Hans', { previousLabel: '第1镜', previousShotId: 'sh_a1b2', firstFrameOnly: true })).toContain(firstFrameContinuationFact('zh-Hans'))
    expect(texts.join('\n')).not.toContain(firstFrameContinuationFact('en'))
    expect(firstFrameContinuationFact('zh-Hans')).not.toMatch(/应该|应当|尽量|优先|建议|例如|比如/)
    expect(texts[1]).not.toContain(noImageInputFact('zh-Hans'))
    expect(noImageInputFact('en')).not.toMatch(/\b(should|prefer|must)\b/i)
  })
})
