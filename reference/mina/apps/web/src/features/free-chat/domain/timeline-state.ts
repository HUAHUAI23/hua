import type { ChatMessage } from '@mina/contracts/modules/chat'

export type LaneTimelineViews = Record<string, { open: boolean; seenAnswer?: string }>
export const timelineStorageKey = (conversationId: string): string => `mina.freeChat.timeline.${conversationId}`

export const parseTimelineViews = (raw: string | null): LaneTimelineViews => {
  try {
    const value: unknown = JSON.parse(raw ?? '{}')
    if (!value || typeof value !== 'object' || Array.isArray(value)) return {}
    return Object.fromEntries(Object.entries(value).slice(0, 1000).flatMap(([id, view]) =>
      view && typeof view === 'object' && 'open' in view && typeof view.open === 'boolean'
        ? [[id, { open: view.open, ...('seenAnswer' in view && typeof view.seenAnswer === 'string' ? { seenAnswer: view.seenAnswer } : {}) }]] : []))
  } catch { return {} }
}

/** Stable lane ids survive prepending pages, repeated lane segments and model changes. */
export const laneIsOpen = (views: LaneTimelineViews, laneId: string, activeLaneId?: string, filteredLaneId?: string): boolean =>
  views[laneId]?.open ?? (laneId === activeLaneId || laneId === filteredLaneId)

export const answerStamp = (message: ChatMessage | undefined): string => message
  ? `${message.id}:${message.versions?.selected ?? 1}:${message.status}` : ''
