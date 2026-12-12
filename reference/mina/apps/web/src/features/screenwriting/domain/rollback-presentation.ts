import * as uiMessages from '@mina/i18n/messages'
import type { ScriptRollbackPreview } from '@mina/contracts/modules/screenwriting'
import { type CheckLocale } from './check-presentation'

const conflictCopy: Record<ScriptRollbackPreview['conflicts'][number]['code'], (locale: CheckLocale) => string> = {
  stage_not_active: (locale) => uiMessages.ui_this_stage_cannot_be_restored_in_its_current_state({}, { locale }),
  checkpoint_not_current: (locale) => uiMessages.ui_this_manuscript_does_not_belong_to_the_selected_stage({}, { locale }),
  document_missing: (locale) => uiMessages.ui_a_required_manuscript_or_historical_version_is_unavailable_choose({}, { locale }),
  external_write: (locale) => uiMessages.ui_another_step_or_stage_subsequently_changed_this_document_review({}, { locale }),
  dependency_changed: (locale) => uiMessages.ui_the_workflow_or_its_source_material_changed_this_manuscript({}, { locale }),
  generation_running: (locale) => uiMessages.ui_a_step_is_still_generating_wait_for_it_to({}, { locale }),
}

export function rollbackConflictText(conflict: ScriptRollbackPreview['conflicts'][number], locale: CheckLocale) {
  if (conflict.code === 'dependency_changed' && conflict.detail === 'upstream_unfinished') {
    return uiMessages.ui_finish_the_earlier_stage_before_restoring_this_manuscript({}, { locale })
  }
  return conflictCopy[conflict.code](locale)
}
