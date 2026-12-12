import type { AgentAutonomy, AgentSessionStatus, AgentWorkStatus } from '@mina/contracts/modules/agent-kernel'
import { formatNumber, type MinaLocale } from '@mina/i18n'

import type { WebMessages } from '../../../lib/i18n-messages'

/** A message by a key the server named (an agent's title, a starter, an artifact). Unknown keys read as themselves. */
export const messageByKey = (m: WebMessages, key: string): string => {
  const candidate = (m as unknown as Record<string, unknown>)[key]
  return typeof candidate === 'function' ? String((candidate as () => string)()) : key
}

export const autonomyLabel = (m: WebMessages, autonomy: AgentAutonomy): string =>
  autonomy === 'auto' ? m.agent_autonomy_auto() : autonomy === 'step' ? m.agent_autonomy_step() : m.agent_autonomy_checkpoint()

export const autonomyHint = (m: WebMessages, autonomy: AgentAutonomy): string =>
  autonomy === 'auto' ? m.agent_autonomy_auto_hint() : autonomy === 'step' ? m.agent_autonomy_step_hint() : m.agent_autonomy_checkpoint_hint()

export const statusLabel = (m: WebMessages, status: AgentSessionStatus, counts: { openGates: number; activeJobs: number; workStatus?: AgentWorkStatus }): string => {
  if (counts.workStatus === 'paused') return m.agent_status_paused()
  if (counts.workStatus === 'reconciling') return m.agent_status_reconciling()
  if (status === 'running') return m.agent_status_running()
  if (status === 'waiting_user') return m.agent_status_waiting_user({ count: counts.openGates })
  if (status === 'waiting_jobs') return m.agent_status_waiting_jobs({ count: counts.activeJobs })
  if (status === 'paused') return m.agent_status_paused()
  if (status === 'failed' || counts.workStatus === 'failed') return m.agent_status_failed()
  if (counts.workStatus === 'blocked') return m.agent_status_blocked()
  if (counts.workStatus === 'stalled') return m.agent_status_stalled()
  if (counts.workStatus === 'completed') return m.agent_status_done()
  if (counts.workStatus === 'working') return m.agent_status_running()
  return m.agent_status_idle()
}

export const credits = (value: number, locale: MinaLocale): string => formatNumber(value, locale, { maximumFractionDigits: 2 })
