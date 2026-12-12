import { describe, expect, test } from 'bun:test'
import { normalizeScriptStage, PlaybookStageSchema, validateWorkflow, validateScriptContextSources, type PlaybookStage } from '@mina/contracts/modules/screenwriting'
import { episodeRangeChoices, episodeRangeLabel, guidedStepInstruction, insertAuthoredStep, referenceEpisodeDirection, sameEpisodeRange, stepReferenceOptions } from './step-authoring'
import { bindMessages } from '../../../lib/i18n-messages'
import { createStage, setEpisodic } from './stage-authoring'

const stage = normalizeScriptStage({ stage: 1, title: '梗概', locale: 'zh-Hans', source: 'override', instruction: '创作指导',
  deliverable: [{ docType: 'synopsis_package', id: 'sec_body', title: '梗概', placeholder: '' }],
  steps: ['初稿', '审稿', '整合'].map((title, index) => ({ id: `stable-${index}`, no: index + 1, title, modules: [], mayActivate: [], writes: [], checkpoint: 'required' as const })),
} satisfies PlaybookStage)

describe('guided step authoring', () => {
  test('inserts a rewrite after its source, preserves that source and the final owner, and rejects moving it before its source', () => {
    const rewritten = insertAuthoredStep(stage, 1, { title: '改写稿', instruction: '改写初稿', context: { includeInitialInput: false, sources: [{ kind: 'step_final', stage: 1, step: 1, stepId: 'stable-0' }] }, checkpoint: 'required' })
    expect(rewritten.steps[0]).toEqual(stage.steps[0])
    expect(rewritten.steps[1]!.writes[0]!.ownerStepId).toBe(rewritten.steps[1]!.id)
    expect(rewritten.steps[1]!.writes[0]!.docType).toBe('step_result')
    expect(rewritten.steps.at(-1)!.writes).toEqual(stage.steps.at(-1)!.writes)
    expect(validateScriptContextSources([rewritten])).toEqual([])
    const reordered = { ...rewritten, steps: [rewritten.steps[1]!, rewritten.steps[0]!, ...rewritten.steps.slice(2)].map((step, index) => ({ ...step, no: index + 1 })) }
    expect(validateScriptContextSources([reordered])).toContain('context_source_must_precede_step:1:1:1')
  })
  test('continuation instructions distinguish appended content from a complete draft', () => {
    const input = { template: 'continue' as const, sourceTitle: '初稿', guidance: '写下一场', locale: 'zh-Hans' as const }
    expect(guidedStepInstruction({ ...input, continuation: 'addition' })).toContain('只输出新写的内容，不重复原文')
    expect(guidedStepInstruction({ ...input, continuation: 'complete' })).toContain('保留原文并衔接续写内容，输出完整稿')
    // Storage rules belong to the platform's own step constraint, never to the author's task text.
    expect(guidedStepInstruction({ ...input, continuation: 'complete' })).not.toContain('参考原文保持不变')
  })
  test('reference choices expose earlier stage results and intermediate texts but never later work', () => {
    const next = { ...stage, stage: 2 }
    const options = stepReferenceOptions([stage, next], next, { no: 2 })
    expect(options.map(item => item.source)).toEqual([
      { kind: 'stage_final', stage: 1 },
      { kind: 'step_final', stage: 1, step: 1, stepId: 'stable-0' },
      { kind: 'step_final', stage: 1, step: 2, stepId: 'stable-1' },
      { kind: 'step_final', stage: 2, step: 1, stepId: 'stable-0' },
    ])
  })
  test('a new first episode step participates in every batch', () => {
    const episode: PlaybookStage = { ...stage, episodic: { batchSize: 5, resumeStep: 1, continuity: 0 } }
    const added = insertAuthoredStep(episode, 0, { title: '分析', instruction: '分析', checkpoint: 'required', context: { includeInitialInput: true } })
    expect(added.episodic?.resumeStep).toBe(1)
    expect(added.steps[0]!.writes[0]!.scope).toBe('cursor_each')
  })
  test('does not insert after the final result or when the step limit is reached', () => {
    const input = { title: '新增', instruction: '', context: { includeInitialInput: true }, checkpoint: 'required' as const }
    expect(insertAuthoredStep(stage, stage.steps.length, input)).toBe(stage)
    const full = { ...stage, steps: Array.from({ length: 100 }, () => stage.steps[0]!) }
    expect(insertAuthoredStep(full, 1, input)).toBe(full)
  })
})

