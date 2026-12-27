/** 将创建向导的选择写成普通方法字段，供作品、助手和导出共用。 */
import type { ContextRef, MethodDefinition, StageDefinition, StepDefinition, StepRef } from '@hua/playbooks/types'
import { en, formatMessage, zh } from './locales.ts'
import { newStep, withSteps } from './methodDraft.ts'

export const stageStarts = ['customStage', 'characterStage', 'world', 'research'] as const
export const purposes = ['freeWriting', 'analyze', 'rewritePurpose', 'continueWriting', 'combine'] as const
export type Purpose = typeof purposes[number]
type Language = MethodDefinition['language']

/** @param language - 方法的写作语言。 */
export function presets(language: Language) {
  const m = language === 'en' ? en : zh
  return {
    customStage: ['', ''],
    characterStage: [m.characterStage, m.charactersGuide],
    world: [m.world, m.worldGuide],
    research: [m.research, m.researchGuide],
    freeWriting: [m.freeWriting, m.freeWritingGuide],
    analyze: [m.analyze, m.analyzeGuide],
    rewritePurpose: [m.rewritePurpose, m.rewriteGuide],
    continueWriting: [m.continueWriting, m.continueGuide],
    combine: [m.combine, m.combineGuide],
  } as const
}

/**
 * @param stages - 方法中已编排的阶段。
 * @param stage - 追加步骤的阶段，未指定时创建新阶段。
 * @param choices - 按执行顺序排列的可读材料。
 * @returns 原文、前面阶段的末稿和本阶段前面的步骤。
 */
export function timeline(stages: readonly StageDefinition[], stage: StageDefinition | undefined, choices: readonly ContextRef[]) {
  const finals = new Set(stages.map(item => item.steps.at(-1)?.id))
  return choices.filter(ref => ref.kind === 'source'
    || (ref.kind === 'step' && (ref.stageId === stage?.id || finals.has(ref.stepId))))
}

/**
 * @param context - 当前选中的材料。
 * @param manuscript - 改写或续写指定的原稿。
 * @returns 创建向导显示并最终保存的参考，指定原稿始终出现一次。
 */
export function withManuscript(context: readonly ContextRef[], manuscript?: StepRef): readonly ContextRef[] {
  if (!manuscript || context.some(ref => ref.kind === 'step' && ref.stepId === manuscript.stepId)) return context
  return [...context, { kind: 'step', stageId: manuscript.stageId, stepId: manuscript.stepId }]
}

interface StepPlan {
  context: readonly ContextRef[]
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
export function authoredStep({ context, language, purpose, title, guidance, manuscript, complete, episodic }: StepPlan): StepDefinition | undefined {
  if (!title.trim() || !guidance.trim()) return
  const m = language === 'en' ? en : zh
  const step = newStep()
  let task = ''
  if (purpose === 'rewritePurpose' || purpose === 'continueWriting') {
    if (!manuscript) return
    const { title: name } = manuscript
    const prompt = purpose === 'rewritePurpose' ? m.rewriteTask : complete ? m.completeTask : m.additionTask
    task = formatMessage(prompt, { name })
    context = withManuscript(context, manuscript)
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
