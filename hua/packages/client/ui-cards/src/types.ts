import type { GenTaskStatus } from '@hua/contracts'
import type { CanvasId, GenTaskId, MediaObjectId, NodeId } from '@hua/ids'

/** Billing source shown on generation task cards. */
export type CardTaskSource = 'byok' | 'cloud'

/** Target identifying a persisted generation task owned by a canvas node. */
export interface CardTaskTarget {
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  readonly taskId: GenTaskId
}

/** Retry request for a failed or user-confirmed unknown generation task. */
export interface CardTaskRetryTarget extends CardTaskTarget {
  readonly confirmUnknown?: boolean
}

/** Same-origin media URLs derived on the Host via mediaStore.urlFor. */
export interface CardTaskMedia {
  readonly id: MediaObjectId
  readonly thumbUrl: string
  readonly fullUrl: string
}

/** Safe persistent task projection delivered to the Client card. */
export interface CardTaskSnapshot {
  readonly taskId: GenTaskId
  readonly status: GenTaskStatus
  readonly statusVersion: number
  readonly errorCode?: string
  readonly source?: CardTaskSource
  readonly media: readonly CardTaskMedia[]
}
