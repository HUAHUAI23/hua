import type { TurnEntry } from '../public/ports'
import { messageExcerpt, messageMarker } from './user-message'
import { cutAtBoundary, estimateTokens, projectData, readResultNote } from './tokens'

/**
 * The item log as the model reads it (docs/design/agent-plaza/02 §4, §7). Items are only ever
 * appended, so everything before the newest ones is a stable prefix. When the log outgrows its
 * budget, older tool data is replaced by a stub first (facts can be read again); then
 * a coherent recent window is selected. The newest request stays visible; the durable log
 * remains readable when older messages leave the working context.
 */
export interface SessionItem {
  seq: number
  kind: 'user' | 'assistant' | 'tool_result' | 'notice' | 'summary'
  runId?: string
  payload: Record<string, unknown>
  tokenEstimate: number
}

export interface AssistantPayload {
  text: string
  calls: Array<{ id: string; providerCallId?: string; name: string; args: unknown }>
  offer?: import('../public/runtime-state').StepOffer
  /** How a step that asked for tools wrote them; absent on a step that asked for none. */
  protocol?: 'native' | 'envelope'
  repaired?: boolean
  problem?: string
  /** The reply's opening passage arrived twice in a row and was kept once. */
  repeatCollapsed?: boolean
  /** The reply had no actions block; asked for one in the same step, the model gave these calls or declined. */
  completion?: 'completed' | 'declined'
}
/** Why a call ended in an error, for people: the summary is written for the model, the code is translated for the person. */
export type ToolFailureCode = import('@mina/contracts/modules/agent-kernel').AgentActionFailureCode
export interface ToolResultPayload { callId: string; name: string; status: string; summary: string; code?: ToolFailureCode; data?: unknown; gateId?: string; jobId?: string
  /** The log holds a shortened result; read_result with this call id reads the whole one. */
  full?: { callId: string; characters: number } }
export interface UserPayload { text: string; attachments?: Array<{ handle: string; name: string; kind: string; byteSize?: number }> }
export interface NoticePayload {
  /** Absent on the kernel's own outcome records (a task reported blocked or completed); their facts render instead. */
  text?: string
  type?: string
  reason?: NoticeReason | string
  needs?: string[]
  summary?: string
  unmet?: string[]
  evidence?: string[]
  /** A background job's end: the call whose whole result read_result reads. */
  callId?: string
  /**
   * Why the system wrote it, when that matters later: one of the kernel's own reminders
   * (`idle_with_open_plan` is the in-run one, whatever the plan holds; `no_progress` the one after
   * a task turn), or the person asking the task to continue (`person_resumed`).
   */
}
export type NoticeReason = 'idle_with_open_plan' | 'direct_action' | 'no_progress' | 'person_resumed'

/**
 * What a notice says to the model. A recorded outcome (the task reported blocked or delivered)
 * carries its facts instead of a sentence; it is told from those, never as "undefined".
 */
export const noticeText = (payload: NoticePayload): string => {
  if (typeof payload.text === 'string' && payload.text.trim()) return payload.text
  if (payload.type === 'objective_blocked') return [`You reported the task blocked${typeof payload.reason === 'string' && payload.reason ? `: ${payload.reason}` : '.'}`,
    ...(payload.needs?.length ? [`It needs: ${payload.needs.join('; ')}`] : [])].join('\n')
  if (payload.type === 'objective_completed') return [`You delivered the task${payload.summary ? `: ${payload.summary}` : '.'}`,
    ...(payload.evidence ?? []),
    ...(payload.unmet?.length ? [`Not met: ${payload.unmet.join('; ')}`] : [])].join('\n')
  return payload.type ? `Recorded: ${payload.type}.` : ''
}

export const CONTEXT_TOKEN_BUDGET = 60_000
/** One result's share of the history window. */
const RESULT_SHARE = 0.25
const KEEP_RECENT_TOOL_DATA = 10

