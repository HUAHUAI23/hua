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

it('keeps invalid durations diagnosable and produces identical output for identical text', () => {
  const text = '#shot 1 [sh_a001]\nduration: someday\n---\nA.'
  expect(parseShotText(text).diagnostics).toEqual([{ code: 'invalid_duration', shotIndex: 0, value: 'someday' }])
  expect(parseShotText(text)).toEqual(parseShotText(text))
})
