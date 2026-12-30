import type { SessionItem } from './transcript'
import type { AssistantPayload, ToolResultPayload } from './transcript'

const OMIT = new Set(['callId', 'providerCallId', 'jobId', 'gateId', 'timestamp', 'createdAt', 'updatedAt', 'observedAt', 'elapsedMs'])
const canonical = (value: unknown): string => {
  if (Array.isArray(value)) return `[${value.map(canonical).join(',')}]`
  if (value && typeof value === 'object') {
    const record = value as Record<string, unknown>
    return `{${Object.keys(record).filter(key => !OMIT.has(key)).sort().map(key => `${JSON.stringify(key)}:${canonical(record[key])}`).join(',')}}`
  }
  return JSON.stringify(value) ?? 'null'
}

const resultKey = (name: string, args: unknown, payload: ToolResultPayload, scope?: string): string => {
  const input = args && typeof args === 'object' && !Array.isArray(args)
    ? Object.fromEntries(Object.entries(args).filter(([key]) => key !== 'basis')) : args
  // Archived error rows before stable result codes have only a description of the failure.
  const evidence = { status: payload.status, code: payload.code, data: payload.data,
    ...(payload.status === 'error' && !payload.code && !payload.data ? { legacyReason: payload.summary } : {}) }
  return canonical([scope, name, input, evidence])
}

/**
 * Tools that only record the model's own bookkeeping. Rewriting the plan or the brief changes
 * nothing in the work, so it never counts as progress: otherwise a model could keep a task alive
 * forever by ticking plan items without doing them.
 */
const BOOKKEEPING_TOOLS = new Set(['update_plan', 'set_brief'])

/**
 * Whether a reasoning segment moved the task forward. Either counts:
 * - the workspace's own facts changed during the segment (`factsChanged`, from the capability
 *   packs' fingerprints): the work itself moved, whatever the tool results looked like;
 * - a concrete tool result that is new — evidence only once per distinct input/result pair.
 *   Re-reading the same material, repeating an idempotent no-op, or retrying the same failure
 *   must not keep a delegated task alive; a changed result remains new evidence.
 * Text alone never counts, including a reply to the person: "I will continue" after the task
 * message is exactly the stall this guards against. A model that needs the person uses ask_user.
 */
export const turnHasNewEvidence = (items: readonly SessionItem[], runId: string, options: { factsChanged?: boolean } = {}): boolean => {
  if (options.factsChanged) return true
  const callById = new Map<string, { name: string; args: unknown; scope?: string }>()
  const prior = new Set<string>()

  for (const item of items) {
    if (item.kind === 'assistant') {
      const { offer, calls } = item.payload as unknown as AssistantPayload
      for (const call of calls ?? []) {
        callById.set(call.id, { name: call.name, args: call.args,
          ...(offer?.objectiveId ? { scope: `${offer.objectiveId}:${offer.objectiveRevision}` } : {}) })
      }
      continue
    }
    // A new, specific failure is useful evidence: it can tell the model what approach is
    // invalid. Repeating that same failure is not progress. Waiting/unknown outcomes remain
    // neutral because they do not establish a new fact about the workspace.
    if (item.kind !== 'tool_result') continue
    const payload = item.payload as unknown as ToolResultPayload
    if (!['ok', 'error'].includes(payload.status)) continue
    const call = callById.get(payload.callId)
    const name = payload.name || call?.name || 'unknown_tool'
    if (BOOKKEEPING_TOOLS.has(name)) continue
    const key = resultKey(name, call?.args, payload, call?.scope)
    if (item.runId === runId && !prior.has(key)) return true
    prior.add(key)
  }
  return false
}

/** What the model last actually did, counted from the log alone (never from what replies say). */
export interface ActionHistory {
  /** The newest step that called tools: each call's tool and the status of its result. */
  lastCalls?: Array<{ name: string; status: string }>
  /** Replies after that step (or in the whole visible log, without one) that called no tool. */
  repliesWithoutCalls: number
}

export const actionHistory = (items: readonly SessionItem[]): ActionHistory => {
  let repliesWithoutCalls = 0
  for (let index = items.length - 1; index >= 0; index -= 1) {
    const item = items[index]!
    if (item.kind !== 'assistant') continue
    const calls = (item.payload as unknown as AssistantPayload).calls ?? []
    if (!calls.length) { repliesWithoutCalls += 1; continue }
    const statuses = new Map<string, string>()
    for (const later of items.slice(index + 1)) {
      if (later.kind !== 'tool_result') continue
      const payload = later.payload as unknown as ToolResultPayload
      statuses.set(payload.callId, payload.status)
    }
    return { lastCalls: calls.map(call => ({ name: call.name, status: statuses.get(call.id) ?? 'no result' })), repliesWithoutCalls }
  }
  return { repliesWithoutCalls }
}
