/** 编辑和查看方法时共用的步骤预览。 */
import { previewSections, type MethodDefinition, type PreviewSection, type StageDefinition, type StepDefinition } from '@hua/playbooks/types'
import { formatMessage, type TranslateFn } from './locales.ts'
import styles from './playbooks.module.css'

const titles = {
  system: 'systemRules', output: 'outputRules', language: 'languageRules', constraint: 'stepRules',
  stage: 'stageGuidance', step: 'stepGuidance', inputs: 'inputMaterial', module: 'fixedModule', optional: 'optionalModule',
} as const satisfies Record<PreviewSection['kind'], string>

/** @param props - 当前草稿或快照，按实际发送的内容分区展示。 */
export function StepPreview({ method, stage, step, t }: {
  method: Pick<MethodDefinition, 'language' | 'formatVersion' | 'stages' | 'modules'>
  stage: StageDefinition
  step: StepDefinition
  t: TranslateFn
}) {
  return <div className={styles.stepPreview}>
    {previewSections(method, stage, step).map(({ kind, module, body }, index) => {
      const text = kind === 'optional' ? [t('conditionalPreview'), body].join('\n') : body
      return <details key={module ? 'module-' + module.key : kind}>
        <summary><small>{index + 1}</small><span>{[t(titles[kind]), module?.name].filter(Boolean).join(' · ')}</span>
          <small>{formatMessage(t('previewChars'), { count: text.length })}</small>
        </summary>
        <pre>{text}</pre>
      </details>
    })}
  </div>
}
