import { describe,expect,test } from 'bun:test'
import type { PlaybookStage } from '@mina/contracts/modules/screenwriting'

import { addPlaybookStep,movePlaybookStep,createModuleKey,removePlaybookStep,setStepModuleParticipation } from './PlaybookEditorPage'

describe('method module creation', () => {
  test('creates stable valid keys for latin names', () => {
    expect(createModuleKey('Dialogue Polish')).toBe('X_dialogue_polish')
  })

  test('creates valid fallback keys for non-latin names', () => {
    expect(createModuleKey('对白润色')).toMatch(/^X_module_[a-f0-9]{8}$/)
  })
})

describe('method step configuration', () => {
  const stage = {
    deliverable: [{ docType: 'synopsis_package', id: 'sec_audience', placeholder: '', title: 'Audience' }],
    instruction: 'Write.',
    locale: 'en', title: 'Synopsis',
    source: 'override',
    stage: 1,
    steps: [{ checkpoint: 'required', mayActivate: [], modules: ['M01'], no: 1, title: 'First', writes: [] }],
  } satisfies PlaybookStage

  test('inserts intermediate text before the final result and preserves the final step identity', () => {
    const added = addPlaybookStep(stage, 'M02')
    expect(added.steps.map(step => step.no)).toEqual([1, 2])
    expect(added.steps[0]!.title).toBe('New step')
    expect(added.steps[0]!.modules).toEqual(['M02'])
    expect(added.steps[0]!.writes.map(item => item.docType)).toEqual(['step_result'])
    expect(added.steps[1]!.id).toBe('step_1_1')
    expect(added.steps[1]!.title).toBe('First')
    expect(added.steps[1]!.checkpoint).toBe('required')
    expect(added.steps[1]!.writes.map(item => item.docType)).toEqual(['synopsis_package'])
    expect(removePlaybookStep(added, 1)).toBe(added)
    const removed = removePlaybookStep(added, 0)
    expect(removed.steps).toHaveLength(1)
    expect(removed.steps[0]!.id).toBe('step_1_1')
    expect(removed.steps[0]!.no).toBe(1)
    expect(removed.steps[0]!.title).toBe('First')
  })

  test('reorders intermediates with stable ownership and keeps the stage result last', () => {
    const added = addPlaybookStep(addPlaybookStep(stage, 'M02'), 'M03')
    const moved = movePlaybookStep(added, 0, 1)
    expect(moved.steps.map(step => step.modules)).toEqual([['M03'], ['M02'], ['M01']])
    expect(moved.steps.map(step => step.no)).toEqual([1, 2, 3])
    expect(moved.steps[1]!.id).toBe(added.steps[0]!.id)
    expect(moved.steps[1]!.writes[0]!.ownerStepId).toBe(added.steps[0]!.id)
    expect(movePlaybookStep(moved, 0, -1)).toBe(moved)
    expect(movePlaybookStep(moved, 1, 1)).toBe(moved)
  })

  test('keeps fixed, routed, and disabled participation mutually exclusive', () => {
    const routed = setStepModuleParticipation(stage, 0, 'M01', 'on_demand')
    expect(routed.steps[0]?.mayActivate).toEqual(['M01'])
    expect(routed.steps[0]?.modules).toEqual([])
    const fixed = setStepModuleParticipation(routed, 0, 'M01', 'always')
    expect(fixed.steps[0]?.mayActivate).toEqual([])
    expect(fixed.steps[0]?.modules).toEqual(['M01'])
  })
})
