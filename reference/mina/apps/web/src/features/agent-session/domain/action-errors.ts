import type { AgentActionFailureCode } from '@mina/contracts/modules/agent-kernel'

import type { WebMessages } from '../../../lib/i18n-messages'

/**
 * What the person reads when a direct action did not run or failed. The server's summary is
 * written for the model (English, technical); the person gets the translated reason for its code,
 * or a plain "try again" when there is none.
 */
export const actionFailureMessage = (m: WebMessages, code: AgentActionFailureCode | undefined): string => {
  switch (code) {
    case 'control_changed': return m.agent_action_error_control_changed()
    case 'objective_changed': return m.agent_action_error_objective_changed()
    case 'already_running': return m.agent_action_error_already_running()
    case 'unknown_tool': return m.agent_action_error_unknown_tool()
    case 'invalid_arguments': return m.agent_action_error_invalid_arguments()
    case 'paused': return m.agent_action_error_paused()
    case 'prerequisite_missing': return m.agent_action_error_prerequisite_missing()
    case 'review_required': return m.agent_action_error_review_required()
    case 'busy': return m.agent_action_error_busy()
    case 'estimate_failed': return m.agent_action_error_estimate_failed()
    case 'budget_exceeded': return m.agent_action_error_budget_exceeded()
    case 'tool_rejected': return m.agent_action_error_tool_rejected()
    case 'tool_failed': return m.agent_action_error_tool_failed()
    case 'execution_unavailable': return m.api_error_agent_execution_unavailable()
    case 'plan_required': return m.api_error_agent_plan_required()
    case 'plan_expired': return m.api_error_agent_plan_expired()
    case 'plan_changed': return m.api_error_agent_plan_changed()
    case 'price_unavailable': return m.api_error_agent_price_unavailable()
    case 'request_conflict': return m.api_error_agent_request_conflict()
    case 'receipt_pending': return m.api_error_agent_receipt_pending()
    case 'nothing_to_do': return m.agent_action_error_nothing_to_do()
    default: return m.agent_action_failed()
  }
}

/** A direct action's result as the person sees it: an error's summary is replaced by its translated reason. */
export const forPerson = <Result extends { status: string; summary: string; code?: AgentActionFailureCode | undefined }>(m: WebMessages, result: Result): Result =>
  result.status === 'error' ? { ...result, summary: actionFailureMessage(m, result.code) } : result

/** A refusal from an estimate, translated the same way. */
export const refusalForPerson = <Estimate extends { refusal?: string | undefined; refusalCode?: AgentActionFailureCode | undefined }>(m: WebMessages, estimate: Estimate): Estimate =>
  estimate.refusal ? { ...estimate, refusal: actionFailureMessage(m, estimate.refusalCode) } : estimate
