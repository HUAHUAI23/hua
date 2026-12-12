import { bindMessages, type WebMessages } from '../../../lib/i18n-messages'
import type { PlaybookStage, PlaybookStep, ScriptContextSource, ScriptStepContext } from '@mina/contracts/modules/screenwriting'
import { normalizeScriptStage, sameScriptContextSource, scriptStepContext, scriptStepIdentity, scriptTimelineSources } from '@mina/contracts/modules/screenwriting'

export type StepTemplate = 'write' | 'analyze' | 'rewrite' | 'continue' | 'combine'
export type ContinuationOutput = 'addition' | 'complete'
export type ReferenceOption = { source: ScriptContextSource; title: string; group: string; intermediate: boolean }
export type ScriptEpisodeRange = NonNullable<Extract<ScriptContextSource, { kind: 'stage_final' }>['episodes']>

/**
 * Whether a reference reads another episode stage episode by episode, and in
 * which direction: an earlier stage is read for the episode itself plus a
 * range, a later one (a reverse reference) only for episodes before it.
 */
export function referenceEpisodeDirection(stages: readonly PlaybookStage[], stage: PlaybookStage, source: ScriptContextSource): 'forward' | 'reverse' | undefined {
  if (source.kind !== 'stage_final' || !stage.episodic) return undefined
  const index = stages.findIndex(item => item.stage === stage.stage), sourceIndex = stages.findIndex(item => item.stage === source.stage)
  if (sourceIndex < 0 || !stages[sourceIndex]!.episodic) return undefined
  return sourceIndex > index ? 'reverse' : 'forward'
}

/** The ranges offered for each direction, in the order the menu lists them. */
export const episodeRangeChoices = (direction: 'forward' | 'reverse'): Array<ScriptEpisodeRange | undefined> => direction === 'forward'
  ? [undefined, { before: 0, after: 1 }, { before: 1, after: 0 }, { before: 1, after: 1 }, 'all']
  : [{ before: 1, after: 0 }, { before: 2, after: 0 }, { before: 3, after: 0 }, 'all']

export const sameEpisodeRange = (a: ScriptEpisodeRange | undefined, b: ScriptEpisodeRange | undefined) =>
  a === 'all' || b === 'all' ? a === b : (a?.before ?? 0) === (b?.before ?? 0) && (a?.after ?? 0) === (b?.after ?? 0)

export function episodeRangeLabel(m: WebMessages, range: ScriptEpisodeRange | undefined, direction: 'forward' | 'reverse'): string {
  if (range === 'all') return direction === 'reverse' ? m.script_reference_episodes_all_earlier() : m.script_reference_episodes_all()
  const before = range?.before ?? 0, after = direction === 'reverse' ? 0 : range?.after ?? 0
  return [before ? m.script_reference_episodes_before({ count: before }) : '', direction === 'forward' ? m.script_reference_episodes_same() : '',
    after ? m.script_reference_episodes_after({ count: after }) : ''].filter(Boolean).join(' + ')
}

export function stepTemplates(locale: PlaybookStage['locale']) {
  const m = bindMessages(locale)
  return [
    { id: 'write' as const, title: m.script_authoring_write(), description: m.script_authoring_start_a_new_piece_from_your_ideas(), name: m.script_authoring_new_writing(), guidance: m.script_authoring_develop_the_selected_material_while_respecting_established() },
    { id: 'analyze' as const, title: m.script_authoring_analyze(), description: m.script_authoring_explore_ideas_diagnose_issues_or_suggest_improvements(), name: m.script_authoring_story_analysis(), guidance: m.script_authoring_analyze_conflict_character_motivation_and_cause_and() },
    { id: 'rewrite' as const, title: m.script_authoring_rewrite(), description: m.script_authoring_choose_a_source_and_create_a_revised(), name: m.script_authoring_revised_draft(), guidance: m.script_authoring_preserve_the_core_story_and_effective_material() },
    { id: 'continue' as const, title: m.script_authoring_continue(), description: m.script_authoring_pick_up_where_an_earlier_draft_ends(), name: m.script_authoring_continuation(), guidance: m.script_authoring_continue_from_the_source_ending_preserving_characters() },
    { id: 'combine' as const, title: m.script_authoring_combine(), description: m.script_authoring_bring_several_sources_into_one_coherent_draft(), name: m.script_authoring_combined_draft(), guidance: m.script_authoring_combine_the_selected_sources_remove_duplication_and() },
  ]
}

export const referenceKey = (source: ScriptContextSource) => source.kind === 'stage_final'
  ? `stage:${source.stage}` : `step:${source.stage}:${source.stepId ?? source.step}`

