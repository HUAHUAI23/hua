import { parseStoryboardDocument } from '@hua/chains'
import { ShotIdSchema } from '@hua/contracts'
import type { Shot } from '@hua/reference-video'
import { expect, it } from 'vitest'
import { readStoryboard, writeStoryboard } from '../src/storyboard.ts'

const shot: Shot = {
  shotId: ShotIdSchema.parse('sh_abc1'), startMs: 123, endMs: 410, frameMs: [123, 390],
  framing: '近景', camera: '', action: '转身\n回头', transition: '淡出', refs: ['@char_lin'],
  imagePrompt: '人物背影', videoPrompt: '她回头。\n镜头拉远。', limitations: ['快切'],
}

it('CHN 读取稳定镜号、秒数、动作、引用和首帧，REF 恢复毫秒与手改正文', () => {
  const content = writeStoryboard([shot])
  const parsed = parseStoryboardDocument(content)
  expect(parsed.ok).toBe(true)
  expect(parsed.shots[0]).toMatchObject({
    shotId: shot.shotId, duration: { kind: 'seconds', seconds: 1 }, firstFrame: shot.imagePrompt,
  })
  expect(parsed.shots[0]?.body).toContain(shot.action)
  expect(parsed.shots[0]?.source).toContain('"startMs":123')
  expect(parsed.shots[0]?.body).toContain('@char_lin')
  expect(readStoryboard(content)).toEqual([shot])
  expect(readStoryboard(content.replace('她回头。', '转身。'))).toEqual([{ ...shot, videoPrompt: '转身。\n镜头拉远。' }])
})

it('按原文定位第二镜的来源和引用，计入镜间空行并保留镜号', () => {
  const first = { ...shot, action: '转身', videoPrompt: '回头', imagePrompt: '', refs: [] }
  const shotId = ShotIdSchema.parse('sh_abc2')
  const content = writeStoryboard([first, { ...first, shotId, startMs: 410, endMs: 800, frameMs: [410] }])
  const lines = content.split('\n')
  expect(lines[13]).toMatch(/^source: /)
  expect(lines[19]).toBe('引用：[]')
  const invalid = { code: 'HUA_REF_INVALID_SHOT', shotId }
  expect(() => readStoryboard(lines.with(13, 'source: {').join('\n')))
    .toThrow(expect.objectContaining({ ...invalid, line: 14 }))
  const broken = lines.with(19, '引用：[').join('\n')
  expect(() => readStoryboard(broken)).toThrow(expect.objectContaining({ ...invalid, line: 20 }))
  expect(() => readStoryboard(broken.replace('\n\n', '\n\n\n')))
    .toThrow(expect.objectContaining({ ...invalid, line: 21 }))
})

it('无法保留的手写行、缺失的来源和提示词内的协议段均拒绝覆写', () => {
  const content = writeStoryboard([shot])
  const invalid = { code: 'HUA_REF_INVALID_SHOT' }
  expect(() => readStoryboard(content.replace('duration: 1s', 'duration: 8s')))
    .toThrow(expect.objectContaining({ ...invalid, line: 2, shotId: shot.shotId }))
  expect(() => readStoryboard(content.replace(/^source: .*\n/m, '')))
    .toThrow(expect.objectContaining({ ...invalid, line: 1, shotId: shot.shotId }))
  expect(() => writeStoryboard([{ ...shot, videoPrompt: '动作\n--- keyframe ---\n首帧' }]))
    .toThrow(expect.objectContaining(invalid))
  expect(() => writeStoryboard([{ ...shot, imagePrompt: ' 保留前导空格' }]))
    .toThrow(expect.objectContaining(invalid))
})
