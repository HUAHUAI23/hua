import type { PlaybookStage, ScriptContextSource, ScriptPlaybookModule } from './playbook.schemas'
import { SCRIPT_STEP_RESULT_TYPE, followedScriptStage, scriptStepIdentity } from './step-artifacts'

/**
 * A workflow is an ordered list of stages. The engine reads three capabilities
 * from it and nothing else: whether a stage advances episode by episode
 * (`episodic`), what each step reads (`context`), and what the work delivers
 * (the last stage's result). Stage templates such as episode outlines are
 * ordinary stages; their `preset` is provenance, never behaviour.
 */
export const isEpisodicStage = (stage: Pick<PlaybookStage, 'episodic'>) => Boolean(stage.episodic)

/** The stage whose result is the finished work. */
export const scriptDeliveryStage = <T>(stages: readonly T[]): T | undefined => stages.at(-1)

/** Everything a saved method must satisfy, plus what it must satisfy before it runs. */
export const validateWorkflow = (stages: readonly PlaybookStage[]): string[] =>
  [...new Set([...validateScriptContextSources(stages), ...validateWorkflowStructure(stages)])]

/**
 * The shape the engine depends on. A method that breaks it cannot be stored;
 * an incomplete but well-formed method can, and only its run is held back
 * (see `scriptWorkflowReadinessIssues`).
 */
export const validateWorkflowStructure = (stages: readonly PlaybookStage[]): string[] => {
  const errors: string[] = []
  if (!stages.length) errors.push('workflow_requires_stage')
  if (new Set(stages.map(stage => stage.stage)).size !== stages.length) errors.push('duplicate_stage_identity')
  const resultOwners = new Map<string, number>()
  for (const stage of stages) {
    const scope = isEpisodicStage(stage) ? 'cursor_each' : 'stage'
    const final = stage.steps.at(-1)
    if (!stage.deliverable.length) errors.push(`workflow_stage_result_required:${stage.stage}`)
    if (stage.deliverable.some(item => item.docType === SCRIPT_STEP_RESULT_TYPE)) errors.push(`workflow_reserved_step_result:${stage.stage}`)
    if (new Set(stage.deliverable.map(item => item.docType)).size !== stage.deliverable.length) errors.push(`workflow_duplicate_stage_result:${stage.stage}`)
    for (const result of stage.deliverable) {
      if (resultOwners.has(result.docType) && resultOwners.get(result.docType) !== stage.stage) errors.push(`workflow_shared_stage_result:${stage.stage}:${result.docType}`)
      resultOwners.set(result.docType, stage.stage)
    }
    for (const step of stage.steps) {
      const owner = scriptStepIdentity(stage.stage, step)
      if (step.writes.some(write => write.ownerStepId !== owner)) errors.push(`workflow_step_owner_invalid:${stage.stage}:${step.no}`)
      if (step.writes.some(write => write.scope !== scope)) errors.push(`workflow_output_scope_mismatch:${stage.stage}:${step.no}`)
      if (new Set(step.writes.map(output => output.docType)).size !== step.writes.length) errors.push(`duplicate_document_output:${stage.stage}:${step.no}`)
      if (step !== final && (step.writes.length !== 1 || step.writes[0]?.docType !== SCRIPT_STEP_RESULT_TYPE)) errors.push(`workflow_step_result_required:${stage.stage}:${step.no}`)
    }
    if (final && (final.writes.length !== stage.deliverable.length
      || stage.deliverable.some(result => !final.writes.some(write => write.docType === result.docType && write.sectionId === result.id)))) errors.push(`workflow_stage_result_mismatch:${stage.stage}`)
    if (final && final.checkpoint !== 'required') errors.push(`workflow_final_adoption_required:${stage.stage}`)
    if (stage.episodic && !stage.steps.some(step => step.no === stage.episodic!.resumeStep)) errors.push(`workflow_invalid_resume_step:${stage.stage}`)
  }
  return [...new Set(errors)]
}

/**
 * What keeps a stored method from running: references that no longer point
 * at an earlier result, and on-demand modules the router cannot judge because
 * they state no activation condition. Saving never waits on these.
 */
export function scriptWorkflowReadinessIssues(
  stages: readonly PlaybookStage[],
  modules: readonly Pick<ScriptPlaybookModule, 'key' | 'activateWhen'>[],
): string[] {
  const byKey = new Map(modules.map(module => [module.key, module]))
  const errors = validateScriptContextSources(stages)
  for (const stage of stages) for (const step of stage.steps) for (const key of step.mayActivate) {
    const module = byKey.get(key)
    if (!module) errors.push(`unknown_module:${stage.stage}:${step.no}:${key}`)
    else if (!module.activateWhen.some(condition => condition.trim())) errors.push(`on_demand_condition_missing:${stage.stage}:${step.no}:${key}`)
  }
  return [...new Set(errors)]
}

