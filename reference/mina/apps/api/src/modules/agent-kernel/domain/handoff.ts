import { transcriptUnits, type SessionItem } from './transcript'
import { messageExcerpt, messageMarker } from './user-message'
import { estimateTokens } from './tokens'

/** Select a complete transcript prefix, retaining a useful recent window and every pending call. */
export const handoffPrefix = (items: readonly SessionItem[], budget: number, hasMore = false): SessionItem[] => {
  const total = items.reduce((sum, item) => sum + item.tokenEstimate, 0)
  if ((!hasMore && total <= budget * 0.8) || items.length < 8) return []
  // A full oldest page is backlog, even when its individual records are short. Retain
  // an overlap for batch boundaries without letting a large model window stall paging.
  let retained = 0, keepFrom = hasMore ? items.length - 6 : items.length
  if (!hasMore) {
    for (let index = items.length - 1; index >= 0; index -= 1) {
      retained += items[index]!.tokenEstimate
      keepFrom = index
      if (retained >= budget * 0.4 && items.length - index >= 6) break
    }
  }
  // A boundary may follow a user/notice or a fully answered assistant tool batch. Never fold
  // the assistant half of a pending/recent batch while leaving its results in the new window.
  const answered = new Set(items.filter(item => item.kind === 'tool_result').map(item => String(item.payload.callId)))
  for (let index = 0; index < keepFrom; index += 1) {
    const item = items[index]!
    if (item.kind !== 'assistant') continue
    const calls = Array.isArray(item.payload.calls) ? item.payload.calls as Array<{ id: string }> : []
    if (calls.some(call => !answered.has(call.id))) { keepFrom = index; break }
    const ids = new Set(calls.map(call => call.id))
    if (items.slice(keepFrom).some(candidate => candidate.kind === 'tool_result' && ids.has(String(candidate.payload.callId)))) {
      keepFrom = index
      break
    }
  }
  // Compact old backlogs incrementally. One request must fit even if a previous deployment
  // accumulated much more history than the current window can hold.
  const prefix: SessionItem[] = []
  let tokens = 0
  for (const unit of transcriptUnits(items.slice(0, keepFrom))) {
    // A book-sized request at the front must not prevent all subsequent compaction.
    const projected = unit.map(item => {
      const text = item.payload.text
      if (item.kind !== 'user' || typeof text !== 'string' || item.tokenEstimate <= budget * 0.25) return item
      const excerpt = messageExcerpt(text, Math.floor(budget * 0.15), messageMarker(item.seq, text.length))
      return { ...item, payload: { ...item.payload, text: excerpt } }
    })
    const cost = estimateTokens(handoffSource(projected))
    if (tokens + cost > budget * 0.5) break
    tokens += cost; prefix.push(...projected)
  }
  return prefix.length >= 2 ? prefix : []
}

/** Visible execution facts only. Output remains a projection, never an authorization source. */
export const handoffSource = (items: readonly SessionItem[]): string => items.map(item => JSON.stringify({
  seq: item.seq, kind: item.kind, ...(item.runId ? { runId: item.runId } : {}), payload: item.payload,
})).join('\n')
