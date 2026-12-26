import { describe, expect, it } from 'vitest'
import { authoredStep, moveStep, participation, presets } from '../src/client/authoring.ts'
import { newStage, newStep, withSteps } from '../src/client/methodDraft.ts'

describe('方法编排', () => {
  const stage = newStage()
  const manuscript = { stageId: stage.id, stepId: stage.steps[0]!.id, title: '初稿' }
  const plan = { language: 'zh-Hans', title: ' 定稿 ', guidance: ' 保留语气 ', complete: false, episodic: false } as const

  it.each(['rewrite', 'continueWriting'] as const)('%s 必须指定原稿，引用与指导同时保存', purpose => {
    expect(authoredStep({ ...plan, purpose })).toBeUndefined()
    const step = authoredStep({ ...plan, purpose, manuscript })
    expect(step?.context).toEqual([{ kind: 'source' }, { kind: 'step', stageId: manuscript.stageId, stepId: manuscript.stepId }])
    expect(step?.instruction).toContain('《初稿》')
    expect(step?.title).toBe('定稿')
  })

  it('区分两种续写输出，指导使用方法语言', () => {
    const request = { ...plan, manuscript, purpose: 'continueWriting' } as const
    expect(authoredStep(request)?.instruction).toContain('只输出新增')
    expect(authoredStep({ ...request, complete: true })?.instruction).toContain('原文加续写')
    expect(authoredStep({ ...request, language: 'en' })?.instruction).toContain('only the new text')
    expect(presets('en').world[0]).toBe('World building')
  })

  it('模块切换不重复，不改变其余模块的顺序', () => {
    const step = { ...newStep(), modules: ['a', 'b', 'c'], mayActivate: ['d'] }
    const selected = participation(step, 'b', 'mayActivate')
    expect(selected).toEqual({ modules: ['a', 'c'], mayActivate: ['d', 'b'] })
    expect(participation({ ...step, ...selected }, 'b', 'off').mayActivate).toEqual(['d'])
  })

  it('调序同步首个逐集步骤', () => {
    const steps = [newStep(), newStep()].map(step => ({ ...step, scope: 'episode' as const }))
    const next = moveStep(withSteps(stage, steps), 1, 0)
    expect(next.steps).toEqual([steps[1], steps[0]])
    expect(next.episodic?.resumeStep).toBe(steps[1]!.id)
  })
})
