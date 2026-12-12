import { expect, test } from 'bun:test'
import type { ScriptCheckpointRecord } from '@mina/contracts/modules/screenwriting'
import { groupScriptHistory } from './history-presentation'

test('history groups episodes before steps, retaining every confirmation and supporting episode search', () => {
  const point = (episode: number, step: number, sequence: number) => ({ id: String(sequence), stage: 4, kind: 'commit',
    cursorFrom: episode, cursorTo: episode, sequence, label: { step, stepTitle: `Step ${step}`, stageTitle: 'Scripts' } } as ScriptCheckpointRecord)
  const items = [point(2, 1, 8), point(1, 6, 7), point(1, 1, 2), point(2, 6, 14), point(1, 1, 1)]
  expect(groupScriptHistory(items, 4, '').map(group => ({ episode: group.from, ids: group.items.map(item => item.id) })))
    .toEqual([{ episode: 1, ids: ['2', '1', '7'] }, { episode: 2, ids: ['8', '14'] }])
  expect(groupScriptHistory(items, 4, '第2集').map(group => group.from)).toEqual([2])
  expect(groupScriptHistory(items, 4, 'Episode 1')[0]?.items).toHaveLength(3)
  expect(groupScriptHistory(items, 4, 'Step 6').flatMap(group => group.items.map(item => item.id))).toEqual(['7', '14'])
})

test('revisions sit on the timeline beside the step that writes their manuscript; baselines and restores do not', () => {
  const point = (kind: ScriptCheckpointRecord['kind'], sequence: number) => ({ id: String(sequence), stage: 3, kind,
    cursorFrom: 2, cursorTo: 2, sequence, label: { step: 1, stepTitle: 'Outline', stageTitle: 'Beats' } } as ScriptCheckpointRecord)
  expect(groupScriptHistory([point('commit', 1), point('amend', 3), point('baseline', 2), point('restore', 4)], 3, '')[0]?.items.map(item => item.id))
    .toEqual(['3', '1'])
})
