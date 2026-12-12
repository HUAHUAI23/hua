import { expect,test } from 'bun:test'
import { normalizeScriptStage,validateWorkflow } from '@mina/contracts/modules/screenwriting'
import { resolveScriptPlaybook,validateResolvedPlaybook } from './playbook-resolution'

test('the default method composes two whole-work stages with the two episode templates', () => {
  const resolved = resolveScriptPlaybook('zh-Hans')
  expect(validateResolvedPlaybook(resolved)).toEqual([])
  expect(resolved.stages.map(stage => stage.preset)).toEqual([undefined, undefined, 'episode_outline', 'episode_script'])
  expect(resolved.stages.map(stage => stage.episodic?.batchSize)).toEqual([undefined, undefined, 5, 1])
  expect(resolved.stages.map(stage => stage.episodic?.continuity)).toEqual([undefined, undefined, 3, 3])
  // Scripts follow outlines episode by episode; every step stays on its automatic timeline.
  expect(resolved.stages.map(stage => stage.episodic?.follows)).toEqual([undefined, undefined, undefined, 3])
  expect(resolved.stages.every(stage => stage.steps.every(step => step.context?.sources === undefined))).toBe(true)
  expect(resolved.stages.map(stage => stage.steps.length)).toEqual([5, 6, 6, 6])
  expect(resolved.stages.every(stage => !('validation' in stage))).toBe(true)
  expect(resolved.modules).toHaveLength(41)
  expect(resolved.modules.find(module => module.key === 'M01')!.body.length).toBeGreaterThan(1000)
})

test('method prose including arbitrary conventions is preserved byte for byte', () => {
  const base = resolveScriptPlaybook('en')
  const instruction = '[角色定义]\nUse ~custom and $schema as author conventions.\n[流式谈话与动态激活机制]\n自由创作。'
  const resolved = resolveScriptPlaybook('en', { stages: [{ ...base.stages[0]!, instruction }] })
  expect(resolved.stages[0]!.instruction).toBe(instruction)
})

test('any stage may be removed or reordered; a workflow needs only one stage', () => {
  const base = resolveScriptPlaybook('en')
  const resolved = resolveScriptPlaybook('en', { stageOrder: [8, 3, 4], stages: [{ ...base.stages[0]!, stage: 8, title: 'Characters first' }] })
  expect(resolved.stages.map(stage => stage.stage)).toEqual([8, 3, 4])
  expect(validateWorkflow(resolved.stages)).toEqual([])
  expect(validateWorkflow(resolveScriptPlaybook('en', { stageOrder: [1, 2, 4] }).stages)).toEqual([])
  expect(validateWorkflow(resolveScriptPlaybook('en', { stageOrder: [4, 3] }).stages)).toEqual([])
  expect(validateWorkflow(resolveScriptPlaybook('en', { stageOrder: [1] }).stages)).toEqual([])
  expect(validateWorkflow([])).toContain('workflow_requires_stage')
})

test('episode advance is a capability any stage can take or drop', () => {
  const base = resolveScriptPlaybook('en').stages
  const episodicSynopsis = normalizeScriptStage({ ...base[0]!, episodic: { batchSize: 2, resumeStep: 1, continuity: 1 } })
  expect(episodicSynopsis.steps.flatMap(step => step.writes).every(write => write.scope === 'cursor_each')).toBe(true)
  const wholeScript = normalizeScriptStage({ ...base[3]!, episodic: undefined })
  expect(wholeScript.steps.flatMap(step => step.writes).every(write => write.scope === 'stage')).toBe(true)
  expect(validateWorkflow([episodicSynopsis, base[1]!, base[2]!, wholeScript])).toEqual([])
  expect(validateWorkflow([{ ...base[0]!, episodic: { batchSize: 2, resumeStep: 1, continuity: 0 } }])).toContain('workflow_output_scope_mismatch:1:1')
})

test('stage results stay owned by one stage and the last step delivers them', () => {
  const base = resolveScriptPlaybook('en').stages
  expect(validateWorkflow([base[0]!, { ...base[1]!, deliverable: base[0]!.deliverable }])).toContain('workflow_shared_stage_result:2:synopsis_package')
  expect(validateWorkflow([{ ...base[0]!, steps: base[0]!.steps.slice(0, -1) }])).toContain('workflow_stage_result_mismatch:1')
})

test('step count and batch size are configurable without changing the required outputs', () => {
  const base = resolveScriptPlaybook('en')
  const stages = base.stages.map(stage => stage.episodic ? { ...stage, episodic: { ...stage.episodic, batchSize: 4 } } : stage)
  expect(validateResolvedPlaybook({ ...base, stages })).toEqual([])
  stages[2]!.episodic!.resumeStep = 9
  expect(validateResolvedPlaybook({ ...base, stages })).toContain('workflow_invalid_resume_step:3')
})

test('custom module keys and prose do not require a built-in naming convention', () => {
  const base = resolveScriptPlaybook('en')
  const module = { ...base.modules[0]!, key: '自由·实验方法', body: 'Custom symbols are creative content.' }
  const resolved = resolveScriptPlaybook('en', { modules: [module] })
  expect(validateResolvedPlaybook(resolved)).toEqual([])
  expect(resolved.modules.find(item => item.key === '自由·实验方法')!.body).toBe(module.body)
})
