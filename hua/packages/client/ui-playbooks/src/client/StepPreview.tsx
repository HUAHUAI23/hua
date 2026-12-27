/** 编辑和查看方法时共用的步骤预览。 */
import { previewStep, type MethodDefinition, type StageDefinition, type StepDefinition } from '@hua/playbooks/types'
import { formatMessage, type TranslateFn } from './locales.ts'
import styles from './playbooks.module.css'

/** @param props - 当前草稿或快照，按步骤引用顺序展示启用的模块。 */
export function StepPreview({ method, stage, step, t }: {
  method: Pick<MethodDefinition, 'language' | 'formatVersion' | 'stages' | 'modules'>
  stage: StageDefinition
  step: StepDefinition
  t: TranslateFn
}) {
  // 预览文本以空行分区。跳过作者填写的多段指导，再定位交付成果与运行时材料之间的空行。
  const text = previewStep(method, stage, { ...step, modules: [], mayActivate: [] })
  const separator = '\n\n'
  const rulesEnd = text.indexOf(separator)
  const stepStart = rulesEnd + separator.length + (stage.instruction ? stage.instruction.length + separator.length : 0)
  const resultStart = stepStart + step.title.length + 1 + step.instruction.length + separator.length
  const result = stage.steps.at(-1)?.id === step.id ? stage.deliverable ?? step.title : step.title
  const inputsStart = text.indexOf(separator, resultStart + result.length)
  const library = new Map(method.modules?.map(item => [item.key, item]))
  function modules(keys: readonly string[] = [], optional = false) {
    return keys.flatMap(key => {
      const item = library.get(key)
      if (!item?.isEnabled) return []
      const title = t(optional ? 'optionalModule' : 'fixedModule') + ' · ' + item.name
      const body = optional ? [t('conditionalPreview'), ...item.activateWhen, item.body].join('\n') : item.body
      return [{ key: 'module-' + key, title, body }]
    })
  }
  const sections = [
    { key: 'rules', title: t('systemRules'), body: text.slice(0, rulesEnd) },
    ...(stage.instruction ? [{ key: 'stage', title: t('stageGuidance'), body: stage.instruction }] : []),
    { key: 'step', title: t('stepGuidance'), body: text.slice(stepStart, inputsStart) },
    { key: 'inputs', title: t('inputMaterial'), body: text.slice(inputsStart + separator.length) },
    ...modules(step.modules),
    ...modules(step.mayActivate, true),
  ]
  return <div className={styles.stepPreview}>
    {sections.map(({ key, title, body }, index) => <details key={key}>
      <summary><small>{index + 1}</small><span>{title}</span>
        <small>{formatMessage(t('previewChars'), { count: body.length })}</small>
      </summary>
      <pre>{body}</pre>
    </details>)}
  </div>
}
