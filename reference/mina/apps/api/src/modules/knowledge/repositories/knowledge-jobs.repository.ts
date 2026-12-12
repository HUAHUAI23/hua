import type { KnowledgeJobKindSchema, KnowledgeJobStateSchema, KnowledgeRetryJob, KnowledgeRetryPreview } from '@mina/contracts/modules/knowledge'
import type { KnowledgeWriteActor } from './knowledge-content.repository'

export type KnowledgeJobKind = typeof KnowledgeJobKindSchema.options[number]
export type KnowledgeJobState = typeof KnowledgeJobStateSchema.options[number]
export interface KnowledgeJob {
  id: string
  kind: KnowledgeJobKind
  targetId: string
  inputSnapshot: unknown
  state: KnowledgeJobState
  attempt: number
  availableAt: string
  createdAt: string
  cancelRequestedAt: string | null
  errorCode: string | null
}
export interface KnowledgeJobItem {
  id: string
  jobId: string
  itemKey: string
  inputHash: string
  state: KnowledgeJobState
  attempt: number
  resultRef: string | null
  callGeneration: number
  errorCode: string | null
}
export interface KnowledgeLease { jobId: string; token: string }
export interface ClaimedKnowledgeJob { job: KnowledgeJob; lease: KnowledgeLease }
export interface EnqueueKnowledgeJob {
  kind: KnowledgeJobKind
  targetId: string
  inputSnapshot: unknown
  idempotencyKey: string
  items: { key: string; inputHash: string }[]
}
export interface KnowledgeJobsRepository {
  enqueue(input: EnqueueKnowledgeJob): Promise<KnowledgeJob>
  get(id: string): Promise<KnowledgeJob | undefined>
  items(id: string): Promise<KnowledgeJobItem[]>
  claim(owner: string, kinds: KnowledgeJobKind[], leaseMs: number): Promise<ClaimedKnowledgeJob | undefined>
  heartbeat(lease: KnowledgeLease, leaseMs: number): Promise<{ valid: boolean; cancelRequested: boolean }>
  startItem(lease: KnowledgeLease, key: string): Promise<KnowledgeJobItem | undefined>
  checkpoint(lease: KnowledgeLease, key: string, resultRef: string): Promise<void>
  failItem(lease: KnowledgeLease, key: string, errorCode: string): Promise<void>
  finish(lease: KnowledgeLease): Promise<KnowledgeJobState>
  fail(lease: KnowledgeLease, errorCode: string, retryDelayMs?: number): Promise<void>
  cancel(id: string): Promise<void>
  retryPreview(id: string): Promise<KnowledgeRetryPreview>
  retry(id: string, confirmation?: KnowledgeRetryJob, actor?: KnowledgeWriteActor): Promise<KnowledgeJob>
}
