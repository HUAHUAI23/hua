/** 阶段与步骤共用的创建向导。在确认前不改动方法。 */
import { useEffect, useRef, useState } from 'react'
import type { MethodDefinition, StageDefinition, StepDefinition } from '@hua/playbooks/types'
import { authoredStep, presets, purposes, stageStarts, type Purpose } from './authoring.ts'
import { newStage, withSteps } from './methodDraft.ts'
import type { TranslateFn } from './locales.ts'
import styles from './playbooks.module.css'

interface Props {
  method: Pick<MethodDefinition, 'stages' | 'language'>
  stage?: StageDefinition | undefined
  t: TranslateFn
  onClose: () => void
  onAdd: (stage: StageDefinition, step: StepDefinition) => void
}

/** @param props - 有目标阶段时追加步骤，否则先设置新阶段。 */
export function CreationGuide({ method, stage, t, onClose, onAdd }: Props) {
  const dialog = useRef<HTMLDialogElement>(null)
  const [configureStage, setConfigureStage] = useState(!stage)
  const [start, setStart] = useState<typeof stageStarts[number]>('customStage')
  const [stageTitle, setStageTitle] = useState('')
  const [goal, setGoal] = useState('')
  const [episodic, setEpisodic] = useState(!!stage?.episodic)
  const [purpose, setPurpose] = useState<Purpose>()
  const [drafts, setDrafts] = useState<Partial<Record<Purpose, readonly [string, string]>>>({})
  const [source, setSource] = useState('')
  const [complete, setComplete] = useState(false)
  const { language, stages } = method
  const options = presets(language)
  const [title, guidance] = purpose ? drafts[purpose] ?? options[purpose] : ['', '']
  const manuscripts = stages.slice(0, stage ? stages.indexOf(stage) + 1 : stages.length)
    .flatMap(item => item.steps.filter(step => episodic || step.scope === 'series').map(step => ({
      stageId: item.id, stepId: step.id, title: step.title, stageTitle: item.title,
    })))
  const needsDraft = purpose === 'rewrite' || purpose === 'continueWriting'
  const heading = t(configureStage ? 'chooseStage' : 'choosePurpose')
  const manuscript = manuscripts.find(item => item.stepId === source)
  const ready = purpose && title.trim() && guidance.trim() && (!needsDraft || manuscript)
  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])
  return <dialog ref={dialog} aria-label={heading} className={styles.guide} onCancel={event => { event.stopPropagation(); onClose() }}>
    <form className={styles.modalPanel} onSubmit={event => {
      event.preventDefault()
      if (configureStage) { setConfigureStage(false); return }
      if (!purpose) return
      const step = authoredStep({ language, purpose, title, guidance, complete, episodic, manuscript })
      if (!step) return
      const target = stage ?? { ...newStage(), steps: [], title: stageTitle.trim(), instruction: goal.trim() }
      onAdd(withSteps(target, [...target.steps, step]), step)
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
            onChange={e => { setEpisodic(e.target.checked) }} />{t('perEpisode')}</label>
        </> : <>
          <div className={styles.choices}>{purposes.map(key =>
            <button key={key} type="button" aria-pressed={key === purpose} onClick={() => { setPurpose(key) }}>{t(key)}</button>)}</div>
          {purpose && <>
            {needsDraft && <label>{t('manuscript')}<select required value={source} onChange={e => { setSource(e.target.value) }}>
              <option value="">{t(manuscripts.length ? 'chooseManuscript' : 'noManuscript')}</option>
              {manuscripts.map(item => <option key={item.stepId} value={item.stepId}>{item.stageTitle} / {item.title}</option>)}
            </select></label>}
            {purpose === 'continueWriting' && <label>{t('continuationMode')}
              <select value={complete ? 'complete' : 'addition'} onChange={e => { setComplete(e.target.value === 'complete') }}>
                <option value="addition">{t('additionOnly')}</option><option value="complete">{t('withOriginal')}</option>
              </select>
            </label>}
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
  </dialog>
}
