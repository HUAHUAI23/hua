import { bindMessages } from '../../../lib/i18n-messages'
import { normalizeScriptStage, type PlaybookStage } from '@mina/contracts/modules/screenwriting'

/** Whole-work starting points written in the author's language; the episode templates come from the method pack. */
export function stageTemplates(locale: PlaybookStage['locale']) {
  const m = bindMessages(locale)
  return [
    { id: 'characters', title: m.script_authoring_characters(), description: m.script_authoring_develop_motivation_relationships_and_character_arcs(), output: m.script_authoring_character_profiles(), guidance: m.script_authoring_develop_character_goals_obstacles_relationships_and_change() },
    { id: 'world', title: m.script_authoring_world_building(), description: m.script_authoring_establish_the_setting_and_its_rules(), output: m.script_authoring_world_guide(), guidance: m.script_authoring_develop_the_era_environment_rules_and_locations() },
    { id: 'research', title: m.script_authoring_research(), description: m.script_authoring_turn_scattered_material_into_usable_notes(), output: m.script_authoring_research_notes(), guidance: m.script_authoring_organize_the_author_s_material_into_useful() },
    { id: 'custom', title: m.script_authoring_custom_stage(), description: m.script_authoring_define_your_own_purpose_and_result(), output: m.script_authoring_stage_result(), guidance: '' },
  ]
}

/** The number a stage added to this method receives; numbers identify stages, order is separate. */
export const nextStageNumber = (stages: readonly PlaybookStage[]) => Math.max(0, ...stages.map(item => item.stage)) + 1

/**
 * A new stage from the author's choices. A template brings its own capabilities
 * (episode advance, continuity); every other stage starts as one whole-work result.
 */
export function createStage(stages: readonly PlaybookStage[], locale: PlaybookStage['locale'], input: {
  title: string; output: string; instruction: string; template?: PlaybookStage | undefined
}): PlaybookStage {
  const stage = nextStageNumber(stages)
  const m = bindMessages(locale)
  const used = new Set(stages.flatMap(item => item.deliverable.map(result => result.docType)))
  const preferred = input.template?.deliverable[0]?.docType
  // Each stage owns its results; a second stage from the same template gets its own result type.
  const docType = preferred && !used.has(preferred) ? preferred : `stage_${stage}_result`
  // A one-step stage writes its result in that step, so the step carries the result's name.
  const step = { id: `step_${crypto.randomUUID()}`, no: 1, title: input.output.trim(), modules: [], mayActivate: [], writes: [], checkpoint: 'required' as const,
    instruction: m.script_authoring_use_this_stage_s_goal_and_selected({ value1: input.output.trim() }) }
  return normalizeScriptStage({
    ...(input.template?.preset ? { preset: input.template.preset } : {}),
    ...(input.template?.episodic ? { episodic: input.template.episodic } : {}),
    ...(input.template?.openingMessage ? { openingMessage: input.template.openingMessage } : {}),
    stage, title: input.title.trim(), locale, source: 'override', instruction: input.instruction.trim(),
    deliverable: [{ id: 'sec_body', title: input.output.trim(), docType, placeholder: '' }],
    steps: input.template ? input.template.steps.map(item => ({ ...item, id: `step_${crypto.randomUUID()}` })) : [step],
  })
}

/** Turning episode advance on or off keeps the stage's steps; outputs follow the new granularity. */
export const setEpisodic = (stage: PlaybookStage, episodic: boolean): PlaybookStage => {
  const { episodic: _current, ...rest } = stage
  return normalizeScriptStage({ ...rest, ...(episodic ? { episodic: stage.episodic ?? { batchSize: 1, resumeStep: 1, continuity: 0 } } : {}) })
}
