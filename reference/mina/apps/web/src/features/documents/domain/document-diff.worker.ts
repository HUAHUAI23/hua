/// <reference lib="webworker" />

import { computeDocumentDiffLocally, type ComputeDocumentDiffInput } from './document-diff-client'

self.onmessage = (event: MessageEvent<{ id: string; input: ComputeDocumentDiffInput }>) => {
  const { id, input } = event.data
  self.postMessage({ id, result: computeDocumentDiffLocally(input) })
}

export {}
