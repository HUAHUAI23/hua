/** Binds a scoped workbench conversation to document-refresh events. */
import { useCallback, useMemo, useRef } from 'react'
import { useQueryClient, type QueryKey } from '@tanstack/react-query'
import type { ChatDocumentUpdatedEvent, ChatThreadPurpose } from '@mina/contracts/modules/chat'

import { useAgentChatEvents } from '../../workflow-canvas/agent-chat/api/use-agent-chat-events'
import { useAgentChatThread } from '../../workflow-canvas/agent-chat/api/use-agent-chat-thread'
import type { ChatThreadScope } from '../../workflow-canvas/agent-chat/api/chat-keys'
import { studioKeys } from '../api/studio-keys'

export interface StudioThreadScope {
  projectId?: string
  purpose: ChatThreadPurpose
  workflowId?: string
}

/**
 * The stage conversation: the same chat thread machinery the canvas
 * panel uses, bound to a workbench stage instead of a canvas. Sending
 * from here and sending from the canvas panel are the same operation
 * against the same thread — that is what keeps one AI path.
 */
export const useStudioThread = (scope: StudioThreadScope, enabled = true) => {
  const queryClient = useQueryClient()
  const threadScope = useMemo<ChatThreadScope>(() => ({
    ...(scope.projectId ? { projectId: scope.projectId } : {}),
    purpose: scope.purpose,
    ...(scope.workflowId ? { workflowId: scope.workflowId } : {}),
  }), [scope.projectId, scope.purpose, scope.workflowId])
  const controller = useAgentChatThread(threadScope, enabled)
  // Replays and reconnects can repeat an announcement; one version refreshes once.
  const seenVersions = useRef(new Map<string, number>())
  const onDocumentUpdated = useCallback((event: ChatDocumentUpdatedEvent) => {
    if (!scope.projectId) {
      return
    }
    if ((seenVersions.current.get(event.documentId) ?? 0) >= event.version) return
    seenVersions.current.set(event.documentId, event.version)
    for (const queryKey of studioDocumentRefreshKeys(scope.projectId, event)) void queryClient.invalidateQueries({ queryKey })
    // Everything read about this document (its reference node, proposals, versions) except cached per-version bodies.
    void queryClient.invalidateQueries({ queryKey: studioKeys.document(event.documentId), predicate: query => query.queryKey[3] !== 'body' })
  }, [queryClient, scope.projectId])
  useAgentChatEvents(enabled ? controller.activeThread?.id : undefined, { onDocumentUpdated })
  return controller
}

/**
 * What one landed document version can have changed: its own slot and
 * history, plus the rows that summarize it. Never the whole workbench, and
 * never the bodies of other documents.
 */
export const studioDocumentRefreshKeys = (projectId: string, event: Pick<ChatDocumentUpdatedEvent, 'docType' | 'documentId' | 'episodeId'>): QueryKey[] => {
  const assetScope = { id: projectId, type: 'project' as const }
  // Bodies are cached per version and stay valid; history, revisions and proposals of this document refresh.
  const keys: QueryKey[] = [studioKeys.documents(assetScope, event.docType, event.episodeId), studioKeys.revisions(event.documentId), studioKeys.history(event.documentId)]
  // The master projection is rebuilt from batch documents (ScriptBatchesService.rebuildMasterProjection); a split may add episodes.
  if (event.docType === 'script_batch') keys.push(studioKeys.scriptBatches(projectId), studioKeys.documents(assetScope, 'master_script'), studioKeys.episodes(projectId))
  if (event.docType === 'episode_script' || event.docType === 'storyboard') keys.push(studioKeys.episodes(projectId))
  return keys
}
