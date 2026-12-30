import type { MinaDbTransaction } from '../../../db/client'
import type { ToolContext } from './capability'

/** External work is independent of whether a tool reads, drafts, or spends. */
export type ToolExecution =
  | { kind: 'local' }
  | { kind: 'external'; version: number; plan: 'required' | 'none'; query: 'receipt' | 'none'
      cancellable: boolean; targets: readonly string[]; observations?: readonly string[] }

/** Terms are persisted. Candidates, including transaction callbacks, never are. */
export interface ExecutionCharge {
  label?: string
  key: string
  pricing: 'platform' | 'byok' | 'free'
  credits: number
  /** Stable identity of the model, payer and unit selection, excluding the rate. */
  usageHash: string
  units?: Array<{ label: string; count: number }>
}

export interface ExecutionTarget {
  key: string
  label: string
  automatic: boolean
  dependsOn: string[]
  /** Input and dependency identities, independent of price and layout. */
  semanticHash: string
  /** Opaque references from which the pack can rebuild this exact candidate. */
  selection: Record<string, unknown>
  charges: ExecutionCharge[]
}

export interface Admission {
  kind: string
  refId: string
  /** Delivery is best effort. The durable run can also be picked up by its maintenance worker. */
  publish?(): Promise<void>
}

export interface PreparedTarget {
  terms: ExecutionTarget
  skip?: 'already_satisfied' | 'already_running' | 'unavailable'
  /** A short, local write under the kernel's session lock. No external work is allowed here. */
  accept?(tx: MinaDbTransaction, key: string): Promise<Admission>
}

export interface ExecutionCandidate {
  title: string
  summary: string
  targets: PreparedTarget[]
  /** Rebuild an atomic group when another request just admitted a subset of its nodes. */
  withoutRunning?(keys: readonly string[]): Promise<ExecutionCandidate>
  timeoutMs: number
}

export interface PlannedExecution<Args> {
  /** Restrict subsequent preparation to the stored identities, never evaluate the selector again. */
  prepare(context: ToolContext, args: Args, fixed?: readonly ExecutionTarget[]): Promise<ExecutionCandidate>
  /** An absent receipt means the charge is still unknown. Never infer a price from job success. */
  receipt(context: ToolContext, target: { kind: string; refId: string }): Promise<{ spent: number; evidence: unknown } | undefined>
}

export type ExecutionIssue = 'execution_unavailable' | 'plan_required' | 'plan_expired' | 'plan_changed' | 'price_unavailable'
  | 'request_conflict' | 'control_changed' | 'paused' | 'receipt_pending' | 'busy' | 'already_running' | 'nothing_to_do' | 'budget_exceeded'

export class ExecutionRefusal extends Error {
  constructor(readonly code: ExecutionIssue, message: string) { super(message) }
}
