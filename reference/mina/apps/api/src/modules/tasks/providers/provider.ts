import type { BillingMetric, NodeExecutionOutput, Task } from '@mina/contracts/modules/tasks'
import type { AiUpstream } from '@mina/contracts/schemas/ai-upstreams'

import type { UpstreamFailureDetail } from '../../../lib/ai/upstream-failure'
import type { TaskRoute } from '../execution-binding'

export interface ProviderUsage {
  amount: number
  metric: BillingMetric
}

export type ProviderStartResult = (
  | {
      actualUsage?: ProviderUsage
      metadata?: Record<string, unknown>
      output: NodeExecutionOutput
      status: 'succeeded'
    }
  | {
      code: string
      message: string
      metadata?: Record<string, unknown>
      providerStatus?: string
      status: 'failed'
      /** The upstream that answered, set by the router so the failure can name it. */
      upstream?: AiUpstream
      /** What a personal connection's upstream said, redacted by the router for its owner. */
      upstreamDetail?: UpstreamFailureDetail
    }
  | {
      message?: string
      metadata?: Record<string, unknown>
      providerStatus?: string
      status: 'cancelled'
    }
  | {
      externalTaskId: string
      metadata?: Record<string, unknown>
      nextPollAfterSeconds?: number
      providerStatus?: string
      status: 'submitted'
    }
) & {
  /** The channel that answered, recorded with the receipt so later calls return to it. */
  route?: TaskRoute
}

export type ProviderPollResult =
  | {
      metadata?: Record<string, unknown>
      nextPollAfterSeconds?: number
      progress?: number
      providerStatus?: string
      status: 'pending'
    }
  | {
      actualUsage?: ProviderUsage
      metadata?: Record<string, unknown>
      output: NodeExecutionOutput
      providerStatus?: string
      status: 'succeeded'
    }
  | {
      code: string
      message: string
      metadata?: Record<string, unknown>
      providerStatus?: string
      status: 'failed'
      /** The upstream that answered, set by the router so the failure can name it. */
      upstream?: AiUpstream
      /** What a personal connection's upstream said, redacted by the router for its owner. */
      upstreamDetail?: UpstreamFailureDetail
    }
  | {
      message?: string
      metadata?: Record<string, unknown>
      providerStatus?: string
      status: 'cancelled'
    }

export interface TaskProvider {
  cancel?(task: Task, control?: TaskProviderControl): Promise<void>
  poll(task: Task, control?: TaskProviderControl): Promise<ProviderPollResult>
  start(task: Task, control?: TaskProviderControl): Promise<ProviderStartResult>
}

export interface TaskProviderControl { signal?: AbortSignal }

/** Only raised before transport invocation; never infer this from a network failure. */
const notSentMessages = {
  PROVIDER_REQUEST_TOO_LARGE: 'Provider request exceeds the maximum allowed size.',
  PROVIDER_NOT_CONFIGURED: 'Provider credentials are not configured.',
  PROVIDER_REQUEST_UNSUPPORTED: 'No connection can send this request: its upstreams do not support what it asks for.',
  MEDIA_REVIEW_NOT_READY: 'A registered medium of this real-person task is not ready; it was not sent with the original.',
  MEDIA_REVIEW_UNAVAILABLE: 'No connection that can see this real-person task\'s registered media is available.',
} as const

export class ProviderRequestNotSentError extends Error {
  constructor(readonly code: keyof typeof notSentMessages) {
    super(notSentMessages[code])
    this.name = 'ProviderRequestNotSentError'
  }
}
