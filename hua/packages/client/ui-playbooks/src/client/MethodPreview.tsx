/** 详情和导入确认展示同一份方法内容。 */
import { useState } from 'react'
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button } from '@hua/ui-kit/client'
import type { MethodDefinition, StageDefinition, StepDefinition, StepRef } from '@hua/playbooks/types'
import { formatMessage, type TranslateFn } from './locales.ts'
import { useHandler } from './useHandler.ts'
import { MethodModules } from './MethodModules.tsx'
import { MethodOutline, outputName } from './MethodOutline.tsx'
import { StepModules } from './StepMaterials.tsx'
import { StepPreview } from './StepPreview.tsx'
import styles from './playbooks.module.css'

/** @param props - 已通过 Host 检查的方法，或随应用提供的内置方法。 */
export function MethodPreview({ method, t, onSelect }: {
  method: MethodDefinition
  t: TranslateFn
  onSelect?: (position: StepRef) => void
}) {
  const [moduleKey, setModuleKey] = useState<string>()
  const [modulesOpen, setModulesOpen] = useState(false)
  const [preview, setPreview] = useState(false)
  const [selected, setSelected] = useState<StepRef>()
  const stage = method.stages.find(item => item.id === selected?.stageId) ?? method.stages[0]
  const step = stage?.steps.find(item => item.id === selected?.stepId) ?? stage?.steps[0]
  const openModules = useHandler(() => { setModuleKey(undefined); setModulesOpen(true) })
  const togglePreview = useHandler(() => { setPreview(!preview) })
  const select = useHandler((item: StageDefinition, entry?: StepDefinition) => {
    if (!entry) return
    const position = { stageId: item.id, stepId: entry.id }
    setSelected(position)
    onSelect?.(position)
    setModulesOpen(false)
  })
  return <div className={styles.editor}>
    <div className={styles.editorBody}>
      <MethodOutline {...{ method, stage, step, t, modulesOpen }}
        onModules={openModules} onSelect={select} />
      <div className={styles.editorContent} key={modulesOpen ? 'modules' : step?.id}>
        {modulesOpen ? <MethodModules method={method} selected={moduleKey} onSelect={setModuleKey} t={t} />
        : stage && step && <>
          <div className={styles.stepHeading}>
            <h3>{step.title}</h3>
            <Button aria-pressed={preview} onClick={togglePreview}>{t('kitFullPreview')}</Button>
          </div>
          <p className={styles.stepScope}>{stage.title} · {stage.episodic
            ? formatMessage(t('methodEpisodic'), { batchSize: stage.episodic.batchSize, continuity: stage.episodic.continuity }) : t('methodSeriesStage')}</p>
          {preview ? <StepPreview method={method} stage={stage} step={step} t={t} /> : <>
            <p className={styles.stepIntro}>{step.instruction.trim().split(/\n|(?<=[。！？])|(?<=\.)\s/u, 1)[0]}</p>
            <p className={styles.stepOutput}>{formatMessage(t('stepOutput'), { result: outputName(stage, step) })}</p>
            <StepModules step={step} modules={method.modules ?? []} t={t} />
            <details className={styles.settings}>
              <summary><IconChevronDownOutlineRegular size={16} />{t('assistantNotes')}</summary>
              {stage.instruction && <><h3>{t('stageGoal')}</h3><p>{stage.instruction}</p></>}
              <h3>{t('instruction')}</h3><p>{step.instruction}</p>
            </details>
            <details className={styles.settings}>
              <summary><IconChevronDownOutlineRegular size={16} />{t('methodSettings')}</summary>
              <p>{t(method.language === 'en' ? 'languageEn' : 'languageZh')}</p>
              {method.description && <p>{method.description}</p>}
            </details>
          </>}
        </>}
      </div>
    </div>
  </div>
}
