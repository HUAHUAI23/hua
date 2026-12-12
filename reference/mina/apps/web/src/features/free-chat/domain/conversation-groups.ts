import type { FreeChatConversationSummary } from '@mina/contracts/modules/free-chat'

export type ConversationGroupKey = 'today' | 'yesterday' | 'week' | 'earlier'

const DAY = 24 * 60 * 60 * 1000

/** Today / yesterday / the last seven days / earlier, by the conversation's last activity. */
export const groupConversations = (items: readonly FreeChatConversationSummary[], now = new Date()) => {
  const startOfToday = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime()
  const groups = new Map<ConversationGroupKey, FreeChatConversationSummary[]>()
  for (const item of items) {
    const at = Date.parse(item.lastMessageAt ?? item.createdAt)
    const key: ConversationGroupKey = at >= startOfToday ? 'today' : at >= startOfToday - DAY ? 'yesterday' : at >= startOfToday - 6 * DAY ? 'week' : 'earlier'
    groups.set(key, [...groups.get(key) ?? [], item])
  }
  return (['today', 'yesterday', 'week', 'earlier'] as const).flatMap(key => groups.get(key)?.length ? [{ key, items: groups.get(key)! }] : [])
}