const userText = (payload: UserPayload, text = payload.text): string => {
  const files = (payload.attachments ?? []).map(file =>
    `[attached ${file.kind} "${file.name}" handle=${file.handle}${file.byteSize ? ` bytes=${file.byteSize}` : ''}]`)
  return [text, ...files].filter(Boolean).join('\n')
}

// Bound the model view only. The source and attachment handles stay available across retries.
const fitRequest = (item: SessionItem, tokens: number): TurnEntry => {
  const payload = item.payload as unknown as UserPayload
  const marker = messageMarker(item.seq, payload.text.length)
  const view = (keep: number): TurnEntry => ({
    role: 'user', text: userText(payload, messageExcerpt(payload.text, keep, marker)),
  })
  const full = view(payload.text.length)
  if (estimateTokens(full) <= tokens) return full
  if (estimateTokens(view(0)) > tokens) {
    // Very small windows or many attachments. The original history also lists all handles.
    return fitText(userText(payload), tokens, text => ({ role: 'user', text }),
      `\n[read_session_history afterSeq=${item.seq - 1} throughSeq=${item.seq}]`)
  }
  let low = 0, high = Math.min(payload.text.length - 1, Math.ceil(tokens * 3.5))
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (estimateTokens(view(mid)) <= tokens) low = mid
    else high = mid - 1
  }
  return view(low)
}

const clearedData = (callId: string) => `[cleared from this window: read_result callId=${callId} reads it]`

const toolOutput = (payload: ToolResultPayload, withData: boolean): Record<string, unknown> => ({
  status: payload.status, summary: payload.summary, ...(payload.code ? { code: payload.code } : {}),
  ...(payload.jobId ? { jobId: payload.jobId } : {}), ...(payload.gateId ? { gateId: payload.gateId } : {}),
  ...(payload.data !== undefined ? withData ? { data: payload.data } : { data: clearedData(payload.callId) } : {}),
  ...(payload.full ? { note: readResultNote(payload.full.callId, payload.full.characters) } : {}),
})

/**
 * One result takes at most its share of the window. What it cannot show is never dropped silently:
 * the entry says how to read the rest. The shortening is deterministic, so the same item renders
 * the same way from step to step and the cached prefix holds.
 */
const fitOutput = (payload: ToolResultPayload, withData: boolean, resultTokens: number | undefined): Record<string, unknown> => {
  const output = toolOutput(payload, withData)
  const tokens = estimateTokens(output)
  if (!resultTokens || tokens <= resultTokens) return output
  const chars = Math.max(400, Math.floor(JSON.stringify(output).length * resultTokens / tokens))
  const hasData = withData && payload.data !== undefined
  const summary = cutAtBoundary(payload.summary, hasData ? Math.floor(chars * 0.5) : chars)
  const data = hasData ? projectData(payload.data, Math.max(200, chars - summary.length)).value : undefined
  return { ...output, summary: summary.length < payload.summary.length ? `${summary}\n…[${payload.summary.length - summary.length} more characters]` : summary,
    ...(hasData ? { data } : {}), note: readResultNote(payload.callId, payload.full?.characters) }
}

const renderItem = (item: SessionItem, withData: boolean, resultTokens?: number): TurnEntry => {
  if (item.kind === 'user') return { role: 'user', text: userText(item.payload as unknown as UserPayload) }
  if (item.kind === 'assistant') {
    const payload = item.payload as unknown as AssistantPayload
    return { role: 'assistant', text: payload.text, calls: payload.calls.map(({ id, name, args }) => ({ id, name, args })) }
  }
  if (item.kind === 'tool_result') {
    const payload = item.payload as unknown as ToolResultPayload
    return { role: 'tool', results: [{ id: payload.callId, name: payload.name, output: fitOutput(payload, withData, resultTokens) }] }
  }
  if (item.kind === 'notice') {
    const payload = item.payload as unknown as NoticePayload
    const wrap = (text: string): TurnEntry => ({ role: 'context', text: `<notice>\n${text}\n</notice>` })
    const text = noticeText(payload)
    if (!resultTokens) return wrap(text)
    return fitText(text, resultTokens, wrap, payload.callId
      ? `\n${readResultNote(payload.callId)}`
      : `\n[Shortened here. read_session_history afterSeq=${item.seq - 1} throughSeq=${item.seq} reads the whole notice.]`)
  }
  return { role: 'context', text: `<summary>\n${String(item.payload.text ?? '')}\n</summary>` }
}

