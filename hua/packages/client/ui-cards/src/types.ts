import type { GenTaskStatus } from '@hua/contracts'
import type { DocumentId, DocumentKind, DocumentScope } from '@hua/documents'
import type { CanvasId, GenTaskId, MediaObjectId, NodeId } from '@hua/ids'
import type { AssetId, AssetScope, AssetType } from '@hua/story-assets/types'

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

/** Lookup request identifying a story asset referenced by a tool card. */
export interface CardAssetTarget {
  readonly ref: string
  readonly mediaId?: MediaObjectId
}

/** Live story asset summary and optional thumbnail URLs derived on the Host. */
export interface CardAssetSnapshot {
  readonly assetId: AssetId
  readonly scope: AssetScope
  readonly ref: string
  readonly name: string
  readonly type: AssetType
  readonly media?: CardTaskMedia
}

/** Live document metadata summary derived on the Host without transferring body text. */
export interface CardDocumentSnapshot {
  readonly documentId: DocumentId
  readonly scope: DocumentScope
  readonly kind: DocumentKind
  readonly title: string
  readonly currentVersion: number
}

/** Verified destination emitted when opening a story asset from a tool card. */
export interface AssetNavigateTarget {
  readonly assetId: AssetId
  readonly scope: AssetScope
  readonly ref: string
}

/** Verified destination emitted when opening a document in the editor from a tool card. */
export interface DocumentNavigateTarget {
  readonly documentId: DocumentId
  readonly scope: DocumentScope
  readonly version?: number
}

/** Target identifying an active pending spend approval call on the Host. */
export interface CardApprovalTarget {
  readonly sessionId: string
  readonly callId: string
  readonly toolName: string
}

/** Session-scoped spend approval grant or lease release bound to the active responder. */
export interface CardApprovalGrantTarget extends CardApprovalTarget {
  readonly responderToken: string
}

/** Status reconciliation target, optionally invalidating a timed-out in-flight responder token. */
export interface CardApprovalStatusTarget extends CardApprovalTarget {
  readonly invalidateResponderToken?: string
}

/** Reconcilable Host-side spend approval status returned when a grant response is lost. */
export type CardSpendApprovalStatus =
  | 'pending'
  | 'allowed-once'
  | 'allowed-session'
  | 'rejected'
  | 'cancelled'
  | 'unavailable'
  | 'unknown'
