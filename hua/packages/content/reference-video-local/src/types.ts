/** 面板只接收源时间和公开摘要，不传原件路径、附件和内部运行记录。 */
export interface Option { id: string; title: string }

export interface Catalog {
  videos: Option[]
  documents: Option[]
  bindings: { id: string; mediaId: string; documentId: string; durationMs: number }[]
  models: string[]
}

export interface BriefBase {
  rev: number
  candidateId?: string
}

export type BriefEdit = BriefBase & Partial<BriefFields>
export type ReferenceBrief = BriefBase & BriefFields

interface BriefFields {
  focus: ('style' | 'camera' | 'narrative' | 'structure' | 'cast')[]
  replacements: string
  style: string
  structure: string
  narrative: string
  cast: string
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

import type { Branded } from '@deepseek-ai/dsh-brand'
import type { ShotId } from '@hua/contracts'

type DocumentId = Branded<'HuaDocumentId'>
type RefRunId = Branded<'HuaRefRunId'>
interface Fields {
  framing: string
  camera: string
  action: string
  transition: string
  refs: readonly string[]
  imagePrompt?: string | undefined
  videoPrompt: string
}
interface Shot extends Fields {
  shotId: ShotId
  startMs: number
  endMs: number
  frameMs: readonly number[]
  limitations: readonly string[]
}

/** 只有空文档才用成功的分析候选初始化编辑器。 */
export interface EditorDraft {
  documentId: DocumentId
  version: number
  shots: readonly Shot[]
  source: 'document' | 'candidate'
  runId?: RefRunId
}

export type PanelEdit =
  | { kind: 'adopt'; runId: RefRunId; shotId: ShotId }
  | { kind: 'update'; shotId: ShotId; fields: Partial<Fields> }
  | { kind: 'split'; shotId: ShotId; atMs: number }
  | { kind: 'merge'; left: ShotId; right: ShotId }
export interface Comparison {
  changes: readonly { shotId: ShotId; before?: Shot; after?: Shot }[]
  shots: readonly Shot[]
}
