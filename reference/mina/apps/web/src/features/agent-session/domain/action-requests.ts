import type { AgentDirectAction, AgentExecutionSummary } from '@mina/contracts/modules/agent-kernel'
import type { WorkspaceAction } from './panel-registry'

/** Same identity as the server. Input fields are unordered, arrays are ordered. */
export const canonicalAction = (value: unknown) => JSON.stringify(value, (_, item: unknown) =>
  item && typeof item === 'object' && !Array.isArray(item)
    ? Object.fromEntries(Object.entries(item).sort(([a], [b]) => a < b ? -1 : a > b ? 1 : 0))
    : item) ?? 'null'

export const actionHash = async (args: unknown) => {
  const bytes = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(canonicalAction(args)))
  return [...new Uint8Array(bytes)].map(byte => byte.toString(16).padStart(2, '0')).join('')
}

export const planReference = ({ planId, planHash }: AgentExecutionSummary) => ({ planId, planHash })

/** These panel actions open the same server decision as the model. Only the decision can submit. */
export const requestsGeneration = (tool: string) => tool === 'generate_asset_images' || tool === 'generate_shot_videos'

/** One id per user intent. Only opaque ids and digests survive page reload, never prompts or media. */
export class ActionRequests {
  private readonly ids = new Map<string, string>()
  private readonly pending = new Map<string, Promise<unknown>>()
  constructor(private readonly sessionId: string) {}

  private async key(action: WorkspaceAction) {
    return `mina:request:${this.sessionId}:${action.tool}:${await actionHash(action.args)}`
  }

  async identify(action: WorkspaceAction, plans: readonly AgentExecutionSummary[] = [], fresh = false): Promise<AgentDirectAction> {
    if (action.clientRequestId && !fresh) return { ...action, clientRequestId: action.clientRequestId }
    const key = await this.key(action)
    let prior = this.ids.get(key)
    try { prior ??= sessionStorage.getItem(key) ?? undefined } catch { /* Storage is optional. */ }
    const generation = requestsGeneration(action.tool)
    // Keep the id while a gesture or its receipt is outstanding. A declined,
    // superseded or fully settled batch is not a retry of a new redraw.
    const usable = (plan: AgentExecutionSummary) => !generation ||
      (plan.status === 'proposed' && Boolean(plan.generation)) ||
      (plan.status === 'committed' && (plan.pending > 0 || plan.accepted > plan.settled))
    if (prior && plans.some(plan => plan.clientRequestId === prior && !usable(plan))) prior = undefined
    const matching = !fresh && plans.find(plan => plan.clientRequestId && plan.tool === action.tool && usable(plan) &&
      plan.inputHash === key.slice(-64) && (!prior || plan.clientRequestId === prior))
    const clientRequestId = fresh ? crypto.randomUUID() : prior ?? (matching && matching.clientRequestId || crypto.randomUUID())
    this.ids.set(key, clientRequestId)
    try { sessionStorage.setItem(key, clientRequestId) } catch { /* Use the in-memory entry. */ }
    return { tool: action.tool, args: action.args, clientRequestId,
      ...(matching ? { executionPlan: planReference(matching) } : {}) }
  }

  async finished(request: AgentDirectAction) {
    const key = await this.key(request)
    if (this.ids.get(key) === request.clientRequestId) this.ids.delete(key)
    try { if (sessionStorage.getItem(key) === request.clientRequestId) sessionStorage.removeItem(key) } catch { /* No storage. */ }
  }

  async once<T>(phase: 'quote' | 'submit', request: AgentDirectAction, run: () => Promise<T>): Promise<T> {
    const key = phase + ':' + request.clientRequestId
    const existing = this.pending.get(key)
    if (existing) return existing as Promise<T>
    const result = run()
    this.pending.set(key, result)
    try { return await result } finally { this.pending.delete(key) }
  }
}
