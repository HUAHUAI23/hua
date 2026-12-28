/** Draft editor for immutable method snapshots. */
import { type ReactNode, useCallback, useMemo, useRef, useState } from 'react'
import {
  IconChevronDownOutlineRegular, IconChevronLeftOutlineRegular, IconChevronUpOutlineRegular, IconCopyOutlineRegular,
  IconPlusOutlineRegular, IconTrashOutlineRegular,
} from '@deepseek-ai/dsh-client-ui-primitives/client'
import { Button, Dialog, Field, Select } from '@hua/ui-kit/client'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import type { DocumentScope } from '@hua/documents/types'
import { BUILTIN_METHOD_ID, type ContextRef, type MethodDefinition, type MethodModule, type MethodSnapshot, type StageDefinition, type StepDefinition, type StepRef } from '@hua/playbooks/types'
import { MethodOutline, methodSummary } from './MethodOutline.tsx'
import { useHandler } from './useHandler.ts'
import { StepPreview } from './StepPreview.tsx'
import { MethodModules } from './MethodModules.tsx'
import { mapPlaybookErrorKey } from './domain.ts'
import type { TranslateFn } from './locales.ts'
import { copyStage, inputOptions, withSteps } from './methodDraft.ts'
import { playbooksKeys, useWritingModels, type PlaybooksActions } from './queries.ts'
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
  position: StepRef | undefined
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
export function MethodEditor({ position, refreshError, snapshot, actions, scope, t, onClose, onPublished }: Props) {
  const [initial] = useState(() => initialDraft(t('localeTag') === 'en' ? 'en' : 'zh-Hans', snapshot))
  const [draft, setDraft] = useState(initial)
  const [previewId, setPreviewId] = useState<StepDefinition['id']>()
  const [moduleKey, setModuleKey] = useState<string>()
  const [modulesOpen, setModulesOpen] = useState(false)
  const [checked, setChecked] = useState(false)
  const suspendedInputs = useRef(new Map<StepDefinition['id'], number[]>())
  const [selectedId, setSelectedId] = useState(position?.stageId)
  const [stepId, setStepId] = useState(position?.stepId)
  const content = useRef<HTMLDivElement>(null)
  const [creating, setCreating] = useState<StageDefinition | 'new'>()
  const client = useQueryClient()
  const models = useWritingModels(actions, scope)
  const publish = useMutation({
    mutationFn: (draft: MethodDefinition) => {
      const originals = new Map(initial.modules?.map(item => [item.key, item]))
      const modules = draft.modules?.map(item => {
        const old = originals.get(item.key)
        if (!old || (old.name === item.name && old.body === item.body && old.isEnabled === item.isEnabled
          && old.activateWhen.join('\n') === item.activateWhen.join('\n'))) return item
        return { ...item, version: old.version + 1 }
      })
      const method = modules ? { ...draft, modules } : draft
      return actions.publishMethod(scope, snapshot?.id === BUILTIN_METHOD_ID ? { ...method, purpose: 'activate' } : method)
    },
    onSuccess: async result => {
      client.setQueryData(playbooksKeys.method(result.id), result)
      await client.invalidateQueries({ queryKey: playbooksKeys.methods(scope) })
      onPublished(result)
    },
  })
  const cancel = useCallback(() => {
    if (!publish.isPending && (draft === initial || window.confirm(t('discardDraft')))) onClose()
  }, [publish.isPending, draft, initial, t, onClose])

  const invalidModule = draft.modules?.find(item => !item.name.trim() || item.name.length > 200 || item.body.length > 100_000
    || item.activateWhen.length > 20 || item.activateWhen.some(condition => !condition.trim() || condition.length > 1000))
  const { stages, delivery } = draft
  const active = stages.find(stage => stage.id === selectedId) ?? stages[0]
  const selectedStep = active?.steps.find(step => step.id === stepId) ?? active?.steps[0]
  const select = useCallback((stage: StageDefinition, step?: StepDefinition) => {
    setSelectedId(stage.id)
    setStepId(step?.id)
    setModulesOpen(false)
    if (content.current) content.current.scrollTop = 0
  }, [])
  const setStages = useCallback((next: readonly StageDefinition[], deliveryId = delivery?.stageId, upgrading = false) => {
    const selected = next.find(item => item.id === deliveryId)
    const last = selected?.steps.at(-1)
    const upgrade = upgrading || next.some(stage => stage.instruction !== undefined || stage.deliverable !== undefined
      || stage.steps.some(step => step.checkpoint !== undefined
        || step.context.some(ref => (ref.kind === 'continuity' && ref.stageId !== undefined)
          || (ref.kind === 'follows_delivery' && ref.after !== undefined))))
    const formatVersion = upgrade ? 2 : draft.formatVersion
    setDraft({ ...draft, formatVersion, stages: next,
      delivery: formatVersion === 2 && selected && last ? { stageId: selected.id, stepId: last.id } : delivery,
    })
  }, [draft, delivery])
  const closeGuide = useCallback(() => { setCreating(undefined) }, [])
  const addStep = useCallback((stage: StageDefinition) => {
    if (!creating) return
    const next = creating === 'new' ? [...stages, stage] : stages.with(stages.indexOf(creating), stage)
    const wasLast = !delivery || !stages.some(item => item.id === delivery.stageId) || stages.at(-1)?.id === delivery.stageId
    setStages(next, creating === 'new' && wasLast ? stage.id : delivery?.stageId, true)
    select(stage, stage.steps.at(-1))
    setCreating(undefined)
  }, [creating, stages, delivery, setStages, select])

  const positions = useMemo(() => stages.flatMap((stage, i) => stage.steps.map((step, j) => ({
    final: j === stage.steps.length - 1,
    stageId: stage.id, stepId: step.id, label: `${i + 1}.${j + 1} · ${stage.title} / ${step.title}`,
  }))), [stages])
  const labels = useMemo(() => new Map(positions.map(pos => [pos.stepId, pos.label])), [positions])
  const stageNames = useMemo(() => new Map(stages.map(stage => [stage.id, stage.title])), [stages])
  const targets = positions.filter(p => draft.formatVersion === 1 || p.final)
  const target = targets.find(p => p.stageId === delivery?.stageId && p.stepId === delivery.stepId)

  const wrongDelivery = !target && draft.formatVersion === 2 && positions.some(p =>
    p.stageId === delivery?.stageId && p.stepId === delivery.stepId && !p.final)

  const changeModules = useCallback((modules: readonly MethodModule[]) => {
    setDraft(value => ({ ...value, formatVersion: 2, modules }))
  }, [])
  const chooseLanguage = useCallback((language: MethodDefinition['language']) => { setDraft(value => ({ ...value, language })) }, [])
  const chooseDelivery = useCallback((value: string) => {
    const pos = positions.find(item => item.stepId === value)
    if (pos) setDraft(current => ({ ...current, delivery: { stageId: pos.stageId, stepId: pos.stepId } }))
  }, [positions])
  const material = useCallback((ref: ContextRef) => {
    switch (ref.kind) {
      case 'source': return t('sourceText')
      case 'step': return labels.get(ref.stepId)
      case 'continuity':
        if (ref.stageId) return stageNames.get(ref.stageId)
        return `${t('priorEpisodes')} (${ref.count})`
      case 'follows_delivery': return stageNames.get(ref.stageId)
    }
  }, [labels, stageNames, t])

  function controls(index: number, length: number, reorder: (to: number) => void, remove: () => void, copy?: () => void) {
    const removeLabel = t(copy ? 'removeStage' : 'removeStep')
    return <div className={styles.actions}>
      <button type="button" title={t('moveUp')} aria-label={t('moveUp')} disabled={index === 0}
        onClick={() => { reorder(index - 1) }}><IconChevronUpOutlineRegular size={16} /></button>
      <button type="button" title={t('moveDown')} aria-label={t('moveDown')} disabled={index === length - 1}
        onClick={() => { reorder(index + 1) }}><IconChevronDownOutlineRegular size={16} /></button>
      {copy && <button type="button" title={t('copyStage')} aria-label={t('copyStage')} onClick={copy}>
        <IconCopyOutlineRegular size={15} />
      </button>}
      <button type="button" title={removeLabel} aria-label={removeLabel} onClick={remove}><IconTrashOutlineRegular size={15} /></button>
    </div>
  }

  function renderStage(stage: StageDefinition, i: number) {
    const { steps, episodic } = stage
    const update = (value: StageDefinition) => { setStages(stages.with(i, value)) }
    const setSteps = (next: readonly StepDefinition[]) => { update(withSteps(stage, next)) }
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
      const onModel = (model: StepDefinition['model']) => {
        const { model: _previous, ...rest } = step
        setSteps(steps.with(j, model ? { ...rest, model } : rest))
      }
      const choices = inputOptions(draft, i, j, step.scope === 'episode')
      const wrongOrder = step.scope === 'series' && steps.slice(0, j).some(s => s.scope === 'episode')
      const final = j === steps.length - 1
      const reorder = (from: number, to: number) => { update(moveStep(stage, from, to)) }
      const result = final ? {
        name: stage.deliverable ?? '',
        setName(name: string) {
          const { deliverable: _old, ...base } = stage
          update(name.trim() ? { ...base, deliverable: name } : base)
        },
      } : undefined
      return <fieldset key={step.id} className={styles.stepRow} data-step={step.id} hidden={step !== selectedStep}
        aria-label={`${i + 1}.${j + 1} · ${step.title}`}>
        <div className={styles.stepHeading}>
          <h3>{t('stepList')} · {i + 1}.{j + 1}</h3>
          <button type="button" aria-expanded={previewId === step.id}
            onClick={() => { setPreviewId(previewId === step.id ? undefined : step.id) }}>{t('stepPreview')}</button>
          {controls(j, steps.length, to => { reorder(j, to) }, () => { setSteps(steps.toSpliced(j, 1)) })}
        </div>
        {previewId === step.id && <StepPreview method={draft} stage={stage} step={step} t={t} />}
        <StepFields models={models.data} {...{ onModel, t, step, change, material, choices, stages, stage, result, wrongOrder }} modules={draft.modules ?? []} />
      </fieldset>
    }

    return <fieldset key={stage.id} data-stage={stage.id} hidden={stage !== active} className={styles.stagePanel}>
      <div className={styles.stageHeading}>
        <input placeholder={t('stageTitle')} aria-label={t('stageTitle')} required pattern=".*\S.*" value={stage.title}
          onChange={e => { update({ ...stage, title: e.target.value }) }} />
        <button type="button" aria-invalid={!steps.length} onClick={() => { setCreating(stage) }}>
          <IconPlusOutlineRegular size={14} />{t('addStep')}
        </button>
        {controls(i, stages.length, to => { setStages(move(stages, i, to)) }, () => { setStages(stages.toSpliced(i, 1)) },
          () => { setStages(stages.toSpliced(i + 1, 0, copyStage(stage))) })}
      </div>
      {steps.map(renderStep)}
      <details className={styles.settings}>
        <summary><IconChevronDownOutlineRegular size={16} />{t('stageGoal')}</summary>
        <textarea aria-label={t('stageGoal')} rows={3} maxLength={100000} value={stage.instruction ?? ''}
          onChange={e => { update({ ...stage, instruction: e.target.value }) }} />
      </details>
      {episodic && <div className={styles.editRow}>
        <label>{t('batch')}<input type="number" required min={1} max={20} value={episodic.batchSize}
          onChange={e => { update({ ...stage, episodic: { ...episodic, batchSize: Number(e.target.value) } }) }} /></label>
        <label>{t('continuity')}<input type="number" required min={0} max={5} value={episodic.continuity}
          onChange={e => { updateContinuity(Number(e.target.value)) }} /></label>
        <FollowField {...{ stage, episodic, update, stages, t }} />
      </div>}
    </fieldset>
  }

  const submit = useHandler(() => {
    const invalid = content.current?.closest('form')?.querySelector<HTMLElement>('input:invalid, textarea:invalid, [aria-invalid="true"]')
    setChecked(!!invalid || !!invalidModule)
    if (invalidModule) {
      setModuleKey(invalidModule.key)
      setModulesOpen(true)
      return
    }
    if (invalid) {
      const details = invalid.closest('details')
      if (details) details.open = true
      const stage = invalid.closest<HTMLElement>('[data-stage]')
      function focusInvalid() {
        invalid?.focus()
        invalid?.scrollIntoView({ block: 'center' })
      }
      setModulesOpen(false)
      const row = invalid.closest<HTMLElement>('[data-step]')
      if (stage?.hidden || row?.hidden || modulesOpen) {
        const item = stages.find(entry => entry.id === stage?.dataset.stage)
        if (item) select(item, item.steps.find(entry => entry.id === row?.dataset.step))
        requestAnimationFrame(focusInvalid)
      } else focusInvalid()
    } else if (target) publish.mutate({ ...draft, delivery: { stageId: target.stageId, stepId: target.stepId } })
  })
  const openModules = useHandler(() => { setModuleKey(undefined); setModulesOpen(true) })
  const reorder = useHandler((from: number, to: number, step?: number) => {
    const stage = stages[from]
    if (stage) setStages(step === undefined ? move(stages, from, to) : stages.with(from, moveStep(stage, step, to)))
  })
  if (creating) return <CreationGuide method={draft} stage={creating === 'new' ? undefined : creating}
    t={t} material={material} onClose={closeGuide} onAdd={addStep} />
  return <Dialog size="lg" title={t('editorTitle')} t={t} busy={publish.isPending} onClose={cancel} onSubmit={submit}
    description={methodSummary(draft, t)}
    heading={<div className={styles.methodHeading}>
      <Button variant="ghost" aria-label={t('backMethods')} title={t('backMethods')} onClick={cancel} disabled={publish.isPending}>
        <IconChevronLeftOutlineRegular size={18} />
      </Button>
      <input aria-label={t('methodName')} placeholder={t('methodName')} required pattern=".*\S.*" value={draft.name}
        disabled={publish.isPending} aria-invalid={checked && !draft.name.trim()} data-modal-autofocus=""
        onChange={e => { setChecked(false); setDraft({ ...draft, name: e.target.value }) }} />
    </div>}
    footer={<>
        <p className={styles.modalSubtitle}>{t(snapshot?.id === BUILTIN_METHOD_ID ? 'builtinHint' : 'snapshotHint')}</p>
        {checked && <span role="alert" className={styles.errorAlert}>{t(invalidModule ? 'moduleInvalid' : 'fixFields')}</span>}
        {publish.isError && <span role="alert" className={styles.errorAlert}>{t(mapPlaybookErrorKey(publish.error))}</span>}
        <Button disabled={publish.isPending} onClick={cancel}>{t('cancel')}</Button>
        <Button variant="primary" disabled={publish.isPending} type="submit">{t(publish.isPending ? 'publishing' : 'publish')}</Button>
    </>}>
    <div className={styles.editor} onChange={() => { setChecked(false) }}>
      <fieldset disabled={publish.isPending} className={styles.editorBody} data-empty={!stages.length && !modulesOpen} data-checked={checked}>
        <MethodOutline method={draft} stage={active} step={selectedStep} t={t} modulesOpen={modulesOpen} onSelect={select}
          onModules={openModules} onMove={reorder}>
          <button type="button" aria-invalid={!stages.length} onClick={() => { setCreating('new') }}>
            <IconPlusOutlineRegular size={14} />{t('addStage')}
          </button>
        </MethodOutline>
        {modulesOpen && <div className={styles.editorContent}>
          {refreshError}
          <MethodModules method={draft} t={t} selected={moduleKey} onSelect={setModuleKey} onChange={changeModules} />
        </div>}
        <div ref={content} hidden={modulesOpen} className={styles.editorContent}>
          {!modulesOpen && refreshError}
          {!stages.length && <p className={styles.stepScope}>{t('emptyOutline')}</p>}
          {stages.map(renderStage)}
          <details className={styles.settings} open={!stages.length || !target}>
            <summary><IconChevronDownOutlineRegular size={16} />{t('methodSettings')}</summary>
            <div className={styles.editRow}>
              <Field label={t('methodLanguage')}>
                <Select value={draft.language} onChange={chooseLanguage}
                  options={[{ value: 'zh-Hans', label: '中文' }, { value: 'en', label: 'English' }]} />
              </Field>
              {!!stages.length && <Field label={t('methodDelivery')} error={wrongDelivery ? t('deliveryMustBeLast') : !target ? t('brokenRef') : undefined}>
                <Select value={target?.stepId ?? ''} placeholder={t('brokenRef')}
                  options={targets.map(pos => ({ value: pos.stepId, label: pos.label }))} onChange={chooseDelivery} />
              </Field>}
            </div>
            <label>{t('methodDescription')}<input maxLength={2000} value={draft.description ?? ''}
              onChange={e => { setDraft({ ...draft, description: e.target.value }) }} /></label>
          </details>
        </div>
      </fieldset>
    </div>
  </Dialog>
}

interface FollowProps {
  stage: StageDefinition
  episodic: NonNullable<StageDefinition['episodic']>
  update: (stage: StageDefinition) => void
  stages: readonly StageDefinition[]
  t: TranslateFn
}

function FollowField({ stage, episodic, update, stages, t }: FollowProps) {
  const prior = useMemo(() => stages.slice(0, stages.indexOf(stage)).filter(item => item.episodic), [stages, stage])
  const broken = episodic.follows !== undefined && !prior.some(item => item.id === episodic.follows)
  const choose = useCallback((value: string) => {
    const follows = prior.find(item => item.id === value)?.id
    const { batchSize, resumeStep, continuity } = episodic
    update({ ...stage, episodic: { batchSize, resumeStep, continuity, ...(follows ? { follows } : {}) } })
  }, [episodic, prior, stage, update])
  return <Field label={t('follow')} error={broken ? t('brokenRef') : undefined}>
    <Select value={episodic.follows ?? ''} placeholder={t('brokenRef')} onChange={choose} options={[
      { value: '', label: t('sequential') }, ...prior.map(item => ({ value: item.id, label: item.title })),
    ]} />
  </Field>
}
