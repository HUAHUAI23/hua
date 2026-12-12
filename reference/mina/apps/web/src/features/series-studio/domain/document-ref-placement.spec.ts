import { describe, expect, test } from 'bun:test'

import { DOCUMENT_REF_NODE_FRAME } from '../../workflow-canvas/domain/canvas-node-types'
import { upsertDocumentRefNode } from './document-ref-placement'

describe('document ref placement', () => {
  test('uses deterministic ids and stable document-type slots', () => {
    const script = upsertDocumentRefNode([], {
      docType: 'episode_script', id: 'doc_script', title: 'Script', version: 1,
    })
    const storyboard = upsertDocumentRefNode([script], {
      docType: 'storyboard', id: 'doc_board', title: 'Storyboard', version: 2,
    })
    expect(script.id).toBe('document_ref_doc_script')
    expect(storyboard.position.x - script.position.x).toBe(DOCUMENT_REF_NODE_FRAME.width + 32)
  })

  test('updates the pointer while preserving the user frame', () => {
    const initial = upsertDocumentRefNode([], {
      docType: 'storyboard', id: 'doc_board', title: 'Old', version: 1,
    })
    initial.position = { x: 900, y: 700 }
    const updated = upsertDocumentRefNode([initial], {
      docType: 'storyboard', id: 'doc_board', title: 'New', version: 3,
    })
    expect(updated.position).toEqual({ x: 900, y: 700 })
    expect(updated.data.nodeType).toBe('document_ref')
    if (updated.data.nodeType === 'document_ref') {
      expect(updated.data.title).toBe('New')
      expect(updated.data.config.version).toBe(3)
    }
  })

  test('reuses the document-type slot when a document is recreated', () => {
    const initial = upsertDocumentRefNode([], {
      docType: 'episode_script',
      id: 'doc_old',
      title: 'Old script',
      version: 2,
    })
    const recreated = upsertDocumentRefNode([initial], {
      docType: 'episode_script',
      id: 'doc_new',
      title: 'Recreated script',
      version: 1,
    })
    expect(recreated.id).toBe(initial.id)
    expect(recreated.position).toEqual(initial.position)
    expect(recreated.data.nodeType).toBe('document_ref')
    if (recreated.data.nodeType === 'document_ref') {
      expect(recreated.data.config.documentId).toBe('doc_new')
      expect(recreated.data.config.version).toBe(1)
    }
  })

})
