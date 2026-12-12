import type { StoryDocument } from '@mina/contracts/modules/series/story-document'
import type { WorkflowCanvasNode } from '@mina/contracts/modules/canvas'
import { createWorkflowCanvasNode, DOCUMENT_REF_NODE_FRAME, type DocumentRefCanvasNode } from '../../workflow-canvas/domain/canvas-node-types'

export const upsertDocumentRefNode = (
  nodes: readonly WorkflowCanvasNode[],
  document: Pick<StoryDocument, 'id' | 'docType' | 'title' | 'version'>,
): WorkflowCanvasNode => {
  const existing = nodes.find((node) =>
    node.data.nodeType === 'document_ref' && (
      node.data.config.documentId === document.id ||
      node.data.config.docType === document.docType
    ))
  if (existing) {
    const ref = existing as DocumentRefCanvasNode
    return {
      ...ref,
      data: {
        ...ref.data,
        title: document.title,
        config: {
          ...ref.data.config,
          documentId: document.id,
          docType: document.docType,
          version: document.version,
        },
      },
    }
  }
  const node = createWorkflowCanvasNode('document_ref', nodes.length)
  node.id = `document_ref_${document.id}`
  const slot = document.docType === 'storyboard' ? 1 : 0
  node.position = { x: 120 + slot * (DOCUMENT_REF_NODE_FRAME.width + 32), y: 24 }
  node.data = {
    nodeType: 'document_ref',
    title: document.title,
    config: { documentId: document.id, docType: document.docType, version: document.version },
  }
  return node
}
