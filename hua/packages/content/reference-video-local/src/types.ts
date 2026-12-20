/** 面板只接收源时间和公开摘要，不传原件路径、附件和内部运行记录。 */
export interface Option { id: string; title: string }

export interface Catalog {
  videos: Option[]
  documents: Option[]
  bindings: { id: string; mediaId: string; documentId: string; durationMs: number }[]
  models: string[]
}

export interface Snapshot {
  unreadableDraft?: boolean
  shots: { id: string; startMs: number; endMs: number; action: string }[]
  limitations: readonly string[]
  run?: {
    id: string
    seq: number
    state: 'queued' | 'running' | 'cancelling' | 'succeeded' | 'failed' | 'interrupted' | 'cancelled'
    done: number
    total: number
    error?: string
    unknownSpend: boolean
  }
}

export interface Selection {
  sampleId: string
  times: number[]
  limitations: readonly string[]
}

export interface Proposal {
  referenceId: string
  sampleId: string
  model: string
}

export interface Offer {
  fingerprint: string
  source: string
  summary: string
  frameCount: number
  amount: number
  currency: string
}
