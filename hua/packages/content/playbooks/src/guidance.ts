/** 预览和运行按步骤引用顺序读取同一份指导。 */
import { writingRules } from '@hua/chains/types'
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
    isLast: stage.steps.at(-1)?.id === step.id,
    result: stage.steps.at(-1)?.id === step.id ? stage.deliverable ?? step.title : step.title,
    ...(stage.instruction && { stageInstruction: stage.instruction }),
    modules: enabled(step.modules).map(({ key, name, body, version }) => ({ key, name, body, version })),
    mayActivate: enabled(step.mayActivate).map(({ key, name, body, version, activateWhen }) =>
      ({ key, name, body, version, activateWhen })),
  }
}

/** 预览的一个分区，body 为该区发送或填入的内容。 */
export interface PreviewSection {
  readonly kind: 'system' | 'output' | 'language' | 'constraint' | 'stage' | 'step' | 'inputs' | 'module' | 'optional'
  /** 模块标识与名称，仅模块分区提供。 */
  readonly module?: { readonly key: string; readonly name: string }
  readonly body: string
}

/** @param method - 方法库草稿或已发布方法。
 * @param stage - 所在阶段。
 * @param step - 选中的步骤。
 * @returns 按方法语言列出的规则、指导、运行时材料与模块。规则与实际发送的正文相同，格式版本 1 的规则由提示词包决定。
 */
export function previewSections(method: Pick<MethodDefinition, 'language' | 'formatVersion' | 'stages' | 'modules'>, stage: StageDefinition, step: StepDefinition): PreviewSection[] {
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
  if (method.formatVersion === 2) {
    inputs.unshift(zh ? '作品标题与总集数（分集方法）' : 'Work title, and episode count for episodic methods')
    inputs.push(zh ? '本步当前稿、作者改过的段落与以往要求（再次写作时）' : 'Current text, passages the author changed and earlier requests, when writing again')
  }
  inputs.push(zh ? '剧本创作备注（如有）' : 'Script creative notes, if supplied')
  inputs.push(zh ? '本轮要求（如有）' : 'Current request, if supplied')
  const { constraint, ...rules } = writingRules(method.language, guidance)
  return [
    ...(method.formatVersion === 2 ? [
      { kind: 'system', body: rules.system }, { kind: 'output', body: rules.output },
      { kind: 'language', body: rules.language }, { kind: 'constraint', body: constraint },
    ] as const : [
      { kind: 'system', body: zh ? '写作规则跟随当前提示词包' : 'Writing rules follow the active prompt package' },
    ] as const),
    ...(guidance.stageInstruction ? [{ kind: 'stage', body: guidance.stageInstruction }] as const : []),
    { kind: 'step', body: [step.title, step.instruction, '', (zh ? '交付成果 · ' : 'Result · ') + guidance.result].join('\n') },
    { kind: 'inputs', body: [zh ? '写作时填入' : 'Filled in at run time', ...inputs].join('\n') },
    ...guidance.modules.map(({ key, name, body }) => ({ kind: 'module', module: { key, name }, body }) as const),
    ...guidance.mayActivate.map(({ key, name, activateWhen, body }) =>
      ({ kind: 'optional', module: { key, name }, body: [...activateWhen, body].join('\n') }) as const),
  ]
}

/** @param method - 方法库草稿或已发布方法。
 * @param stage - 所在阶段。
 * @param step - 选中的步骤。
 * @returns 各分区按顺序拼接的文本。作品材料与按需模块的判断留到运行时。
 */
export function previewStep(method: Pick<MethodDefinition, 'language' | 'formatVersion' | 'stages' | 'modules'>, stage: StageDefinition, step: StepDefinition): string {
  const sections = previewSections(method, stage, step)
  const optional = sections.findIndex(item => item.kind === 'optional')
  const parts = sections.map(({ module, body }) => module ? [module.name, body].join('\n') : body)
  if (optional >= 0) {
    parts.splice(optional, 0, method.language === 'zh-Hans' ? '按需使用（仅在满足条件时发送）' : 'Sent only if conditions match')
  }
  return parts.join('\n\n')
}
