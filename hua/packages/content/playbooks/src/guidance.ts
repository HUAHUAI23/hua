/** 预览和运行按步骤引用顺序读取同一份指导。 */
import { PlaybookError } from './errors.ts'
import type { MethodDefinition, StageDefinition, StepDefinition } from './types.ts'

/** @param method - 当前方法。
 * @param stage - 所在阶段。
 * @param step - 待运行或预览的步骤。
 * @returns 不含停用模块的阶段与步骤指导。
 */
export function stepGuidance(method: Pick<MethodDefinition, 'modules'>, stage: StageDefinition, step: StepDefinition) {
  const library = new Map(method.modules?.map(module => [module.key, module]))
  const enabled = (keys: readonly string[] = []) => keys.flatMap(key => {
    const module = library.get(key)
    if (!module) throw new PlaybookError('HUA_PLY_INVALID_METHOD')
    return module.isEnabled ? [module] : []
  })
  return {
    title: step.title,
    result: stage.steps.at(-1)?.id === step.id ? stage.deliverable ?? step.title : step.title,
    ...(stage.instruction && { stageInstruction: stage.instruction }),
    modules: enabled(step.modules).map(({ key, name, body, version }) => ({ key, name, body, version })),
    mayActivate: enabled(step.mayActivate).map(({ key, name, body, version, activateWhen }) =>
      ({ key, name, body, version, activateWhen })),
  }
}

/** @param method - 方法库草稿或已发布方法。
 * @param stage - 所在阶段。
 * @param step - 选中的步骤。
 * @returns 按方法语言显示的发送内容。作品材料与按需模块的判断留到运行时。
 */
export function previewStep(method: Pick<MethodDefinition, 'language' | 'formatVersion' | 'stages' | 'modules'>, stage: StageDefinition, step: StepDefinition): string {
  const zh = method.language === 'zh-Hans'
  const guidance = stepGuidance(method, stage, step)
  const inputs = step.context.map(ref => {
    if (ref.kind === 'source') return zh ? '初始材料' : 'Source material'
    const from = method.stages.find(item => item.id === ref.stageId)
    switch (ref.kind) {
      case 'step': return [from?.title, from?.steps.find(item => item.id === ref.stepId)?.title].filter(Boolean).join(' / ')
      case 'continuity': return [from?.title ?? stage.title, zh ? `前 ${ref.count} 集` : `Previous ${ref.count} episodes`].join(' · ')
      case 'follows_delivery': return [from?.title, zh ? `本集及后续 ${ref.after ?? 0} 集` : `Current and next ${ref.after ?? 0} episodes`].join(' · ')
    }
  })
  if (step.scope === 'episode') inputs.push(zh ? '当前集数' : 'Episode number')
  inputs.push(zh ? '本轮要求（如有）' : 'Current request, if supplied')
  const fixed = guidance.modules.map(item => [item.name, item.body].join('\n'))
  const optional = guidance.mayActivate.map(item => [item.name, ...item.activateWhen, item.body].join('\n'))
  return [
    method.formatVersion === 1 ? (zh ? '写作规则跟随当前提示词包' : 'Writing rules follow the active prompt package') : zh
      ? '按阶段指导、本步目标、所附模块和本轮要求独立成稿。只使用提供的初始材料和所选参考，不推测未提供的前文。\n用简体中文只输出本步完整的 Markdown 成果，不附解释、外层代码围栏或 @ref 标记。'
      : 'Write an independent step result using the stage guidance, step goal, supplied modules and current request. Use only the supplied source and selected references.\nReturn only the complete Markdown result in English without commentary, enclosing code fences or @ref tokens.',
    guidance.stageInstruction, [step.title, step.instruction].join('\n'),
    (zh ? '交付成果 · ' : 'Result · ') + guidance.result,
    [zh ? '写作时填入' : 'Filled in at run time', ...inputs].join('\n'),
    ...fixed,
    ...(optional.length ? [zh ? '按需使用（仅在满足条件时发送）' : 'Sent only if conditions match', ...optional] : []),
  ].filter(Boolean).join('\n\n')
}