export function validateScriptContextSources(stages: readonly PlaybookStage[]): string[] {
  const errors: string[] = []
  for (const [index, stage] of stages.entries()) for (const step of stage.steps) {
    for (const source of step.context?.sources ?? []) {
      const sourceIndex = stages.findIndex(item => item.stage === source.stage), sourceStage = stages[sourceIndex]
      const sourceStep = source.kind === 'step_final' ? sourceStage?.steps.find(item => source.stepId ? scriptStepIdentity(source.stage, item) === source.stepId : item.no === source.step) : undefined
      if (!sourceStage || (source.kind === 'step_final' && !sourceStep)) {
        errors.push(`context_source_missing:${stage.stage}:${step.no}:${source.stage}`)
      } else if (sourceIndex > index ? !isReverseScriptReference(stage, sourceStage, source)
        : sourceIndex === index && (source.kind === 'stage_final' || sourceStep!.no >= step.no)) {
        errors.push(`context_source_must_precede_step:${stage.stage}:${step.no}:${source.stage}`)
      }
    }
  }
  return [...new Set(errors)]
}

/**
 * A later stage read from an earlier one: both advance episode by episode and
 * the step reads the later stage's adopted results of episodes before the one
 * it writes (what was actually written, which may have moved on from the plan).
 */
export function isReverseScriptReference(reader: Pick<PlaybookStage, 'episodic'>, source: Pick<PlaybookStage, 'episodic'>, reference: ScriptContextSource): boolean {
  if (reference.kind !== 'stage_final' || !reader.episodic || !source.episodic) return false
  return reference.episodes === 'all' || (reference.episodes?.before ?? 0) > 0
}

/**
 * Episodes in `from..to` whose result in the followed stage is not adopted yet.
 * A result counts once every document the followed stage delivers for that
 * episode has an adopted version.
 */
export function scriptUpstreamPendingEpisodes(input: {
  docTypes: readonly string[]
  documents: readonly { docType: string; episodeId?: string | null | undefined; finalizedVersion?: number | null | undefined }[]
  episodes: readonly { id: string; number: number }[]
  from: number
  to: number
}): number[] {
  if (!input.docTypes.length) return []
  return input.episodes.filter(episode => episode.number >= input.from && episode.number <= input.to)
    .filter(episode => !input.docTypes.every(docType => input.documents.some(document => document.docType === docType
      && document.episodeId === episode.id && Boolean(document.finalizedVersion))))
    .map(episode => episode.number).sort((a, b) => a - b)
}

/** The step a cursor starts from: the first step for the first batch, the resume step afterwards. */
export const scriptCursorStartStep = (stage: Pick<PlaybookStage, 'steps' | 'episodic'>, cursorFrom: number | undefined): number =>
  (cursorFrom ?? 1) > 1 && stage.episodic ? stage.episodic.resumeStep : stage.steps[0]?.no ?? 1

/**
 * Episodes the next run of a following stage waits for: those of its cursor
 * the followed stage has not adopted. Only a fresh cursor's first step waits;
 * later steps and revisions continue what the author already started.
 */
export function scriptUpstreamGate<T extends Pick<PlaybookStage, 'stage' | 'episodic' | 'deliverable' | 'steps'>>(input: {
  stages: readonly T[]
  stage: T
  run: { status: string; step: number; cursorFrom?: number | null | undefined; cursorTo?: number | null | undefined; pendingStepRunId?: string | null | undefined } | undefined
  documents: Parameters<typeof scriptUpstreamPendingEpisodes>[0]['documents']
  episodes: Parameters<typeof scriptUpstreamPendingEpisodes>[0]['episodes']
}): { followed: T; episodes: number[] } | undefined {
  const followed = followedScriptStage(input.stages, input.stage)
  const run = input.run
  if (!followed || !run || run.status !== 'running' || run.pendingStepRunId || !run.cursorFrom || !run.cursorTo
    || run.step > scriptCursorStartStep(input.stage, run.cursorFrom)) return undefined
  const episodes = scriptUpstreamPendingEpisodes({ docTypes: followed.deliverable.map(item => item.docType), documents: input.documents,
    episodes: input.episodes, from: run.cursorFrom, to: run.cursorTo })
  return episodes.length ? { followed, episodes } : undefined
}
