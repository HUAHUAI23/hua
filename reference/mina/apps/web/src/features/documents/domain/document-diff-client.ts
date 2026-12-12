import { computeDocumentDiff } from '@mina/contracts/modules/diff/document'
import { computeStoryDocumentDiff } from '@mina/contracts/modules/series/document-diff'
import type { DocumentDiff } from '@mina/contracts/modules/diff/document'
import type { StoryDocumentFormat } from '@mina/contracts/modules/series/story-document'

export interface ComputeDocumentDiffInput {
  after: string
  before: string
  /** Given, the diff gains `semantic` labels for that format's landmarks. */
  format?: StoryDocumentFormat
  fromVersion: number
  timeoutMs?: number
  toVersion: number
}

export const computeDocumentDiffLocally = ({ format, ...input }: ComputeDocumentDiffInput): DocumentDiff =>
  format ? computeStoryDocumentDiff({ ...input, format }) : computeDocumentDiff(input)

/**
 * Keeps large source diffs off React's render thread. Tests/SSR use the
 * deterministic shared implementation directly because Worker is absent.
 */
export const computeDocumentDiffClient = (input: ComputeDocumentDiffInput): Promise<DocumentDiff> => {
  if (typeof Worker === 'undefined' || typeof window === 'undefined') {
    return Promise.resolve(computeDocumentDiffLocally(input))
  }
  return new Promise((resolve, reject) => {
    const worker = new Worker(new URL('./document-diff.worker.ts', import.meta.url), { type: 'module' })
    const id = crypto.randomUUID()
    const timer = window.setTimeout(() => {
      worker.terminate()
      reject(new Error('Document diff worker timed out.'))
    }, 2_000)
    worker.onmessage = (event: MessageEvent<{ id: string; result: DocumentDiff }>) => {
      if (event.data.id !== id) return
      window.clearTimeout(timer)
      worker.terminate()
      resolve(event.data.result)
    }
    worker.onerror = (event) => {
      window.clearTimeout(timer)
      worker.terminate()
      reject(event.error ?? new Error(event.message))
    }
    worker.postMessage({ id, input })
  })
}
