import { create } from 'zustand'

export interface DocumentReviewTarget {
  documentId: string
  batchId?: string
  fromVersion?: number
  toVersion?: number
  view?: 'changes' | 'history' | 'document'
  hunkId?: string
  proposalId?: string
}

interface DocumentReviewState {
  target: DocumentReviewTarget | undefined
  close(): void
  open(target: DocumentReviewTarget): void
}

/** Cross-surface deep link used by chat artifact cards and document headers. */
export const useDocumentReviewStore = create<DocumentReviewState>((set) => ({
  target: undefined,
  close: () => set({ target: undefined }),
  open: (target) => set({ target }),
}))
