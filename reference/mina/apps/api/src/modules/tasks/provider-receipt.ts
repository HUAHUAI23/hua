import type { NodeExecutionOutput } from '@mina/contracts/modules/tasks'
import type { ProviderPollResult, ProviderStartResult } from './providers/provider'

/** A submission identity outlives an execution lease, including cancellation. Never sent to clients. */
export interface TaskProviderReceipt {
  submissionToken: string
  state: 'submitting' | 'unknown' | 'ready'
  /** Raw until successful completion commits; afterwards its output is replaced with media references. */
  result?: ProviderStartResult | Exclude<ProviderPollResult, { status: 'pending' }>
  /** Recovery checkpoints, cleared atomically with successful completion after settlement. */
  finalizedOutput?: NodeExecutionOutput
  processedOutput?: NodeExecutionOutput
}

export type TaskProviderResult = NonNullable<TaskProviderReceipt['result']>
