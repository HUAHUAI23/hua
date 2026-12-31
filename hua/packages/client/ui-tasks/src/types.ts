/** Shared Host/Client types for the `@hua/ui-tasks` task list. */

import type { GenTaskStatus } from '@hua/contracts'
import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { CanvasId, GenTaskId, MediaObjectId, NodeId } from '@hua/ids'

/** Connection billing source displayed on a task row without offering silent switching. */
export type TaskQueueSource = 'byok' | 'cloud'

/** Same-origin media URLs derived on the Host via `ctx.mediaStore.urlFor`. */
export interface TaskQueueMedia {
  readonly id: MediaObjectId
  readonly thumbUrl: string
  readonly fullUrl: string
}

/** Amount shown for one task. Estimates are never presented as charged amounts. */
export interface TaskQueueCost {
  readonly currency: string
  readonly amount: number
  /** True when the provider reported the amount on a successful receipt. */
  readonly actual: boolean
}

/** Safe persistent generation task projection delivered to the Client task queue. */
export interface TaskQueueItem {
  readonly taskId: GenTaskId
  readonly serviceName?: string
  readonly modelName: string | null
  /** Unknown when the model was removed and its key names no media kind. */
  readonly kind?: 'image' | 'video' | 'audio'
  /** Current node title, or null when the node no longer exists or has no title. */
  readonly title: string | null
  /** Current canvas title, or null when the canvas or node was deleted and cannot be located. */
  readonly canvasTitle: string | null
  readonly cost?: TaskQueueCost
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
  /** Conversation whose assistant started the current generation, including a retry of someone else's task. */
  readonly sessionId?: SessionId
  readonly createdAt: number
  readonly updatedAt: number
  readonly settledAt?: number
  readonly media: readonly TaskQueueMedia[]
}

/** Optional list query parameters accepted by `taskQueue.list`. */
export interface TaskQueueListRequest {
  readonly limit?: number
  /** Continue with tasks created before this one. */
  readonly before?: GenTaskId
  readonly statuses?: readonly GenTaskStatus[]
  /** Also return these tasks wherever they fall in the history, so a caller can refresh what it already holds. */
  readonly known?: readonly GenTaskId[]
}

/** One page of tasks. The first page also carries every older task that is unsettled, unconfirmed or not yet retrieved. */
export interface TaskQueuePage {
  readonly items: readonly TaskQueueItem[]
  /** Pass as `before` to read older tasks; absent on the last page. */
  readonly next?: GenTaskId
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
