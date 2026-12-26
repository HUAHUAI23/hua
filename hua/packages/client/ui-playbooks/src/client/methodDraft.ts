/** Immutable edits to the ordered stages of an unpublished method. */
import { uuidv7 } from '@hua/ids'
import { brandString } from '@deepseek-ai/dsh-brand'
import type { ContextRef, MethodDefinition, StageDefinition, StageId, StepDefinition, StepId } from '@hua/playbooks/types'

/** @returns An unconfigured step with a permanent ID. */
export function newStep(): StepDefinition {
  return {
    id: brandString<StepId>(uuidv7()), title: '', instruction: '',
    scope: 'series', context: [{ kind: 'source' }],
  }
}

/** @returns A stage ready for its first instruction. */
export function newStage(): StageDefinition {
  return { id: brandString<StageId>(uuidv7()), title: '', steps: [newStep()] }
}

/**
 * @param stage - Original stage.
 * @returns Independent copy with internal references remapped and external inputs retained.
 */
export function copyStage(stage: StageDefinition): StageDefinition {
  const id = brandString<StageId>(uuidv7())
  const ids = new Map(stage.steps.map(step => [step.id, brandString<StepId>(uuidv7())]))
  return withSteps({ ...stage, id }, stage.steps.map(step => ({
    ...step,
    id: ids.get(step.id) ?? step.id,
    context: step.context.map(ref => {
      if (ref.kind === 'continuity' && ref.stageId === stage.id) return { ...ref, stageId: id }
      if (ref.kind === 'step' && ref.stageId === stage.id) {
        return { ...ref, stageId: id, stepId: ids.get(ref.stepId) ?? ref.stepId }
      }
      return ref
    }),
  })))
}

/**
 * @param stage - Stage whose episode settings should survive reordering.
 * @param steps - Replacement sequence.
 * @returns Stage resuming at its first per-episode step.
 */
export function withSteps({ episodic, ...stage }: StageDefinition, steps: readonly StepDefinition[]): StageDefinition {
  const first = steps.find(step => step.scope === 'episode')
  return first
    ? { ...stage, steps, episodic: { batchSize: 1, continuity: 0, ...episodic, resumeStep: first.id } }
    : { ...stage, steps }
}

/**
 * @param method - Current draft.
 * @param stageIndex - Stage containing the input.
 * @param stepIndex - Consumer within the stage.
 * @returns Available materials in execution order, identified independently of titles.
 */
export function inputOptions(method: Pick<MethodDefinition, 'stages'>, stageIndex: number, stepIndex: number): ContextRef[] {
  const stage = method.stages[stageIndex]
  if (!stage) return []
  const current = stage.steps[stepIndex]
  const episode = current?.scope === 'episode'
  const refs: ContextRef[] = [{ kind: 'source' }]
  if (episode && stage.episodic) {
    const { follows, continuity } = stage.episodic
    if (follows) refs.push({ kind: 'follows_delivery', stageId: follows })
    refs.push({ kind: 'continuity', count: continuity })
    for (const ref of current.context) {
      if (ref.kind === 'continuity' && ref.stageId !== undefined) {
        const available = ref.stageId === stage.id
          ? ref.count === continuity && continuity > 0
          : method.stages.some(other => other.id === ref.stageId && other.episodic?.follows === stage.id)
        if (available) refs.push(ref)
      }
      if (ref.kind === 'follows_delivery' && ref.stageId === follows && ref.after) refs.push(ref)
    }
  }
  for (const [i, prior] of method.stages.entries()) {
    if (i > stageIndex) break
    for (const [j, step] of prior.steps.entries()) {
      if (i === stageIndex && j === stepIndex) break
      if (episode || step.scope === 'series') refs.push({ kind: 'step', stageId: prior.id, stepId: step.id })
    }
  }
  return refs
}

/**
 * @param ref - Selected material.
 * @returns Stable select value independent of object key order.
 */
export function inputKey(ref: ContextRef): string {
  switch (ref.kind) {
    case 'source': return ref.kind
    case 'step': return JSON.stringify([ref.stageId, ref.stepId])
    case 'continuity': return JSON.stringify([ref.kind, ref.stageId, ref.count])
    case 'follows_delivery': return JSON.stringify([ref.kind, ref.stageId, ref.after ?? 0])
  }
}
