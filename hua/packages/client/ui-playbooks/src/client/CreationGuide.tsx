/** 阶段与步骤共用的创建向导。在确认前不改动方法。 */
import { useCallback, useState } from 'react'
import { Modal } from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Field, Select } from '@hua/ui-kit/client'
import { References } from './StepMaterials.tsx'
import type { ContextRef, MethodDefinition, StageDefinition } from '@hua/playbooks/types'
import { authoredStep, presets, purposes, stageStarts, timeline, withManuscript, type Purpose } from './authoring.ts'
import { inputOptions, newStage, withSteps } from './methodDraft.ts'
import type { TranslateFn } from './locales.ts'
import styles from './playbooks.module.css'

interface Props {
  method: Pick<MethodDefinition, 'stages' | 'language'>
  stage?: StageDefinition | undefined
  material: (ref: ContextRef) => string | undefined
  t: TranslateFn
  onClose: () => void
  onAdd: (stage: StageDefinition) => void
}

/** @param props - 有目标阶段时追加步骤，否则先设置新阶段。 */
export function CreationGuide({ method, stage, material, t, onClose, onAdd }: Props) {
  const [selection, setSelection] = useState<readonly ContextRef[]>()
  const [configureStage, setConfigureStage] = useState(!stage)
  const [start, setStart] = useState<typeof stageStarts[number]>('customStage')
  const [stageTitle, setStageTitle] = useState('')
  const [goal, setGoal] = useState('')
  const [episodic, setEpisodic] = useState(!!stage?.episodic)
  const [purpose, setPurpose] = useState<Purpose>()
  const [drafts, setDrafts] = useState<Partial<Record<Purpose, readonly [string, string]>>>({})
  const [source, setSource] = useState('')
  const [complete, setComplete] = useState(false)
  const chooseOutput = useCallback((value: string) => { setComplete(value === 'complete') }, [])
  const { language, stages } = method
  const options = presets(language)
  const [title, guidance] = purpose ? drafts[purpose] ?? options[purpose] : ['', '']
  const choices = inputOptions(method, stage ? stages.indexOf(stage) : stages.length, stage?.steps.length ?? 0, episodic)
  const manuscripts = choices.filter(ref => ref.kind === 'step')
  const needsDraft = purpose === 'rewritePurpose' || purpose === 'continueWriting'
  const heading = t(configureStage ? 'chooseStage' : 'choosePurpose')
  const original = needsDraft ? manuscripts.find(item => item.stepId === source) : undefined
  const context = withManuscript(selection ?? timeline(stages, stage, choices), original)
  const ready = purpose && title.trim() && guidance.trim() && (!needsDraft || original)
  return <Modal open headless title={heading} className={styles.guide ?? ''} onClose={onClose}>
    <form className={styles.modalPanel} onSubmit={event => {
      event.preventDefault()
      if (configureStage) { setConfigureStage(false); return }
      if (!purpose || !ready) return
      const titleOfOriginal = stages.find(item => item.id === original?.stageId)?.steps.find(step => step.id === original?.stepId)?.title
      const manuscript = original && titleOfOriginal ? { ...original, title: titleOfOriginal } : undefined
      const step = authoredStep({ language, purpose, title, guidance, complete, episodic, manuscript, context })
      if (!step) return
      const target = stage ?? { ...newStage(), steps: [], title: stageTitle.trim(), instruction: goal.trim() }
      onAdd(withSteps(target, [...target.steps, step]))
    }}>
      <header className={styles.modalHeader}><h2 className={styles.modalTitle}>{heading}</h2></header>
      <fieldset className={styles.modalForm}>
        {configureStage ? <>
          <div className={styles.choices}>{stageStarts.map(key =>
            <button type="button" key={key} aria-pressed={start === key} onClick={() => {
              const [name, instruction] = options[key]
              if (stageTitle === options[start][0]) setStageTitle(name)
              if (goal === options[start][1]) setGoal(instruction)
              setStart(key)
            }}>{t(key)}</button>)}</div>
          <label>{t('stageTitle')}<input required maxLength={200} value={stageTitle} onChange={e => { setStageTitle(e.target.value) }} /></label>
          <label>{t('stageGoal')}<textarea rows={3} maxLength={100000} value={goal} onChange={e => { setGoal(e.target.value) }} /></label>
          <label className={styles.episodeToggle}><input type="checkbox" checked={episodic}
            onChange={e => { setEpisodic(e.target.checked); setSelection(undefined); setSource('') }} />{t('perEpisode')}</label>
        </> : <>
          <div className={styles.choices}>{purposes.map(key =>
            <button key={key} type="button" aria-pressed={key === purpose} onClick={() => { setPurpose(key) }}>{t(key)}</button>)}</div>
          {purpose && <>
            {needsDraft && <Field label={t('originalDraft')}>
              <Select value={source} onChange={setSource} disabled={!manuscripts.length}
                placeholder={t(manuscripts.length ? 'chooseManuscript' : 'noManuscript')}
                options={manuscripts.map(item => ({ value: item.stepId, label: material(item) ?? t('brokenRef') }))} />
            </Field>}
            {purpose === 'continueWriting' && <Field label={t('continuationMode')}>
              <Select value={complete ? 'complete' : 'addition'} onChange={chooseOutput}
                options={[{ value: 'addition', label: t('additionOnly') }, { value: 'complete', label: t('withOriginal') }]} />
            </Field>}
            <References {...{ choices, context, material, stages, stage, t }} requiredId={original?.stepId} onChange={setSelection} />
            <label>{t('stepTitle')}<input required maxLength={200} value={title}
              onChange={e => { setDrafts({ ...drafts, [purpose]: [e.target.value, guidance] }) }} /></label>
            <label>{t('instruction')}<textarea rows={4} required value={guidance}
              onChange={e => { setDrafts({ ...drafts, [purpose]: [title, e.target.value] }) }} /></label>
          </>}
        </>}
      </fieldset>
      <footer className={styles.modalFooter}>
        {!stage && !configureStage && <button type="button" className={styles.secondaryButton}
          onClick={() => { setConfigureStage(true) }}>{t('backToStage')}</button>}
        <button type="button" className={styles.secondaryButton} onClick={onClose}>{t('cancel')}</button>
        <button type="submit" disabled={configureStage ? !stageTitle.trim() : !ready} className={styles.primaryButton}>
          {t(configureStage ? 'firstStep' : stage ? 'addStep' : 'addStage')}
        </button>
      </footer>
    </form>
  </Modal>
}
