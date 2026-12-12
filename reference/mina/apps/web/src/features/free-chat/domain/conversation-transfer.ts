export const CONVERSATION_DRAG_TYPE = 'application/x-mina-free-chat-conversation'

/** What a dragged conversation row carries: which conversation, and the project it is filed in. */
export interface ConversationDrag { conversationId: string; projectId: string | null }

export const parseConversationDrag = (value: string): ConversationDrag | undefined => {
  if (!value || value.length > 2_000) return undefined
  try {
    const parsed: unknown = JSON.parse(value)
    if (!parsed || typeof parsed !== 'object' || !('conversationId' in parsed) || !('projectId' in parsed)) return undefined
    const { conversationId, projectId } = parsed
    if (typeof conversationId !== 'string' || !conversationId) return undefined
    if (projectId !== null && (typeof projectId !== 'string' || !projectId)) return undefined
    return { conversationId, projectId }
  } catch { return undefined }
}

/** A drop moves only to a different place: another project, or out of the current one (`null`). */
export const canMoveConversation = (drag: ConversationDrag | undefined, targetProjectId: string | null, knownProjectIds: readonly string[]): boolean =>
  Boolean(drag) && drag!.projectId !== targetProjectId && (targetProjectId === null || knownProjectIds.includes(targetProjectId))
