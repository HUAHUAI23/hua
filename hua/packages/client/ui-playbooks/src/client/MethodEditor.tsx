/** Draft editor for immutable method snapshots. */
import { type ReactNode, useCallback, useEffect, useRef, useState } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { DocumentScope } from '@hua/documents/types'
import { BUILTIN_METHOD_ID, type ContextRef, type MethodDefinition, type MethodSnapshot, type StageDefinition, type StepDefinition, type StepRef } from '@hua/playbooks/types'
import { mapPlaybookErrorKey } from './domain.ts'
import { formatMessage, type TranslateFn } from './locales.ts'
import { copyStage, inputKey, inputOptions, withSteps } from './methodDraft.ts'
import { playbooksKeys, type PlaybooksActions } from './queries.ts'
import { move, moveStep } from './authoring.ts'
import { CreationGuide } from './CreationGuide.tsx'
import { StepFields } from './StepFields.tsx'
import styles from './playbooks.module.css'

type Draft = Omit<MethodDefinition, 'delivery'> & { delivery?: StepRef | undefined }

function initialDraft(language: MethodDefinition['language'], snapshot?: MethodSnapshot): Draft {
  if (!snapshot) return { name: '', language, formatVersion: 2, stages: [] }
  const { id: _id, updatedAt: _updatedAt, scope: _scope, stageCount: _count, ...definition } = snapshot
  return definition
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
  const [initial] = useState(() => initialDraft(t('localeTag') === 'en' ? 'en' : 'zh-Hans', snapshot))
  const [draft, setDraft] = useState(initial)
  const [checked, setChecked] = useState(false)
  const dialog = useRef<HTMLDialogElement>(null)
  const suspendedInputs = useRef(new Map<StepDefinition['id'], number[]>())
  const dragging = useRef<{ stage: number; step?: number } | null>(null)
  const [creating, setCreating] = useState<StageDefinition | 'new'>()
  const client = useQueryClient()
  const publish = useMutation({
    mutationFn: (method: MethodDefinition) => actions.publishMethod(scope, snapshot?.id === BUILTIN_METHOD_ID ? { ...method, purpose: 'activate' } : method),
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
  function setStages(next: readonly StageDefinition[]) {
    const selected = next.find(item => item.id === delivery?.stageId)
    const last = selected?.steps.at(-1)
    const upgrade = next.some(stage => stage.instruction !== undefined || stage.deliverable !== undefined
      || stage.steps.some(step => step.checkpoint !== undefined))
    const formatVersion = upgrade ? 2 : draft.formatVersion
    setDraft({ ...draft, formatVersion, stages: next,
      delivery: formatVersion === 2 && selected && last ? { stageId: selected.id, stepId: last.id } : delivery,
    })
  }
  const closeGuide = useCallback(() => { setCreating(undefined) }, [])
  const addStep = useCallback((stage: StageDefinition, step: StepDefinition) => {
    if (!creating) return
    const next = creating === 'new' ? [...stages, stage] : stages.with(stages.indexOf(creating), stage)
    const wasLast = !delivery || !stages.some(item => item.id === delivery.stageId) || stages.at(-1)?.id === delivery.stageId
    setDraft({ ...draft, formatVersion: 2, stages: next,
      delivery: (creating === 'new' ? wasLast : delivery?.stageId === stage.id)
        ? { stageId: stage.id, stepId: step.id } : delivery,
    })
    setCreating(undefined)
    requestAnimationFrame(() => {
      const row = Array.from(dialog.current?.querySelectorAll('details') ?? []).find(item => item.dataset.step === step.id)
      if (row) { row.open = true; row.scrollIntoView({ block: 'nearest' }) }
    })
  }, [creating, draft, stages, delivery])

  const positions = stages.flatMap((stage, i) => stage.steps.map((step, j) => ({
    final: j === stage.steps.length - 1,
    stageId: stage.id, stepId: step.id, label: `${i + 1}.${j + 1} · ${stage.title} / ${step.title}`,
  })))
  const labels = new Map(positions.map(pos => [pos.stepId, pos.label]))
  const targets = positions.filter(p => draft.formatVersion === 1 || p.final)
  const target = targets.find(p => p.stageId === delivery?.stageId && p.stepId === delivery.stepId)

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
      const summary = step.context.map(ref => choices.some(option => inputKey(option) === inputKey(ref))
        ? material(ref) : t('brokenRef')).join(' · ') || t('noReferences')
      const count = (step.modules?.length ?? 0) + (step.mayActivate?.length ?? 0)
      const final = j === steps.length - 1
      const reorder = (from: number, to: number) => { update(moveStep(stage, from, to)) }
      const result = final ? {
        name: stage.deliverable ?? '',
        setName(name: string) {
          const { deliverable: _old, ...base } = stage
          update(name.trim() ? { ...base, deliverable: name } : base)
        },
      } : undefined
      return <fieldset key={step.id} className={styles.stepRow}
        aria-label={`${i + 1}.${j + 1} · ${step.title}`}
        onDragOver={event => {
          if (dragging.current?.stage === i && dragging.current.step !== undefined) event.preventDefault()
        }}
        onDrop={event => {
          const from = dragging.current
          if (from?.stage !== i || from.step === undefined) return
          event.preventDefault()
          event.stopPropagation()
          reorder(from.step, j)
          dragging.current = null
        }}>
        <details data-step={step.id}>
          <summary draggable title={t('dragStage')} onDragStart={event => {
            dragging.current = { stage: i, step: j }
            event.dataTransfer.setData('text/plain', step.title)
          }} onDragEnd={() => { dragging.current = null }}>
            <span>{j + 1} · {step.title || t('missingTitle')}{final && <small>{t('stageResult')}</small>}</span>
            <small>{summary} · {formatMessage(t('moduleCount'), { count })}</small>
          </summary>
          <StepFields {...{ t, step, change, material, choices, result, wrongOrder }} modules={draft.modules ?? []} />
        </details>
        <div className={styles.stepActions}>
          {controls(j, steps.length, to => { reorder(j, to) }, () => { setSteps(steps.toSpliced(j, 1)) })}
        </div>
      </fieldset>
    }

    return <fieldset key={stage.id} data-stage={stage.id} className={styles.stagePanel}>
      <div className={styles.editRow}>
        <label>{t('stageTitle')}<input required pattern=".*\S.*" value={stage.title} onChange={e => { update({ ...stage, title: e.target.value }) }} /></label>
        {controls(i, stages.length, to => { setStages(move(stages, i, to)) }, () => { setStages(stages.toSpliced(i, 1)) }, true)}
        <button type="button" onClick={() => { setStages(stages.toSpliced(i + 1, 0, copyStage(stage))) }}>{t('copyStage')}</button>
      </div>
      <label>{t('stageGoal')}<textarea rows={2} maxLength={100000} value={stage.instruction ?? ''}
        onChange={e => { update({ ...stage, instruction: e.target.value }) }} /></label>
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
      <div className={styles.stepHeading}>
        <h3>{t('stepList')}</h3>
        <button type="button" aria-invalid={!steps.length} onClick={() => { setCreating(stage) }}>{t('addStep')}</button>
      </div>
      {steps.map(renderStep)}
    </fieldset>
  }

  return <dialog ref={dialog} className={styles.editor} aria-label={t('editorTitle')} onCancel={e => { e.preventDefault(); cancel() }}>
    <form onChange={() => { setChecked(false) }} noValidate className={styles.modalPanel} onSubmit={e => {
      e.preventDefault()
      if (publish.isPending) return
      const invalid = e.currentTarget.querySelector<HTMLElement>('input:invalid, textarea:invalid, [aria-invalid="true"]')
      setChecked(!!invalid)
      if (invalid) {
        const details = invalid.closest('details')
        if (details) details.open = true
        invalid.focus()
        invalid.scrollIntoView({ block: 'center' })
      } else if (target) publish.mutate({ ...draft, delivery: { stageId: target.stageId, stepId: target.stepId } })
    }}>
      <header className={styles.modalHeader}>
        <h2 className={styles.modalTitle}>{t('editorTitle')}</h2>
        <p className={styles.modalSubtitle}>{t(snapshot?.id === BUILTIN_METHOD_ID ? 'builtinHint' : 'snapshotHint')}</p>
        {refreshError}
      </header>
      <fieldset disabled={publish.isPending} className={styles.editorBody} data-checked={checked}>
        <nav className={styles.stageNav} aria-label={t('stageList')}>
          <h3>{t('stageList')}</h3>
          {stages.map((stage, i) => <button type="button" draggable key={stage.id} title={t('dragStage')}
            onDragStart={e => {
              dragging.current = { stage: i }
              e.dataTransfer.setData('text/plain', stage.title)
            }}
            onDragEnd={() => { dragging.current = null }}
            onDragOver={e => { if (dragging.current?.step === undefined) e.preventDefault() }}
            onDrop={e => {
              e.preventDefault()
              const from = dragging.current
              if (from && from.step === undefined) setStages(move(stages, from.stage, i))
              dragging.current = null
            }}
            onClick={() => { dialog.current?.querySelectorAll<HTMLElement>('[data-stage]')[i]?.scrollIntoView() }}>
            {i + 1} · {stage.title || t('missingTitle')}
            <small>{formatMessage(t('methodStepsCount'), { count: stage.steps.length })}</small>
          </button>)}
          <button type="button" aria-invalid={!stages.length} onClick={() => { setCreating('new') }}>{t('addStage')}</button>
        </nav>
        <div className={styles.editorContent}>
        <div className={styles.editRow}>
          <label>{t('methodName')}<input required pattern=".*\S.*" value={draft.name} onChange={e => { setDraft({ ...draft, name: e.target.value }) }} /></label>
          <label>{t('methodLanguage')}<select value={draft.language} onChange={e => { setDraft({ ...draft, language: e.target.value === 'en' ? 'en' : 'zh-Hans' }) }}>
            <option value="zh-Hans" lang="zh">中文</option><option value="en" lang="en">English</option>
          </select></label>
        </div>
        <label>{t('methodDescription')}<input maxLength={2000} value={draft.description ?? ''}
          onChange={e => { setDraft({ ...draft, description: e.target.value }) }} /></label>
        {stages.map(renderStage)}
        {!!stages.length && <label>{t('methodDelivery')}<select value={target?.stepId ?? ''} aria-invalid={!target} onChange={e => {
          const pos = positions.find(item => item.stepId === e.target.value)
          if (pos) setDraft({ ...draft, delivery: { stageId: pos.stageId, stepId: pos.stepId } })
        }}>
          {!target && <option disabled value="">{t('brokenRef')}</option>}
          {targets.map(pos => <option key={pos.stepId} value={pos.stepId}>{pos.label}</option>)}
        </select></label>}
        </div>
      </fieldset>
      <footer className={styles.modalFooter}>
        {checked && <span role="alert" className={styles.errorAlert}>{t('fixFields')}</span>}
        {publish.isError && <span role="alert" className={styles.errorAlert}>{t(mapPlaybookErrorKey(publish.error))}</span>}
        <button className={styles.secondaryButton} disabled={publish.isPending} type="button" onClick={cancel}>{t('cancel')}</button>
        <button className={styles.primaryButton} disabled={publish.isPending} type="submit">{t(publish.isPending ? 'publishing' : 'publish')}</button>
      </footer>
    </form>
    {creating && <CreationGuide method={draft} stage={creating === 'new' ? undefined : creating}
      t={t} onClose={closeGuide} onAdd={addStep} />}
  </dialog>
}
