/** 详情和导入确认展示同一份方法内容。 */
import { useState } from 'react'
import { Field, Select } from '@hua/ui-kit/client'
import { StepPreview } from './StepPreview.tsx'
import type { MethodDefinition } from '@hua/playbooks/types'
import { formatMessage, type TranslateFn } from './locales.ts'
import { MethodModules } from './MethodModules.tsx'
import styles from './playbooks.module.css'

/** @param props - 已通过 Host 检查的方法，或随应用提供的内置方法。 */
export function MethodPreview({ method, t }: { method: MethodDefinition; t: TranslateFn }) {
  const stage = method.stages.find(item => item.id === method.delivery.stageId)
  const step = stage?.steps.find(item => item.id === method.delivery.stepId)
  const delivery = [...new Set([stage?.title, step?.title])].filter(Boolean).join(' / ')
  const [moduleKey, setModuleKey] = useState<string>()
  const [preview, setPreview] = useState(false)
  const [selected, setSelected] = useState<string>()
  const positions = method.stages.flatMap(stage => stage.steps.map(step => ({ stage, step })))
  const current = positions.find(item => item.step.id === selected) ?? positions[0]
  const modules = method.modules ?? []
  return <div className={styles.methodPreview}>
    <strong>{method.name}</strong>
    {method.description && <p>{method.description}</p>}
    <p>{formatMessage(t('methodStats'), {
      stages: method.stages.length, steps: method.stages.reduce((count, item) => count + item.steps.length, 0), modules: method.modules?.length ?? 0,
    })}</p>
    <p>{t(method.language === 'en' ? 'languageEn' : 'languageZh')} · {t('methodDelivery')}: {delivery}</p>
    <ol className={styles.stageOutlineList}>
      {method.stages.map(item => <li key={item.id} className={styles.stageOutlineItem}>
        <div className={styles.stageOutlineHead}>
          <strong>{item.title}</strong>
          <span className={styles.stageBadge}>{item.episodic
            ? formatMessage(t('methodEpisodic'), { batchSize: item.episodic.batchSize, continuity: item.episodic.continuity })
            : t('methodSeriesStage')}</span>
        </div>
        {item.instruction && <p>{item.instruction}</p>}
        {item.steps.map(entry => <details key={entry.id}>
          <summary>{entry.title}</summary>
          <p>{entry.instruction}</p>
        </details>)}
      </li>)}
    </ol>
    <div className={styles.modulePanel}>
      {current && <Field label={t('moduleStep')}>
        <Select value={current.step.id} onChange={setSelected}
          options={positions.map(({ step, stage }) => ({ value: step.id, label: `${stage.title} / ${step.title}` }))} />
      </Field>}
      <div className={styles.previewTabs}>
        <button type="button" aria-pressed={!preview} onClick={() => { setPreview(false) }}>{t('kitModules')} · {modules.length}</button>
        <button type="button" aria-pressed={preview} onClick={() => { setPreview(true) }}>{t('kitFullPreview')}</button>
      </div>
      {preview && current
        ? <StepPreview key={current.step.id} method={method} stage={current.stage} step={current.step} t={t} />
        : <MethodModules method={method} selected={moduleKey} onSelect={setModuleKey} t={t} />}
    </div>
  </div>
}
