/**
 * The agent session a person left for the canvas or the studio, so those pages can lead back to
 * the conversation instead of to their own lists. Kept for the browser tab only, and dropped as
 * soon as the person browses the workspace on their own.
 */
const KEY = 'mina.agent.returnTo'

interface AgentReturn { sessionId: string; projectId: string; workflowId: string }

export const rememberAgentReturn = (entry: AgentReturn): void => {
  try { sessionStorage.setItem(KEY, JSON.stringify(entry)) } catch { /* without a session store the pages lead back to their own lists */ }
}

export const forgetAgentReturn = (): void => {
  try { sessionStorage.removeItem(KEY) } catch { /* nothing was kept */ }
}

/** The session to return to from a page showing this project or canvas, when it was opened from one. */
export const agentReturnSession = (target: { projectId?: string | undefined; workflowId?: string | undefined }): string | undefined => {
  try {
    const entry = JSON.parse(sessionStorage.getItem(KEY) ?? 'null') as Partial<AgentReturn> | null
    if (!entry || typeof entry.sessionId !== 'string') return undefined
    return (target.workflowId && entry.workflowId === target.workflowId) || (target.projectId && entry.projectId === target.projectId) ? entry.sessionId : undefined
  } catch { return undefined }
}
