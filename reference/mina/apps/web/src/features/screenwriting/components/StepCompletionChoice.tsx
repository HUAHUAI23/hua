import type { PlaybookStep } from '@mina/contracts/modules/screenwriting'

import { useMessages } from '../../../app/i18n-provider'
import { fieldLabelClassName } from './method-editor-ui'
import { SegmentedChoice } from './SegmentedChoice'

/** What happens when a step finishes: wait for the author, or adopt it and run the next step on the server. */
export function StepCompletionChoice({ final, onChange, value }: {
  final: boolean
  onChange(value: PlaybookStep['checkpoint']): void
  value: PlaybookStep['checkpoint']
}) {
  const m = useMessages()
  // The stage result always waits for the author; the locked choice says so on hover.
  return <div className="grid content-start gap-1.5" title={final ? m.script_authoring_stage_results_always_need_your_confirmation() : undefined}>
    <span className={fieldLabelClassName}>{m.script_step_after_completion()}</span>
    <SegmentedChoice ariaLabel={m.script_step_after_completion()} disabled={final} value={final ? 'required' : value} onChange={onChange}
      options={[
        { value: 'required', label: m.script_step_wait_for_me(), title: m.script_authoring_revise_or_undo_selected_changes_before_continuing() },
        { value: 'auto_if_ready', label: m.script_step_continue_automatically(), title: m.script_authoring_continue_automatically_when_the_step_is_ready() },
      ]} />
  </div>
}
