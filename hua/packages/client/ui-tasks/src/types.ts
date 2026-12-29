/** Shared Host/Client types for `@hua/ui-tasks` bottom task bar and queue drawer. */

import type { GenTaskStatus } from '@hua/contracts'
import type { CanvasId, GenTaskId, MediaObjectId, NodeId } from '@hua/ids'

/** Connection billing source displayed on a task row without offering silent switching. */
export type TaskQueueSource = 'byok' | 'cloud'

/** Same-origin media URLs derived on the Host via `ctx.mediaStore.urlFor`. */
export interface TaskQueueMedia {
  readonly id: MediaObjectId
  readonly thumbUrl: string
  readonly fullUrl: string
}

/** Safe persistent generation task projection delivered to the Client task queue. */
export interface TaskQueueItem {
  readonly taskId: GenTaskId
  readonly modelName: string | null
  readonly status: GenTaskStatus
  readonly statusVersion: number
  readonly attempt: number
  readonly progress?: number
  readonly cloudDisplay?: import('@hua/gen-tasks').CloudTaskDisplay
  readonly modelDisplay?: import('@hua/gen-tasks').ModelTaskDisplay
  readonly errorCode?: string
  readonly errorDetail?: string
  readonly source: TaskQueueSource
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  readonly initiatorAuthor: 'person' | 'agent'
  readonly createdAt: number
  readonly updatedAt: number
  readonly settledAt?: number
  readonly media: readonly TaskQueueMedia[]
}

/** Optional list query parameters accepted by `taskQueue.list`. */
export interface TaskQueueListRequest {
  readonly limit?: number
  readonly statuses?: readonly GenTaskStatus[]
}

/** Task identifier payload accepted by `taskQueue.cancel`. */
export interface TaskQueueActionTarget {
  readonly taskId: GenTaskId
}

/** Retry payload accepted by `taskQueue.retry`; `unknown` tasks require explicit confirmation. */
export interface TaskQueueRetryTarget extends TaskQueueActionTarget {
  readonly downloadOnly?: boolean
  readonly confirmUnknown?: boolean
}

/** Real-time Host task lifecycle event pushed over `taskQueue.watch`. */
export interface TaskQueueEvent {
  readonly kind: 'updated' | 'settled'
  readonly task: TaskQueueItem
  readonly previousStatus?: GenTaskStatus
}
