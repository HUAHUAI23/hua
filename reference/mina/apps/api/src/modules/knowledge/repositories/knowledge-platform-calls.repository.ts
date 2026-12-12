import type { KnowledgeModelProfileVersion, KnowledgeModelPurposeSchema } from '@mina/contracts/modules/knowledge'
import type { KnowledgeLease } from './knowledge-jobs.repository'

export type KnowledgeModelPurpose = typeof KnowledgeModelPurposeSchema.options[number]
export type KnowledgeCallResult = { text: string } | { embedding: number[] } | { unusableTextJson: string }
export interface KnowledgeCallReservation {
  requestKey: string
  inputHash: string
  profile: KnowledgeModelProfileVersion
  purpose: KnowledgeModelPurpose
  lease?: KnowledgeLease | undefined
  retrievalId?: string | undefined
  dailyBudgetUsd: number
  jobBudgetUsd: number
}
export interface KnowledgeCallOwner { id: string; token: string }
export type ReservedKnowledgeCall = { kind: 'cached'; result: KnowledgeCallResult } | { kind: 'owner'; owner: KnowledgeCallOwner }
export interface KnowledgeCallReceipt {
  result: KnowledgeCallResult
  inputTokens: number | null
  outputTokens: number | null
  costUsd: number
  usageSource: 'provider' | 'estimate'
  providerRequestId: string | null
}
export interface KnowledgePlatformCallsRepository {
  reserve(input: KnowledgeCallReservation): Promise<ReservedKnowledgeCall>
  dispatch(owner: KnowledgeCallOwner, lease?: KnowledgeLease): Promise<void>
  succeed(owner: KnowledgeCallOwner, receipt: KnowledgeCallReceipt): Promise<void>
  fail(owner: KnowledgeCallOwner, errorCode: string): Promise<void>
  recoverExpired(): Promise<void>
}
