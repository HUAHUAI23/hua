import type { AgentAutonomy, AgentToolPolicy } from '@mina/contracts/modules/agent-kernel'
import type { WebMessages } from '../../../lib/i18n-messages'
import { messageByKey } from './agent-copy'

const labels = (m: WebMessages, items: readonly AgentToolPolicy[]) => items
  .map(row => messageByKey(m, `agent_tool_${row.tool}`))
  .filter(name => !name.startsWith('agent_tool_')).join(' · ')

export const toolUnavailable = (m: WebMessages, policy: readonly AgentToolPolicy[] = []) => {
  const groups = [
    ['compatible', m.agent_policy_disabled], ['compare', m.agent_policy_compare], ['suspended', m.agent_policy_suspended],
  ] as const
  return groups.flatMap(([mode, render]) => {
    const tools = labels(m, policy.filter(row => row.mode === mode))
    return tools ? [render({ tools })] : []
  })
}

/** One server declaration drives both the picker and the current session. */
export const reviewPolicy = (m: WebMessages, level: AgentAutonomy, policy: readonly AgentToolPolicy[] = []) => {
  if (level === 'auto') return ''
  const items = labels(m, policy.filter(row => row.review && (level === 'step' || row.review === 'key') && (!row.mode || row.mode === 'active')))
  return items ? m.agent_policy_reviews({ items }) : ''
}
export const spendPolicy = (m: WebMessages, policy: readonly AgentToolPolicy[] = []) => {
  const items = labels(m, policy.filter(row => row.asksBeforeSpend && (!row.mode || row.mode === 'active')))
  return items ? m.agent_policy_spend({ items }) : ''
}
