/** 展开步骤后编辑参考、成果与模块的使用方式。 */
import { useCallback } from 'react'
import type { WritingModel, ContextRef, MethodModule, StageDefinition, StepDefinition } from '@hua/playbooks/types'
import { IconChevronDownOutlineRegular } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Field, Select } from '@hua/ui-kit/client'
import type { TranslateFn } from './locales.ts'
import { References, StepModules } from './StepMaterials.tsx'
import styles from './playbooks.module.css'

interface Props {
  models: readonly WritingModel[] | undefined
  onModel: (model: StepDefinition['model']) => void
  stages: readonly StageDefinition[]
  stage: StageDefinition
  step: StepDefinition
  choices: readonly ContextRef[]
  material: (ref: ContextRef) => string | undefined
  modules: readonly MethodModule[]
  result?: { name: string; setName: (name: string) => void } | undefined
  wrongOrder: boolean
  change: (fields: Partial<StepDefinition>) => void
  t: TranslateFn
}

/** @param props - 本步可读的稿件及同一方法内的模块。 */
export function StepFields({ models, onModel, step, stages, stage, choices, material, modules, result, wrongOrder, change, t }: Props) {
  const changeContext = useCallback((context: readonly ContextRef[]) => { change({ context }) }, [change])
  const changeScope = useCallback((scope: StepDefinition['scope']) => { change({ scope }) }, [change])
  const selected = models?.findIndex(item => item.provider === step.model?.provider && item.model === step.model.model)
  const missing = step.model && selected === -1
  const changeModel = useCallback((value: string) => {
    const item = models?.[Number(value)]
    onModel(item && { provider: item.provider, model: item.model })
  }, [models, onModel])
  const checkpoint = step.checkpoint ?? 'required'
  return <div className={styles.stepFields}>
    <div className={styles.editRow}>
      <label>{t('stepTitle')}<input required pattern=".*\S.*" value={step.title} onChange={e => { change({ title: e.target.value }) }} /></label>
      {result && <label>{t('resultTitle')}<input value={result.name} maxLength={200} placeholder={step.title}
        onChange={e => { result.setName(e.target.value) }} /></label>}
    </div>
    <details className={styles.settings}>
      <summary><IconChevronDownOutlineRegular size={16} />{t('assistantNotes')}</summary>
      <textarea aria-label={t('instruction')} rows={5} required aria-invalid={!step.instruction.trim()} value={step.instruction}
        onChange={e => { change({ instruction: e.target.value }) }} />
    </details>
    <References {...{ choices, material, stages, stage, t }} context={step.context} onChange={changeContext} />
    <StepModules {...{ step, modules, change, t }} />
    <div className={styles.editRow}>
      <Field label={t('stepScope')} error={wrongOrder ? t('scopeOrder') : undefined}>
        <Select value={step.scope} onChange={changeScope}
          options={[{ value: 'series', label: t('series') }, { value: 'episode', label: t('episode') }]} />
      </Field>
      <Field label={t('confirmation')}>
        <div className={styles.segment} role="group" aria-label={t('confirmation')}>
          <button type="button" aria-pressed={checkpoint === 'required'} onClick={() => { change({ checkpoint: 'required' }) }}>{t('manualConfirm')}</button>
          <button type="button" aria-pressed={checkpoint === 'auto_if_ready'} onClick={() => { change({ checkpoint: 'auto_if_ready' }) }}>{t('autoConfirm')}</button>
        </div>
      </Field>
      <Field label={t('stepModel')} hint={missing ? t('missingModel') : undefined}>
        <Select value={step.model ? String(selected ?? -1) : 'follow'} onChange={changeModel} options={[
          { value: 'follow', label: t('followWork') },
          ...(step.model && (selected === -1 || selected === undefined)
            ? [{ value: '-1', label: step.model.model, disabled: true }] : []),
          ...models?.map((item, index) => ({ value: String(index), label: item.name + ' · ' + item.providerName })) ?? [],
        ]} />
      </Field>
    </div>
  </div>
}
