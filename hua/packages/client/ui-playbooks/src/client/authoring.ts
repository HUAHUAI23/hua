/** 将创建向导的选择写成普通方法字段，供作品、助手和导出共用。 */
import type { MethodDefinition, StageDefinition, StepDefinition, StepRef } from '@hua/playbooks/types'
import { en, formatMessage, zh } from './locales.ts'
import { newStep, withSteps } from './methodDraft.ts'

export const stageStarts = ['customStage', 'characters', 'world', 'research'] as const
export const purposes = ['freeWriting', 'analyze', 'rewrite', 'continueWriting', 'combine'] as const
export type Purpose = typeof purposes[number]
type Language = MethodDefinition['language']

/** @param language - 方法的写作语言。 */
export function presets(language: Language) {
  const m = language === 'en' ? en : zh
  return {
    customStage: ['', ''],
    characters: [m.characters, m.charactersGuide],
    world: [m.world, m.worldGuide],
    research: [m.research, m.researchGuide],
    freeWriting: [m.freeWriting, m.freeWritingGuide],
    analyze: [m.analyze, m.analyzeGuide],
    rewrite: [m.rewrite, m.rewriteGuide],
    continueWriting: [m.continueWriting, m.continueGuide],
    combine: [m.combine, m.combineGuide],
  } as const
}

interface StepPlan {
  language: Language
  purpose: Purpose
  title: string
  guidance: string
  manuscript?: (StepRef & { title: string }) | undefined
  complete: boolean
  episodic: boolean
}

/**
 * @param plan - 用户选定的用途、指导和原稿。
 * @returns 缺少必填内容时不能创建。原稿用稳定引用读取，名称只写入指导。
 */
export function authoredStep({ language, purpose, title, guidance, manuscript, complete, episodic }: StepPlan): StepDefinition | undefined {
  if (!title.trim() || !guidance.trim()) return
  const m = language === 'en' ? en : zh
  const step = newStep()
  let task = ''
  let context = step.context
  if (purpose === 'rewrite' || purpose === 'continueWriting') {
    if (!manuscript) return
    const { stageId, stepId, title: name } = manuscript
    const prompt = purpose === 'rewrite' ? m.rewriteTask : complete ? m.completeTask : m.additionTask
    task = formatMessage(prompt, { name })
    context = [...context, { kind: 'step', stageId, stepId }]
  }
  return {
    ...step, title: title.trim(), scope: episodic ? 'episode' : 'series', context,
    instruction: [task, guidance.trim()].filter(Boolean).join('\n\n'),
  }
}

/**
 * @param step - 编辑中的步骤。
 * @param key - 当前模块。
 * @param mode - 固定使用、按需使用或移除。
 * @returns 保留其他模块顺序，同一模块只出现在一组中。
 */
export function participation(step: StepDefinition, key: string, mode: 'modules' | 'mayActivate' | 'off') {
  function selected(group: 'modules' | 'mayActivate') {
    const keys = step[group] ?? []
    if (mode !== group) return keys.filter(item => item !== key)
    return keys.includes(key) ? keys : [...keys, key]
  }
  return { modules: selected('modules'), mayActivate: selected('mayActivate') }
}

/**
 * @param stage - 目标阶段。
 * @param index - 要移动的步骤。
 * @param to - 在新序列中的位置。
 * @returns 保留步骤标识与引用，跟随新的首个逐集步骤。
 */
export function moveStep(stage: StageDefinition, index: number, to: number) {
  return withSteps(stage, move(stage.steps, index, to))
}

/**
 * @param items - 当前顺序。
 * @param from - 原位置。
 * @param to - 目标位置。
 */
export function move<T>(items: readonly T[], from: number, to: number) {
  const result = [...items]
  result.splice(to, 0, ...result.splice(from, 1))
  return result
}
