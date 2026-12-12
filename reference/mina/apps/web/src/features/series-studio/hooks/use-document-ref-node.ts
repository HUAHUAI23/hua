import { useEffect } from 'react'
import type { StoryDocument } from '@mina/contracts/modules/series/story-document'

import { useCanvasStore } from '../../workflow-canvas/store/canvas-store'
import { useWorkflowCanvasSynced } from '../../workflow-canvas/sync/yjs/use-workflow-canvas-synced'
import { upsertDocumentRefNode } from '../domain/document-ref-placement'

/**
 * Keeps one read-only reference node per document type on the episode
 * canvas. The node is a pointer, not a copy: it carries the document's
 * identity and the card reads the live document, so a canvas read tells
 * you the episode's script and storyboard exist without duplicating
 * them into Yjs.
 */
export const useDocumentRefNode = (
  document: StoryDocument | undefined,
  expectedWorkflowId: string | undefined,
): void => {
  const syncDocumentRefNode = useCanvasStore((state) => state.upsertDocumentRefNode)
  const canvasSynced = useWorkflowCanvasSynced(expectedWorkflowId)

  useEffect(() => {
    if (!document || !canvasSynced) {
      return
    }
    syncDocumentRefNode(upsertDocumentRefNode(useCanvasStore.getState().nodes, document))
  }, [canvasSynced, document, syncDocumentRefNode])
}
