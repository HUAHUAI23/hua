export interface TimelinePosition { atBottom: boolean; messageId?: string; laneId?: string; offset: number }
export const timelinePositionKey = (id: string): string => `mina.freeChat.position.${id}`
export const readTimelinePosition = (id: string): TimelinePosition | undefined => {
  try {
    const value = JSON.parse(localStorage.getItem(timelinePositionKey(id)) ?? 'null')
    if (!value || typeof value.atBottom !== 'boolean' || !Number.isFinite(value.offset)) return undefined
    return { atBottom: value.atBottom, offset: value.offset,
      ...(typeof value.messageId === 'string' ? { messageId: value.messageId } : {}),
      ...(typeof value.laneId === 'string' ? { laneId: value.laneId } : {}) }
  } catch { return undefined }
}
