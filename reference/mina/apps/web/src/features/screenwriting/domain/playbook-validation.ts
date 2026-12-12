import { normalizeLocale, minaBaseLocale } from '@mina/i18n'
import { bindMessages } from '../../../lib/i18n-messages'

/**
 * Issue codes come from the shared workflow validation as
 * `code:stage:step:detail`. Structural issues block a save; readiness issues
 * (a reference that moved, an on-demand module without conditions) only hold
 * back running the step they belong to.
 */
export function playbookIssueLabel(issue: string, locale: string, moduleName?: (key: string) => string | undefined): string {
  const [code, stage = '', step = '', detail = ''] = issue.split(':'), m = bindMessages(normalizeLocale(locale) ?? minaBaseLocale)
  if (code === 'context_source_missing') return m.script_authoring_a_context_source_for_stage_step_was({ stage: stage, step: step })
  if (code === 'context_source_must_precede_step') return m.script_authoring_stage_step_can_only_reference_earlier_confirmed({ stage: stage, step: step })
  if (code === 'on_demand_condition_missing') return m.script_playbook_issue_condition_missing({ step: step, module: moduleName?.(detail) ?? detail })
  if (code === 'unknown_module') return m.script_playbook_issue_module_missing({ step: step })
  return issue
}

/** The issues that belong to one step of one stage. */
export const stepIssues = (issues: readonly string[], stage: number, step: number): string[] =>
  issues.filter(issue => { const [, issueStage, issueStep] = issue.split(':'); return issueStage === String(stage) && issueStep === String(step) })
