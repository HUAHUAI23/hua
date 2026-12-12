import type { PlaybookStage, PlaybookStep, ScriptContextSource, ScriptStepContext } from './playbook.schemas'
import type { ScriptCheckpointRecord } from './checkpoint.schemas'

export function scriptCheckpointResultIds(checkpoint: ScriptCheckpointRecord): string[] {
  if (checkpoint.outputDocumentIds) return checkpoint.outputDocumentIds
  // Baseline, restore and amend checkpoints record no producing step; their
  // results are the owned documents whose version actually changed.
  const changed = checkpoint.afterDocuments.filter(document => checkpoint.ownedDocumentIds.includes(document.id)
    && checkpoint.beforeDocuments.find(before => before.id === document.id)?.version !== document.version).map(document => document.id)
  return changed.length ? changed : checkpoint.ownedDocumentIds
}

export const scriptStepIdentity = (stage: number, step: Pick<PlaybookStep, 'id' | 'no'>) => step.id ?? `step_${stage}_${step.no}`

/** Intermediate documents have explicit ownership; type describes their role,
 * never their identity. Reordering uses stable step IDs. */
export const SCRIPT_STEP_RESULT_TYPE = 'step_result'
export const isScriptStepDocument = (docType: string) => docType === SCRIPT_STEP_RESULT_TYPE

/** The earlier episodic stage a stage follows episode by episode, while that reference is still valid. */
export function followedScriptStage<T extends Pick<PlaybookStage, 'stage' | 'episodic'>>(stages: readonly T[], stage: Pick<PlaybookStage, 'stage' | 'episodic'>): T | undefined {
  const follows = stage.episodic?.follows
  if (follows === undefined) return undefined
  const index = stages.findIndex(item => item.stage === stage.stage)
  const followed = stages.slice(0, Math.max(0, index)).find(item => item.stage === follows)
  return followed?.episodic ? followed : undefined
}

/** How far two linked episode stages read into each other by default. */
export const SCRIPT_FOLLOW_LOOKAHEAD = 1
export const SCRIPT_FOLLOW_RECALL = 2

/**
 * Every preceding stage's result and every earlier step of this stage. Two
 * episode stages linked by `follows` also read each other by default: the
 * follower reads the followed stage's episode and the next one (to set it up),
 * the followed stage reads what the follower already adopted for the nearest
 * earlier episodes (which may have moved on from the plan).
 */
export function scriptTimelineSources(stages: readonly PlaybookStage[], stage: PlaybookStage, step: PlaybookStep): ScriptContextSource[] {
  const index = stages.findIndex(item => item.stage === stage.stage)
  const followed = followedScriptStage(stages, stage)
  const followers = index < 0 ? [] : stages.slice(index + 1).filter(later => followedScriptStage(stages, later)?.stage === stage.stage)
  return [
    ...stages.slice(0, Math.max(0, index)).map(item => ({ kind: 'stage_final' as const, stage: item.stage,
      ...(item.stage === followed?.stage ? { episodes: { before: 0, after: SCRIPT_FOLLOW_LOOKAHEAD } } : {}) })),
    ...stage.steps.filter(item => item.no < step.no).map(item => ({ kind: 'step_final' as const, stage: stage.stage, step: item.no, stepId: scriptStepIdentity(stage.stage, item) })),
    ...followers.map(later => ({ kind: 'stage_final' as const, stage: later.stage, episodes: { before: SCRIPT_FOLLOW_RECALL, after: 0 } })),
  ]
}

export const scriptStepContext = (step: Pick<PlaybookStep, 'context'>): ScriptStepContext => step.context ?? { includeInitialInput: true }

export const sameScriptContextSource = (a: ScriptContextSource, b: ScriptContextSource) => a.kind === b.kind && a.stage === b.stage
  && (a.kind !== 'step_final' || b.kind === 'step_final' && (a.stepId && b.stepId ? a.stepId === b.stepId : a.step === b.step))

/**
 * The one shape every stage is stored and run in: each step owns an
 * independent text, the last step writes the stage result, and output scope
 * follows the stage's granularity. Authors choose steps, results and reads;
 * everything here is derived from those choices.
 */
export function normalizeScriptStage(stage: PlaybookStage): PlaybookStage {
  const last = stage.steps.at(-1)
  if (!last) return stage
  const scope = stage.episodic ? 'cursor_each' as const : 'stage' as const
  // One stage result, named after the step that writes it.
  const deliverable = stage.deliverable.filter(item => !isScriptStepDocument(item.docType)).slice(0, 1)
    .map(item => ({ ...item, title: last.title }))
  const steps = stage.steps.map((step, index) => {
    const id = scriptStepIdentity(stage.stage, step), final = index === stage.steps.length - 1
    return {
      ...step, id, context: scriptStepContext(step),
      checkpoint: final ? 'required' as const : step.checkpoint,
      writes: final
        ? deliverable.map(item => ({ docType: item.docType, sectionId: item.id, ownerStepId: id, scope, mode: 'transform' as const }))
        : [{ docType: SCRIPT_STEP_RESULT_TYPE, ownerStepId: id, sectionId: 'sec_body', scope, mode: 'transform' as const }],
    }
  })
  const episodic = stage.episodic && { ...stage.episodic, resumeStep: Math.min(Math.max(1, stage.episodic.resumeStep), steps.length) }
  const { episodic: _episodic, ...rest } = stage
  return { ...rest, deliverable, steps, ...(episodic ? { episodic } : {}) }
}

export function scriptStageDocumentSlots(stage: PlaybookStage) {
  const last = stage.steps.at(-1)
  return [
    ...stage.deliverable.map(item => ({ ...item, ownerStepId: last ? scriptStepIdentity(stage.stage, last) : undefined })),
    ...stage.steps.slice(0, -1).map(step => ({
      docType: SCRIPT_STEP_RESULT_TYPE, ownerStepId: scriptStepIdentity(stage.stage, step), id: 'sec_body', title: step.title, placeholder: '',
    })),
  ]
}
