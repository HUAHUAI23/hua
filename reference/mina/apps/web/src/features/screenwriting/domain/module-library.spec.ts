import { describe, expect, test } from 'bun:test'
import { normalizeScriptStage, type PlaybookStage, type ScriptPlaybookModule } from '@mina/contracts/modules/screenwriting'
import { matchesModule, moduleSummaryOf, moduleUses, setStepModuleParticipation, stepModules, usedModuleKeys } from './module-library'

const module = (key: string, name = key, activateWhen: string[] = []): ScriptPlaybookModule => ({
  key, stage: 1, locale: 'zh-Hans', name, activateWhen, params: {}, body: `${name}正文`, completeness: 'complete', isEnabled: true, source: 'custom', version: 1,
})
const stage = (number: number, title: string, steps: Array<{ modules?: string[]; mayActivate?: string[] }>): PlaybookStage => normalizeScriptStage({
  stage: number, title, locale: 'zh-Hans', instruction: '', source: 'override',
  deliverable: [{ docType: `result_${number}`, id: 'sec_body', title, placeholder: '' }],
  steps: steps.map((step, index) => ({ no: index + 1, title: `步骤 ${index + 1}`, modules: step.modules ?? [], mayActivate: step.mayActivate ?? [], writes: [], checkpoint: 'required' as const })),
})

const library = [module('X_a', '换皮言情', ['作者选择换皮']), module('X_b', '换肉世情'), module('X_c', '意图分析')].map(moduleSummaryOf)
const synopsis = stage(1, '梗概', [{ modules: ['X_c'] }, { modules: ['X_b'], mayActivate: ['X_a'] }])
const outline = stage(2, '大纲', [{ mayActivate: ['X_c'] }])

describe('module library', () => {
  test('a step lists its modules with how each one joins, fixed ones first', () => {
    expect(stepModules(synopsis.steps[1]!, library).map(row => [row.module?.name, row.participation])).toEqual([
      ['换肉世情', 'always'], ['换皮言情', 'on_demand'],
    ])
  })

  test('a module names every step that uses it across the method', () => {
    expect(moduleUses('X_c', [synopsis, outline])).toEqual([
      { stage: 1, stageTitle: '梗概', step: 1, stepTitle: '步骤 1', participation: 'always' },
      { stage: 2, stageTitle: '大纲', step: 1, stepTitle: '步骤 1', participation: 'on_demand' },
    ])
    expect([...usedModuleKeys([outline])]).toEqual(['X_c'])
  })

  test('adding, switching and removing a module touches only that step and keeps the author’s order', () => {
    const added = setStepModuleParticipation(synopsis, 0, 'X_a', 'always')
    expect(added.steps[0]!.modules).toEqual(['X_c', 'X_a'])
    const switched = setStepModuleParticipation(added, 0, 'X_a', 'on_demand')
    expect(switched.steps[0]!.modules).toEqual(['X_c'])
    expect(switched.steps[0]!.mayActivate).toEqual(['X_a'])
    expect(setStepModuleParticipation(switched, 0, 'X_a', 'off').steps[0]!.mayActivate).toEqual([])
    expect(switched.steps[1]).toEqual(synopsis.steps[1])
  })

  test('summaries carry no instructions and search goes by name', () => {
    expect('body' in library[0]!).toBe(false)
    expect(library[0]!.bodyLength).toBeGreaterThan(0)
    expect(library.filter(item => matchesModule(item, '换皮')).map(item => item.key)).toEqual(['X_a'])
  })
})