/** Complete batches include any notices/messages interleaved before the last tool result. */
export const transcriptUnits = (items: readonly SessionItem[]): SessionItem[][] => {
  const owners = new Map<string, number>(), ends = new Map<number, number>(), orphaned = new Set<number>()
  items.forEach((item, index) => {
    if (item.kind === 'assistant') for (const call of (item.payload as unknown as AssistantPayload).calls ?? []) owners.set(call.id, index)
    if (item.kind === 'tool_result') {
      const owner = owners.get(String(item.payload.callId))
      if (owner === undefined) orphaned.add(index)
      else ends.set(owner, index)
    }
  })
  const units: SessionItem[][] = []
  for (let index = 0; index < items.length;) {
    if (orphaned.has(index)) { index += 1; continue }
    const unit: SessionItem[] = []
    let end = ends.get(index) ?? index
    while (index <= end) {
      end = Math.max(end, ends.get(index) ?? index)
      if (!orphaned.has(index)) unit.push(items[index]!)
      index += 1
    }
    units.push(unit)
  }
  return units
}

/** Bound only the working projection. The original text is always kept in the item log. */
const fitText = (text: string, tokens: number, wrap: (text: string) => TurnEntry, note: string): TurnEntry => {
  if (estimateTokens(wrap(text)) <= tokens) return wrap(text)
  let low = 0, high = text.length
  while (low < high) {
    const mid = Math.ceil((low + high) / 2)
    if (estimateTokens(wrap(text.slice(0, mid) + note)) <= tokens) low = mid
    else high = mid - 1
  }
  return wrap(text.slice(0, low) + note)
}

