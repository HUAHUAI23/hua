import { expect, it } from 'vitest'
import { parseShotText } from '../src/index.ts'

it('parses duration, first-frame text and predecessor references', () => {
  const result = parseShotText(`#shot 1 [sh_a001]\nduration: 4.5s\n---\nOpening action.\n--- keyframe ---\nOpening still.\n#shot 2 [sh_a002]\nduration: 4-8秒\ncontinues: sh_a001 | match the final pose\n---\nFollow-up action.`)
  expect(result).toEqual({
    shots: [
      { index: 1, shotId: 'sh_a001', duration: { kind: 'seconds', seconds: 5 }, body: 'Opening action.', firstFrame: 'Opening still.' },
      { index: 2, shotId: 'sh_a002', duration: { kind: 'seconds', seconds: 6 }, predecessor: 'sh_a001', body: 'Follow-up action.' },
    ],
    diagnostics: [],
  })
})

it('parses shot IDs with or without whitespace after the shot number', () => {
  const noWhitespace = parseShotText(`#shot 1[sh_a001]
---
A.
#shot 2[sh_a002]
continues: sh_a001 | match the final pose
---
B.`)
  const withWhitespace = parseShotText(`#shot 1 [sh_a001]
---
A.
#shot 2 [sh_a002]
continues: sh_a001 | match the final pose
---
B.`)
  expect(noWhitespace).toEqual(withWhitespace)
  expect(noWhitespace.shots.map(({ index, shotId, predecessor }) => ({ index, shotId, predecessor }))).toEqual([
    { index: 1, shotId: 'sh_a001', predecessor: undefined },
    { index: 2, shotId: 'sh_a002', predecessor: 'sh_a001' },
  ])
  expect(noWhitespace.diagnostics).toEqual([])
})

it.each(['keyframe', 'first_frame', '首帧', '关键帧'])('prefers the first-frame section over the %s header', (key) => {
  const result = parseShotText(`#shot 1
${key}: match the opening pose
---
Camera moves in.
--- keyframe ---
Wide shot.
Lights off.`)
  expect(result.shots).toEqual([{ index: 1, body: 'Camera moves in.', firstFrame: 'Wide shot.\nLights off.' }])
})

it('uses the first-frame header when the section is absent or blank', () => {
  const result = parseShotText(`#shot 1
首帧：街景
---
行人走近。
#shot 2
first_frame: Close-up.
---
She smiles.
--- keyframe ---
`)
  expect(result.shots).toEqual([
    { index: 1, body: '行人走近。', firstFrame: '街景' },
    { index: 2, body: 'She smiles.', firstFrame: 'Close-up.' },
  ])
})

it('reports duplicate shot numbers, missing predecessors and cycles', () => {
  const text = `#shot 1 [sh_a001]\ncontinues: sh_a003\n---\nA.\n#shot 1 [sh_a002]\ncontinues: sh_a001\n---\nB.\n#shot 3 [sh_a003]\ncontinues: sh_a002\n---\nC.`
  const result = parseShotText(text)
  expect(result.diagnostics).toEqual([
    { code: 'predecessor_cycle', shotIndex: 0 },
    { code: 'duplicate_shot_number', shotIndex: 1, value: '1' },
    { code: 'predecessor_cycle', shotIndex: 1 },
    { code: 'predecessor_cycle', shotIndex: 2 },
  ])
  expect(parseShotText(`#shot 1 [sh_a001]\ncontinues: sh_missing\n---\nA.`).diagnostics)
    .toEqual([{ code: 'missing_predecessor', shotIndex: 0, value: 'sh_missing' }])
})

it.each([
  ['continues', ''],
  ['continues', 's01'],
  ['predecessor', 'sh_123456789'],
  ['接续', 'shot_a001'],
])('reports an unreadable %s value "%s" without creating an edge', (key, value) => {
  const result = parseShotText(`#shot 1 [sh_a001]\n---\nA.\n#shot 2\n${key}: ${value}\n---\nB.`)
  expect(result.shots[1]).not.toHaveProperty('predecessor')
  expect(result.diagnostics).toEqual([{ code: 'invalid_predecessor', shotIndex: 1, value }])
})

it('reports a reference to a later shot in text order even when its number is smaller', () => {
  const result = parseShotText('#shot 2\ncontinues: sh_a001\n---\nB.\n#shot 1 [sh_a001]\n---\nA.')
  expect(result.diagnostics).toEqual([{ code: 'forward_predecessor', shotIndex: 0, value: 'sh_a001' }])
})

it('reports a self-loop and a repeated shot ID with different shot numbers', () => {
  const result = parseShotText('#shot 1 [sh_a001]\n接续：sh_a001\n---\nA.\n#shot 2 [sh_a001]\n---\nB.')
  expect(result.diagnostics).toEqual([
    { code: 'predecessor_cycle', shotIndex: 0 },
    { code: 'duplicate_shot_id', shotIndex: 1, value: 'sh_a001' },
  ])
})

it('reports the same self-loop with or without whitespace after the shot number', () => {
  const noWhitespace = parseShotText('#shot 1[sh_a001]\ncontinues: sh_a001\n---\nA.')
  const withWhitespace = parseShotText('#shot 1 [sh_a001]\ncontinues: sh_a001\n---\nA.')
  expect(noWhitespace).toEqual(withWhitespace)
  expect(noWhitespace.shots[0]?.shotId).toBe('sh_a001')
  expect(noWhitespace.diagnostics).toEqual([{ code: 'predecessor_cycle', shotIndex: 0 }])
})

it('reads default durations and Chinese settings with a bracketed predecessor', () => {
  const result = parseShotText(`#shot 1 [sh_a001]
duration: default
---
A.
#shot 2
时长：默认
接续：[sh_a001]｜保持姿势
首帧：侧脸
---
她转身。`)
  expect(result).toEqual({
    shots: [
      { index: 1, shotId: 'sh_a001', duration: { kind: 'default' }, body: 'A.' },
      { index: 2, duration: { kind: 'default' }, predecessor: 'sh_a001', firstFrame: '侧脸', body: '她转身。' },
    ],
    diagnostics: [],
  })
})

it('keeps invalid durations diagnosable and produces identical output for identical text', () => {
  const text = '#shot 1 [sh_a001]\nduration: someday\n---\nA.'
  expect(parseShotText(text).diagnostics).toEqual([{ code: 'invalid_duration', shotIndex: 0, value: 'someday' }])
  expect(parseShotText(text)).toEqual(parseShotText(text))
})
