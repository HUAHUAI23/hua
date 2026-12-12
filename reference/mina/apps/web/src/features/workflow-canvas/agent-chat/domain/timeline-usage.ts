import type { AgentRunTimeline } from '../plan/run-timeline-store'

/**
 * What one assistant turn cost, summed over its model steps. The split is reported only when every
 * counted step carried it: a partial sum would misstate the turn.
 */
export const timelineTokenUsage = (timeline: AgentRunTimeline): { total: number; input?: number; output?: number } => {
  const counted = timeline.steps.filter(step => typeof step.data?.totalTokens === 'number')
  const sum = (key: 'totalTokens' | 'inputTokens' | 'outputTokens') => counted.reduce((total, step) => total + (step.data![key] as number), 0)
  const complete = (key: 'inputTokens' | 'outputTokens') => counted.length > 0 && counted.every(step => typeof step.data?.[key] === 'number')
  return { total: sum('totalTokens'), ...(complete('inputTokens') ? { input: sum('inputTokens') } : {}), ...(complete('outputTokens') ? { output: sum('outputTokens') } : {}) }
}