export const renderTranscript = (items: readonly SessionItem[], options: {
  summary?: string | null; budget?: number; reserveTokens?: number; omittedRange?: { from: number; through: number }
  /** Unassessed background results remain visible even outside the recent suffix. */
  priorityNotices?: ReadonlySet<number>
  /** The most one tool result or notice may take of the window; a quarter of the budget by default. */
  resultTokens?: number
} = {}): { entries: TurnEntry[]; omitted: number; cleared: number; shownNotices: number[] } => {
  const historyBudget = Math.max(256, (options.budget ?? CONTEXT_TOKEN_BUDGET) - Math.max(0, options.reserveTokens ?? 0))
  const units = transcriptUnits(items)
  const latestUser = [...items].reverse().find(item => item.kind === 'user')
  // Reserve the read-back notice before picking history, and protect the newest request first.
  const noticeReserve = options.priorityNotices?.size ? 96 : 160
  const selected = new Map<number, TurnEntry>()
  const clearedSeqs = new Set<number>()
  let remaining = historyBudget - noticeReserve
  if (latestUser) {
    const user = fitRequest(latestUser, remaining * 0.5)
    selected.set(latestUser.seq, user)
    remaining -= estimateTokens(user)
  }
  const resultTokens = Math.max(512, Math.floor(options.resultTokens ?? (options.budget ?? CONTEXT_TOKEN_BUDGET) * RESULT_SHARE))
  if (options.priorityNotices?.size) {
    const priority = options.priorityNotices
    const notices = items.filter(item => item.kind === 'notice' && priority.has(item.seq))
    // Keep the same representation as a normal result whenever it fits.
    // Leave room for the summary and the latest exchanges under pressure.
    let allowance = Math.floor(remaining * 0.65)
    for (const [i, notice] of notices.entries()) {
      const share = Math.min(remaining, resultTokens, Math.max(160, Math.floor(allowance / (notices.length - i))))
      if (share < 64) break
      const entry = renderItem(notice, true, share)
      const cost = estimateTokens(entry)
      if (cost > remaining) break
      selected.set(notice.seq, entry)
      remaining -= cost
      allowance -= cost
    }
  }
  const summary = options.summary?.trim()
  const summaryEntry = summary && remaining > 128 ? fitText(summary, Math.min(remaining * 0.5, historyBudget * 0.25),
    text => ({ role: 'context', text: `<summary>\n${text}\n</summary>` }), '\n[Summary shortened for this window; earlier facts remain in read_session_history.]') : null
  if (summaryEntry) remaining -= estimateTokens(summaryEntry)
  const pressure = items.reduce((sum, item) => sum + item.tokenEstimate, 0) > historyBudget * 0.6
  const toolResults = items.filter(item => item.kind === 'tool_result')
  const clearBefore = pressure && toolResults.length > KEEP_RECENT_TOOL_DATA ? toolResults[toolResults.length - KEEP_RECENT_TOOL_DATA]!.seq : -1
  const cost = (entries: Array<{ item: SessionItem; entry: TurnEntry }>) => entries.reduce((sum, { item, entry }) => sum + (selected.has(item.seq) ? 0 : estimateTokens(entry)), 0)
  // Keep a contiguous recent suffix, rather than filling gaps with unrelated small old entries.
  for (const unit of [...units].reverse()) {
    let rendered = unit.map(item => ({ item, entry: selected.get(item.seq) ?? renderItem(item, item.seq >= clearBefore, resultTokens) }))
    if (cost(rendered) > remaining) rendered = unit.map(item => ({ item, entry: selected.get(item.seq) ?? renderItem(item, false, resultTokens) }))
    const needed = cost(rendered)
    if (needed > remaining) break
    remaining -= needed
    for (const { item, entry } of rendered) {
      if (!selected.has(item.seq)) selected.set(item.seq, entry)
      if (item.kind === 'tool_result' && item.payload.data != null && entry.role === 'tool') {
        const output = entry.results[0]!.output as Record<string, unknown>
        if (output.data === clearedData(String(item.payload.callId))) clearedSeqs.add(item.seq)
      }
    }
  }
  const omittedItems = items.filter(item => !selected.has(item.seq))
  const entries: TurnEntry[] = summaryEntry ? [summaryEntry] : []
  const from = Math.min(omittedItems[0]?.seq ?? Infinity, options.omittedRange?.from ?? Infinity)
  const through = Math.max(omittedItems.at(-1)?.seq ?? 0, options.omittedRange?.through ?? 0)
  if (through >= from) entries.push({ role: 'context', text: `<notice>\nSome history is outside this context window (seq ${from}–${through}). Inspect it with read_session_history afterSeq=${Math.max(0, from - 1)} throughSeq=${through}. Current goal, decisions, plan, running jobs and open gates follow in durable state.\n</notice>` })
  for (const item of items) {
    const entry = selected.get(item.seq)
    if (!entry) continue
    if (entry.role === 'tool' && entries.at(-1)?.role === 'tool') (entries.at(-1) as Extract<TurnEntry, { role: 'tool' }>).results.push(...entry.results)
    else entries.push(entry)
  }
  const shownNotices = options.priorityNotices ? [...options.priorityNotices].filter(seq => selected.has(seq)) : []
  return { entries, omitted: omittedItems.length, cleared: clearedSeqs.size, shownNotices }
}

/** Calls of the newest assistant item that have no result yet: a segment died between the two writes. */
export const danglingCalls = (items: readonly SessionItem[]): AssistantPayload['calls'] => {
  const last = [...items].reverse().find(item => item.kind === 'assistant')
  if (!last) return []
  const answered = new Set(items.filter(item => item.kind === 'tool_result' && item.seq > last.seq).map(item => (item.payload as unknown as ToolResultPayload).callId))
  return (last.payload as unknown as AssistantPayload).calls.filter(call => !answered.has(call.id))
}
