/** Draft editor for immutable method snapshots. */
import { type ReactNode, useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { DocumentScope } from '@hua/documents/types'
import { BUILTIN_METHOD_ID, type ContextRef, type MethodDefinition, type MethodSnapshot, type StageDefinition, type StepDefinition } from '@hua/playbooks/types'
import { mapPlaybookErrorKey } from './domain.ts'
import type { TranslateFn } from './locales.ts'
import { copyStage, inputKey, inputOptions, newStage, newStep, withSteps } from './methodDraft.ts'
import { playbooksKeys, type PlaybooksActions } from './queries.ts'
import styles from './playbooks.module.css'

function initialDraft(snapshot?: MethodSnapshot): MethodDefinition {
  if (snapshot) {
    const { id: _id, updatedAt: _updatedAt, scope: _scope, stageCount: _count, ...definition } = snapshot
    return definition
  }
  const stage = newStage()
  const [step] = stage.steps
  if (!step) throw new Error('HUA_PLY_INVALID_METHOD')
  return { name: '', language: 'zh-Hans', formatVersion: 1, stages: [stage], delivery: { stageId: stage.id, stepId: step.id } }
}

function move<T>(items: readonly T[], from: number, to: number) {
  const result = [...items]
  result.splice(to, 0, ...result.splice(from, 1))
  return result
}

interface Props {
  refreshError: ReactNode
  snapshot?: MethodSnapshot | undefined
  actions: PlaybooksActions
  scope: DocumentScope
  t: TranslateFn
  onClose: () => void
  onPublished: (snapshot: MethodSnapshot) => void
}

/**
 * @param props - Scoped publisher and optional template.
 * @returns A modal that submits only complete drafts with available inputs.
 */
export function MethodEditor({ refreshError, snapshot, actions, scope, t, onClose, onPublished }: Props) {
  const [initial] = useState(() => initialDraft(snapshot))
  const [draft, setDraft] = useState(initial)
  const [checked, setChecked] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const dragging = useRef<number | null>(null)
  const suspendedInputs = useRef(new Map<StepDefinition['id'], number[]>())
  const client = useQueryClient()
  const publish = useMutation({
    mutationFn: () => actions.publishMethod(scope, snapshot?.id === BUILTIN_METHOD_ID ? { ...draft, purpose: 'activate' } : draft),
    onSuccess: async result => {
      client.setQueryData(playbooksKeys.method(result.id), result)
      await client.invalidateQueries({ queryKey: playbooksKeys.methods(scope) })
      onPublished(result)
    },
  })
  useEffect(() => {
    const node = dialog.current
    node?.showModal()
    return () => node?.close()
  }, [])

  function cancel() {
    if (!publish.isPending && (draft === initial || window.confirm(t('discardDraft')))) onClose()
  }

  const { stages, delivery } = draft
  const setStages = (next: readonly StageDefinition[]) => { setDraft({ ...draft, stages: next }) }
  const positions = stages.flatMap((stage, i) => stage.steps.map((step, j) => ({
    stageId: stage.id, stepId: step.id, label: `${i + 1}.${j + 1} · ${stage.title} / ${step.title}`,
  })))
  const labels = new Map(positions.map(pos => [pos.stepId, pos.label]))
  const target = positions.find(p => p.stageId === delivery.stageId && p.stepId === delivery.stepId)

  function material(ref: ContextRef) {
    switch (ref.kind) {
      case 'source': return t('sourceText')
      case 'step': return labels.get(ref.stepId)
      case 'continuity': {
        const stage = stages.find(item => item.id === ref.stageId)
        const label = `${t('priorEpisodes')} (${ref.count})`
        return stage ? `${stage.title} · ${label}` : label
      }
      case 'follows_delivery':
        if (ref.after) return `${t('sameEpisode')} · ${t('followingEpisodes')} (${ref.after})`
        return t('sameEpisode')
    }
  }

  function controls(index: number, length: number, reorder: (to: number) => void, remove: () => void, stage = false) {
    return <>
      <button type="button" disabled={index === 0} onClick={() => { reorder(index - 1) }}>{t('moveUp')}</button>
      <button type="button" disabled={index === length - 1} onClick={() => { reorder(index + 1) }}>{t('moveDown')}</button>
      <button type="button" onClick={remove}>{t(stage ? 'removeStage' : 'removeStep')}</button>
    </>
  }

  function renderStage(stage: StageDefinition, i: number) {
    const { steps, episodic } = stage
    const update = (value: StageDefinition) => { setStages(stages.with(i, value)) }
    const setSteps = (next: readonly StepDefinition[]) => { update(withSteps(stage, next)) }
    const prior = stages.slice(0, i).filter(item => item.episodic)
    const broken = episodic?.follows !== undefined && !prior.some(item => item.id === episodic.follows)

    function updateContinuity(continuity: number) {
      if (!episodic) return
      const next = steps.map(step => {
        const context: ContextRef[] = []
        const removed: number[] = []
        for (const [index, ref] of step.context.entries()) {
          if (ref.kind !== 'continuity' || (ref.stageId !== undefined && ref.stageId !== stage.id)) {
            context.push(ref)
          } else if (ref.stageId === stage.id && continuity === 0) {
            removed.push(index)
          } else {
            context.push({ ...ref, count: continuity })
          }
        }
        if (removed.length) suspendedInputs.current.set(step.id, removed)
        if (continuity > 0 && step.scope === 'episode') {
          for (const index of suspendedInputs.current.get(step.id) ?? []) {
            context.splice(index, 0, { kind: 'continuity', stageId: stage.id, count: continuity })
          }
          suspendedInputs.current.delete(step.id)
        }
        return { ...step, context }
      })
      update({ ...stage, episodic: { ...episodic, continuity }, steps: next })
    }

    function renderStep(step: StepDefinition, j: number) {
      const change = (fields: Partial<StepDefinition>) => { setSteps(steps.with(j, { ...step, ...fields })) }
      const choices = inputOptions(draft, i, j)
      const wrongOrder = step.scope === 'series' && steps.slice(0, j).some(s => s.scope === 'episode')
      return <fieldset key={step.id}>
        <legend>{i + 1}.{j + 1} · {step.title || t('stepTitle')}</legend>
        <div className={styles.editRow}>
          <label>{t('stepTitle')}<input required pattern=".*\S.*" value={step.title} onChange={e => { change({ title: e.target.value }) }} /></label>
          {controls(j, steps.length, to => { setSteps(move(steps, j, to)) }, () => { setSteps(steps.toSpliced(j, 1)) })}
        </div>
        <label>{t('instruction')}<textarea required aria-invalid={!step.instruction.trim()} value={step.instruction}
          onChange={e => { change({ instruction: e.target.value }) }} /></label>
        <label>{t('stepScope')}
          <select aria-invalid={wrongOrder} value={step.scope} onChange={e => { change({ scope: e.target.value === 'series' ? 'series' : 'episode' }) }}>
            <option value="series">{t('series')}</option><option value="episode">{t('episode')}</option>
          </select>
        </label>
        {wrongOrder && <span className={styles.errorAlert}>{t('scopeOrder')}</span>}
        {step.context.map((ref, k) => {
          const key = inputKey(ref)
          const invalid = !choices.some(option => inputKey(option) === key)
          return <div key={k} className={styles.editRow}>
            <label>{t('inputMaterial')}
              <select value={key} aria-invalid={invalid} onChange={e => {
                const value = choices.find(option => inputKey(option) === e.target.value)
                if (value) change({ context: step.context.with(k, value) })
              }}>
                {invalid && <option value={key} disabled>{t('brokenRef')}</option>}
                {choices.map(option => <option key={inputKey(option)} value={inputKey(option)}>{material(option)}</option>)}
              </select>
            </label>
            <button type="button" onClick={() => { change({ context: step.context.toSpliced(k, 1) }) }}>{t('removeMaterial')}</button>
          </div>
        })}
        <button type="button" onClick={() => { change({ context: [...step.context, { kind: 'source' }] }) }}>{t('addMaterial')}</button>
      </fieldset>
    }

    return <fieldset key={stage.id} onDragOver={e => { e.preventDefault() }} onDrop={e => {
      e.preventDefault()
      if (dragging.current !== null) setStages(move(stages, dragging.current, i))
      dragging.current = null
    }}>
      <legend draggable title={t('dragStage')} onDragStart={e => {
        dragging.current = i
        e.dataTransfer.setData('text/plain', stage.id)
      }} onDragEnd={() => { dragging.current = null }}>{i + 1} · {stage.title || t('stageTitle')}</legend>
      <div className={styles.editRow}>
        <label>{t('stageTitle')}<input required pattern=".*\S.*" value={stage.title} onChange={e => { update({ ...stage, title: e.target.value }) }} /></label>
        {controls(i, stages.length, to => { setStages(move(stages, i, to)) }, () => { setStages(stages.toSpliced(i, 1)) }, true)}
        <button type="button" onClick={() => { setStages(stages.toSpliced(i + 1, 0, copyStage(stage))) }}>{t('copyStage')}</button>
      </div>
      {episodic && <div className={styles.editRow}>
        <label>{t('batch')}<input type="number" required min={1} max={20} value={episodic.batchSize}
          onChange={e => { update({ ...stage, episodic: { ...episodic, batchSize: Number(e.target.value) } }) }} /></label>
        <label>{t('continuity')}<input type="number" required min={0} max={5} value={episodic.continuity}
          onChange={e => { updateContinuity(Number(e.target.value)) }} /></label>
        <label>{t('follow')}<select value={episodic.follows ?? ''} aria-invalid={broken} onChange={e => {
          const follows = prior.find(item => item.id === e.target.value)?.id
          const { batchSize, resumeStep, continuity } = episodic
          update({ ...stage, episodic: { batchSize, resumeStep, continuity, ...(follows ? { follows } : {}) } })
        }}>
          <option value="">{t('sequential')}</option>
          {broken && <option disabled value={episodic.follows}>{t('brokenRef')}</option>}
          {prior.map(item => <option key={item.id} value={item.id}>{stages.indexOf(item) + 1} · {item.title}</option>)}
        </select></label>
      </div>}
      {steps.map(renderStep)}
      <button type="button" aria-invalid={!steps.length} onClick={() => { setSteps([...steps, newStep()]) }}>{t('addStep')}</button>
    </fieldset>
  }

  return <dialog ref={dialog} className={styles.editor} aria-label={t('editorTitle')} onCancel={e => { e.preventDefault(); cancel() }}>
    <form onChange={() => { setChecked(false) }} noValidate className={styles.modalPanel} onSubmit={e => {
      e.preventDefault()
      if (publish.isPending) return
      const invalid = e.currentTarget.querySelector<HTMLElement>('input:invalid, textarea:invalid, [aria-invalid="true"]')
      setChecked(!!invalid)
      if (invalid) {
        invalid.focus()
        invalid.scrollIntoView({ block: 'center' })
      } else publish.mutate()
    }}>
      <header className={styles.modalHeader}>
        <h2 className={styles.modalTitle}>{t('editorTitle')}</h2>
        <p className={styles.modalSubtitle}>{t('snapshotHint')}</p>
        {refreshError}
      </header>
      <fieldset disabled={publish.isPending} className={styles.modalForm} data-checked={checked}>
        <div className={styles.editRow}>
          <label>{t('methodName')}<input required pattern=".*\S.*" value={draft.name} onChange={e => { setDraft({ ...draft, name: e.target.value }) }} /></label>
          <label>{t('methodLanguage')}<select value={draft.language} onChange={e => { setDraft({ ...draft, language: e.target.value === 'en' ? 'en' : 'zh-Hans' }) }}>
            <option value="zh-Hans" lang="zh">中文</option><option value="en" lang="en">English</option>
          </select></label>
        </div>
        {stages.map(renderStage)}
        <button type="button" aria-invalid={!stages.length} onClick={() => { setStages([...stages, newStage()]) }}>{t('addStage')}</button>
        <label>{t('methodDescription')}<input maxLength={2000} value={draft.description ?? ''}
          onChange={e => { setDraft({ ...draft, description: e.target.value }) }} /></label>
        <label>{t('methodDelivery')}<select value={target?.stepId ?? ''} aria-invalid={!target} onChange={e => {
          const pos = positions.find(item => item.stepId === e.target.value)
          if (pos) setDraft({ ...draft, delivery: { stageId: pos.stageId, stepId: pos.stepId } })
        }}>
          {!target && <option disabled value="">{t('brokenRef')}</option>}
          {positions.map(pos => <option key={pos.stepId} value={pos.stepId}>{pos.label}</option>)}
        </select></label>
      </fieldset>
      <footer className={styles.modalFooter}>
        {checked && <span role="alert" className={styles.errorAlert}>{t('fixFields')}</span>}
        {publish.isError && <span role="alert" className={styles.errorAlert}>{t(mapPlaybookErrorKey(publish.error))}</span>}
        <button className={styles.secondaryButton} disabled={publish.isPending} type="button" onClick={cancel}>{t('cancel')}</button>
        <button className={styles.primaryButton} disabled={publish.isPending} type="submit">{t(publish.isPending ? 'publishing' : 'publish')}</button>
      </footer>
    </form>
  </dialog>
}
