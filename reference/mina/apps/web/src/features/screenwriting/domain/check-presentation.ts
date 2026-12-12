import * as uiMessages from '@mina/i18n/messages'
export type CheckLocale = 'en' | 'zh-Hans'
export const checkDocumentLabel = (docType: string, locale: CheckLocale) => {
  const labels: Record<string, (locale: CheckLocale) => string> = { synopsis_package: (locale) => uiMessages.home_preview_script_step_synopsis({}, { locale }), outline_package: (locale) => uiMessages.home_preview_script_step_outline({}, { locale }),
    story_bible: (locale) => uiMessages.home_preview_script_doc_bible({}, { locale }), episode_plan: (locale) => uiMessages.ui_episode_allocation({}, { locale }), episode_beatsheet: (locale) => uiMessages.ui_episode_beatsheet({}, { locale }),
    episode_continuity: (locale) => uiMessages.ui_actual_episode_state({}, { locale }), episode_screenplay: (locale) => uiMessages.ui_screenplay({}, { locale }),
    episode_execution_plan: (locale) => uiMessages.ui_episode_execution_plan({}, { locale }), character_execution_plan: (locale) => uiMessages.ui_character_execution_plan({}, { locale }), visual_plan: (locale) => uiMessages.ui_visual_plan({}, { locale }) }
  const pair = labels[docType]
  return pair ? pair(locale) : docType
}
export const checkPauseExplanation = (reason: string | undefined, locale: CheckLocale) => {
  const messages: Record<string, (locale: CheckLocale) => string> = {
    human_checkpoint: (locale) => uiMessages.ui_the_draft_is_ready_for_your_review({}, { locale }),
    required_validation: (locale) => uiMessages.ui_complete_and_save_the_document_for_this_step({}, { locale }),
    runtime_error: (locale) => uiMessages.ui_generation_was_interrupted_existing_drafts_are_retained_you_can({}, { locale }),
    dependency_changed: (locale) => uiMessages.ui_an_input_version_changed_refresh_and_review_the_current({}, { locale }),
  }
  return reason && messages[reason] ? messages[reason](locale) : ''
}
