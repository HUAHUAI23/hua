import { createContext, useContext, useMemo, useRef, useState, type DragEvent, type ReactNode } from 'react'

import { useMoveConversation } from '../../api/use-move-conversation'
import { canMoveConversation, CONVERSATION_DRAG_TYPE, parseConversationDrag, type ConversationDrag } from '../../domain/conversation-transfer'

/**
 * Drag a conversation row onto a project folder to file it there, or onto the history list to take
 * it out. One move runs at a time; the "Move to project" dialog stays the keyboard and touch path.
 */
function useConversationTransferState(projectIds: readonly string[]) {
  const move = useMoveConversation()
  const locked = useRef(false)
  const [dragging, setDragging] = useState<ConversationDrag>()
  const [over, setOver] = useState<string | null>()
  const [movingTo, setMovingTo] = useState<string | null>()
  const [revealedProjectId, setRevealedProjectId] = useState<string>()
  const key = (projectId: string | null) => projectId ?? ''

  const transfer = async (drag: ConversationDrag, projectId: string | null) => {
    if (locked.current || !canMoveConversation(drag, projectId, projectIds)) return
    locked.current = true
    setMovingTo(projectId)
    try {
      await move.mutateAsync({ conversationId: drag.conversationId, projectId })
      if (projectId) setRevealedProjectId(projectId)
    } catch { /* The mutation reports the failure; the row stays where it was. */ }
    finally { locked.current = false; setMovingTo(undefined) }
  }

  return {
    dragging,
    revealedProjectId,
    /** Whether a drop target is highlighted, or receiving a move. */
    active: (projectId: string | null) => (over !== undefined && key(over) === key(projectId)) || (movingTo !== undefined && key(movingTo) === key(projectId)),
    moving: (projectId: string | null) => movingTo !== undefined && key(movingTo) === key(projectId),
    canDrop: (projectId: string | null) => canMoveConversation(dragging, projectId, projectIds),
    sourceProps: (conversationId: string, projectId: string | null) => ({
      draggable: !locked.current,
      onDragStart: (event: DragEvent<HTMLElement>) => {
        if (locked.current) { event.preventDefault(); return }
        const payload = { conversationId, projectId }
        event.dataTransfer.setData(CONVERSATION_DRAG_TYPE, JSON.stringify(payload))
        event.dataTransfer.effectAllowed = 'move'
        setDragging(payload)
      },
      onDragEnd: () => { setDragging(undefined); setOver(undefined) },
    }),
    targetProps: (projectId: string | null) => ({
      onDragOver: (event: DragEvent<HTMLElement>) => {
        if (locked.current || !canMoveConversation(dragging, projectId, projectIds)) return
        event.preventDefault()
        event.dataTransfer.dropEffect = 'move'
        setOver(projectId)
      },
      onDragLeave: (event: DragEvent<HTMLElement>) => {
        if (!(event.relatedTarget instanceof Node) || !event.currentTarget.contains(event.relatedTarget)) setOver(current => current !== undefined && key(current) === key(projectId) ? undefined : current)
      },
      onDrop: (event: DragEvent<HTMLElement>) => {
        const payload = parseConversationDrag(event.dataTransfer.getData(CONVERSATION_DRAG_TYPE))
        if (!payload || !canMoveConversation(payload, projectId, projectIds)) return
        event.preventDefault(); event.stopPropagation()
        setDragging(undefined); setOver(undefined)
        void transfer(payload, projectId)
      },
    }),
  }
}

export type ConversationTransfer = ReturnType<typeof useConversationTransferState>

const TransferContext = createContext<ConversationTransfer | undefined>(undefined)

/** Undefined outside the sidebar: rows elsewhere are plain links. */
export const useConversationTransfer = () => useContext(TransferContext)

export function ConversationTransferProvider({ projectIds, children }: { projectIds: readonly string[]; children: ReactNode }) {
  const ids = useMemo(() => projectIds, [projectIds.join('|')])
  const value = useConversationTransferState(ids)
  return <TransferContext.Provider value={value}>{children}</TransferContext.Provider>
}