test('a guided stage is valid, independently owned, and born with a final deliverable', () => {
  const added = createStage([stage], 'zh-Hans', { title: ' 人物 ', output: ' 人物设定 ', instruction: ' 设计人物关系 ' })
  expect(PlaybookStageSchema.safeParse(added).success).toBe(true)
  expect(added.stage).toBe(2)
  expect(added.episodic).toBeUndefined()
  expect(added.steps).toHaveLength(1)
  expect(added.steps[0]!.checkpoint).toBe('required')
  expect(added.steps[0]!.writes[0]!.ownerStepId).toBe(added.steps[0]!.id)
  expect(added.deliverable[0]!.title).toBe('人物设定')
  expect(added.instruction).toBe('设计人物关系')
  expect(added.steps[0]!.context).toEqual({ includeInitialInput: true })
  expect(validateWorkflow([stage, added])).toEqual([])
  const second = createStage([stage, added], 'zh-Hans', { title: '世界观', output: '设定稿', instruction: '设定' })
  expect(second.deliverable[0]!.docType).not.toBe(added.deliverable[0]!.docType)
})

test('a template keeps its capabilities and gets its own result type when the template is used twice', () => {
  const template = normalizeScriptStage({ ...stage, stage: 9, title: '分集正文', preset: 'episode_script', episodic: { batchSize: 1, resumeStep: 1, continuity: 2 },
    deliverable: [{ docType: 'episode_screenplay', id: 'sec_body', title: '分集正文', placeholder: '' }] })
  const first = createStage([stage], 'zh-Hans', { title: '正文', output: '正文', instruction: '写', template })
  expect(first.preset).toBe('episode_script')
  expect(first.episodic).toEqual({ batchSize: 1, resumeStep: 1, continuity: 2 })
  expect(first.deliverable[0]!.docType).toBe('episode_screenplay')
  expect(first.steps.flatMap(item => item.writes).every(write => write.scope === 'cursor_each')).toBe(true)
  const again = createStage([stage, first], 'zh-Hans', { title: '番外', output: '番外正文', instruction: '写', template })
  expect(again.deliverable[0]!.docType).not.toBe('episode_screenplay')
  expect(validateWorkflow([stage, first, again])).toEqual([])
})

test('episode advance can be switched on and off without losing the steps', () => {
  const episodic = setEpisodic(stage, true)
  expect(episodic.episodic).toEqual({ batchSize: 1, resumeStep: 1, continuity: 0 })
  expect(episodic.steps.flatMap(item => item.writes).every(write => write.scope === 'cursor_each')).toBe(true)
  const whole = setEpisodic(episodic, false)
  expect(whole.episodic).toBeUndefined()
  expect(whole.steps.map(item => item.id)).toEqual(stage.steps.map(item => item.id))
  expect(whole.steps.flatMap(item => item.writes).every(write => write.scope === 'stage')).toBe(true)
})

describe('episode ranges on references', () => {
  const episodic = (number: number, title: string, docType: string, follows?: number): PlaybookStage => normalizeScriptStage({
    stage: number, title, locale: 'zh-Hans', source: 'override', instruction: '',
    deliverable: [{ docType, id: 'sec_body', title, placeholder: '' }],
    steps: [{ id: `step-${number}`, no: 1, title, modules: [], mayActivate: [], writes: [], checkpoint: 'required' as const }],
    episodic: { batchSize: 1, resumeStep: 1, continuity: 0, ...(follows ? { follows } : {}) },
  })
  const outline = episodic(3, '分集细纲', 'episode_beatsheet'), script = episodic(4, '分集正文', 'episode_screenplay', 3)
  const stages = [stage, outline, script]
  const m = bindMessages('zh-Hans')

  test('an episode stage is offered a later episode stage as a reverse reference; a whole-work stage is not', () => {
    const reverse = stepReferenceOptions(stages, outline, outline.steps[0]!, m).filter(option => option.source.stage === 4)
    expect(reverse.map(option => option.source)).toEqual([{ kind: 'stage_final', stage: 4, episodes: { before: 2, after: 0 } }])
    expect(stepReferenceOptions(stages, stage, stage.steps[0]!, m).some(option => option.source.stage === 4)).toBe(false)
  })

  test('direction and label follow the stage order', () => {
    expect(referenceEpisodeDirection(stages, script, { kind: 'stage_final', stage: 3 })).toBe('forward')
    expect(referenceEpisodeDirection(stages, outline, { kind: 'stage_final', stage: 4 })).toBe('reverse')
    expect(referenceEpisodeDirection(stages, script, { kind: 'stage_final', stage: 1 })).toBeUndefined()
    expect(episodeRangeLabel(m, undefined, 'forward')).toBe('本集')
    expect(episodeRangeLabel(m, { before: 0, after: 1 }, 'forward')).toBe('本集 + 后 1 集')
    expect(episodeRangeLabel(m, { before: 2, after: 3 }, 'reverse')).toBe('前 2 集')
    expect(episodeRangeLabel(m, 'all', 'reverse')).toBe('全部前集')
    expect(episodeRangeChoices('forward').findIndex(choice => sameEpisodeRange(choice, { before: 0, after: 0 }))).toBe(0)
  })
})
