import * as uiMessages from '@mina/i18n/messages'
import type { MinaLocale } from '@mina/i18n'

export interface ScriptEpisodePlan {
  episodeCount?: number
  /**
   * Seconds, not minutes: a short-drama episode is often 90 or 210 seconds, and
   * rounding that to whole minutes changes where the AI cuts the episode.
   */
  episodeSeconds: number
}

/** The duration as a person would say it, so the prompt reads naturally. */
const episodeLengthText = (totalSeconds: number, locale: MinaLocale): string => {
  const minutes = Math.floor(totalSeconds / 60)
  const seconds = totalSeconds % 60
  const zh = locale === 'zh-Hans'
  if (minutes === 0) {
    return uiMessages.ui_seconds({ value1: seconds }, { locale: zh ? "zh-Hans" : "en" })
  }
  if (seconds === 0) {
    return uiMessages.ui_minutes({ value1: minutes }, { locale: zh ? "zh-Hans" : "en" })
  }
  return uiMessages.ui_minutes_seconds({ value1: minutes, value2: seconds }, { locale: zh ? "zh-Hans" : "en" })
}

/**
 * The text a stage button sends. These are ordinary user messages, so
 * button actions and typed instructions share the same chain runtime.
 */
export const breakdownPrompt = (locale: MinaLocale): string =>
  uiMessages.ui_materialize_the_selected_normalized_script_batch_as_episodes_using({}, { locale })

const episodePlanInstruction = (plan: ScriptEpisodePlan, locale: MinaLocale): string => {
  const zh = locale === 'zh-Hans'
  const length = episodeLengthText(plan.episodeSeconds, locale)
  if (plan.episodeCount !== undefined) {
    return uiMessages.ui_use_ai_to_plan_around_per_episode_from_story({ value1: length, value2: plan.episodeCount }, { locale: zh ? "zh-Hans" : "en" })
  }
  return uiMessages.ui_use_ai_to_plan_around_per_episode_from_the({ value1: length }, { locale: zh ? "zh-Hans" : "en" })
}

/** Import starts normalization and establishes episode boundaries. */
export const normalizeScriptPrompt = (
  plan: ScriptEpisodePlan,
  locale: MinaLocale,
  startingEpisode = 1,
): string => {
  const planning = episodePlanInstruction(plan, locale)
  return uiMessages.ui_identify_episode_boundaries_in_this_batch_preserve_existing_cuts({ value1: planning, value2: startingEpisode }, { locale })
}

/** Normalize only an appended batch and continue its episode numbering. */
export const appendScriptPrompt = (
  input: { plan: ScriptEpisodePlan; startingEpisode: number },
  locale: MinaLocale,
): string => {
  const planning = episodePlanInstruction(input.plan, locale)
  return uiMessages.ui_this_is_new_material_appended_after_the_existing_script({ value1: planning, value2: input.startingEpisode }, { locale })
}

export const extractAssetsPrompt = (locale: MinaLocale): string =>
  uiMessages.ui_extract_character_scene_and_prop_assets_from_this_episode({}, { locale })

export const storyboardPrompt = (locale: MinaLocale): string =>
  uiMessages.ui_generate_the_storyboard_for_this_episode_s_script({}, { locale })

export const repairStoryboardPrompt = (locale: MinaLocale): string =>
  uiMessages.ui_repair_the_current_storyboard_format_and_return_the_complete({}, { locale })

export const storyboardToVideoPrompt = (locale: MinaLocale): string =>
  uiMessages.ui_compile_the_current_storyboard_into_video_shots({}, { locale })

/**
 * Write one shot, in the place the author put it.
 *
 * The caller also supplies targetIds so the chain enforces this write scope.
 */
export const fillShotPrompt = (
  input: { index: number; instructions: string },
  locale: MinaLocale,
): string =>
  uiMessages.ui_rewrite_the_storyboard_text_for_shot_use_this_episode({ value1: input.index, value2: input.instructions }, { locale })