export function stepReferenceOptions(stages: readonly PlaybookStage[], stage: PlaybookStage, step: Pick<PlaybookStep, 'no'>, m: WebMessages = bindMessages(stage.locale)): ReferenceOption[] {
  const currentIndex = stages.findIndex(item => item.stage === stage.stage)
  const earlier = stages.slice(0, Math.max(0, currentIndex))
  return [
    ...earlier.flatMap(group => [
      { source: { kind: 'stage_final' as const, stage: group.stage }, title: group.deliverable.map(item => item.title).join(' / ') || group.title, group: group.title, intermediate: false },
      ...group.steps.slice(0, -1).map(item => ({ source: { kind: 'step_final' as const, stage: group.stage, step: item.no, stepId: scriptStepIdentity(group.stage, item) }, title: `${item.no}. ${item.title}`, group: group.title, intermediate: true })),
    ]),
    ...stage.steps.filter(item => item.no < step.no).map(item => ({ source: { kind: 'step_final' as const, stage: stage.stage, step: item.no, stepId: scriptStepIdentity(stage.stage, item) }, title: `${item.no}. ${item.title}`, group: m.script_authoring_earlier_steps_in_this_stage(), intermediate: false })),
    // An episode stage may read what a later episode stage already adopted for earlier episodes.
    ...(stage.episodic ? stages.slice(currentIndex + 1).filter(group => group.episodic).map(group => ({
      source: { kind: 'stage_final' as const, stage: group.stage, episodes: { before: 2, after: 0 } },
      title: group.deliverable.map(item => item.title).join(' / ') || group.title, group: m.script_authoring_later_episode_results(), intermediate: false })) : []),
  ]
}

export function referenceSummary(stages: readonly PlaybookStage[], stage: PlaybookStage, step: PlaybookStep, m: WebMessages = bindMessages(stage.locale)): string {
  const policy = scriptStepContext(step), sources = policy.sources ?? scriptTimelineSources(stages, stage, step)
  const options = stepReferenceOptions(stages, stage, step, m)
  const names = [policy.includeInitialInput ? (m.script_authoring_initial_material()) : '', ...sources.map(source => {
    const title = options.find(option => sameScriptContextSource(option.source, source))?.title
    if (!title) return m.script_authoring_unavailable_reference()
    // Only a range other than the episode itself is worth naming.
    const direction = referenceEpisodeDirection(stages, stage, source)
    const episodes = source.kind === 'stage_final' ? source.episodes : undefined
    if (!direction || (direction === 'forward' && sameEpisodeRange(episodes, undefined))) return title
    const label = episodeRangeLabel(m, episodes, direction)
    return /[\u4e00-\u9fff]/.test(label) ? `${title}（${label}）` : `${title} (${label})`
  })].filter(Boolean)
  return names.join(' · ') || (m.script_authoring_step_guidance_and_your_writing_request_only())
}

export function guidedStepInstruction(input: { template: StepTemplate; sourceTitle?: string; guidance: string; continuation: ContinuationOutput; locale: PlaybookStage['locale'] }): string {
  const { template, sourceTitle, guidance, continuation, locale } = input
  const m = bindMessages(locale)
  const task = template === 'rewrite'
    ? (m.script_authoring_rewrite_and_return_the_complete_revised_text({ sourceTitle: sourceTitle ?? '' }))
    : template === 'continue' ? (continuation === 'complete' ? m.script_authoring_continue_complete_instruction({ title: sourceTitle ?? '' }) : m.script_authoring_continue_addition_instruction({ title: sourceTitle ?? '' })) : ''
  // Where the result is stored is the platform's rule and reaches the model on its own; the step states only its task.
  return [task, guidance.trim()].filter(Boolean).join('\n\n')
}

export function insertAuthoredStep(stage: PlaybookStage, index: number, draft: { title: string; instruction: string; context: ScriptStepContext; checkpoint: PlaybookStep['checkpoint'] }): PlaybookStage {
  if (stage.steps.length >= 100 || index < 0 || index >= stage.steps.length || !draft.title.trim()) return stage
  const steps = stage.steps.map(step => ({ ...step, id: scriptStepIdentity(stage.stage, step) }))
  steps.splice(index, 0, { ...draft, title: draft.title.trim(), id: `step_${crypto.randomUUID()}`, no: index + 1, modules: [], mayActivate: [], writes: [] })
  // Insertions at the batch boundary participate in every batch; earlier setup insertions preserve that boundary.
  const episodic = stage.episodic && index + 1 < stage.episodic.resumeStep ? { ...stage.episodic, resumeStep: stage.episodic.resumeStep + 1 } : stage.episodic
  return normalizeScriptStage({ ...stage, ...(episodic ? { episodic } : {}), steps: steps.map((step, position) => ({ ...step, no: position + 1 })) })
}
