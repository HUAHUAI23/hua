import type { SessionId } from '@deepseek-ai/dsh-session/types'
import type { GenTaskStatus } from '@hua/contracts'
import type { DocumentId, DocumentKind, DocumentScope } from '@hua/documents'
import type { FlowErrorCode, FlowRunId, FlowRunStatus, NodeRunStatus } from '@hua/flows'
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
  readonly downloadOnly?: boolean
  readonly confirmUnknown?: boolean
}

/** Same-origin media URLs derived on the Host via mediaStore.urlFor. */
export interface CardTaskMedia {
  readonly fileName?: string
  readonly id: MediaObjectId
  readonly thumbUrl: string
  readonly fullUrl: string
}

/** Safe persistent task projection delivered to the Client card. */
export interface CardTaskSnapshot {
  /** Agent Session that submitted the task. Person-initiated tasks have no Session owner. */
  readonly ownerSessionId?: SessionId
  readonly actualAmount?: number
  readonly taskId: GenTaskId
  readonly status: GenTaskStatus
  readonly statusVersion: number
  readonly cloudDisplay?: import('@hua/gen-tasks').CloudTaskDisplay
  readonly modelDisplay?: import('@hua/gen-tasks').ModelTaskDisplay
  readonly submission?: import('@hua/ui-kit').SubmittedGeneration
  /** Only local polling stopped. The provider may still charge for the task. */
  readonly localCancellation?: true
  readonly errorCode?: string
  readonly source?: CardTaskSource
  readonly media: readonly CardTaskMedia[]
}

/** Lookup request identifying a story asset referenced by a tool card. */
export interface CardAssetTarget {
  readonly sessionId?: SessionId
  readonly scope?: AssetScope
  readonly assetId?: AssetId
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
  readonly canvasId?: CanvasId
  readonly sessionId?: SessionId
  readonly scriptId?: string
  readonly version?: number
}

/** Target identifying a persisted canvas flow run recorded in a Session card. */
export interface CardFlowRunTarget {
  readonly canvasId: CanvasId
  readonly runId: FlowRunId
}

/** Safe per-node execution state projected for a flow run card. */
export interface CardFlowNodeSnapshot {
  readonly submission?: import('@hua/ui-kit').SubmittedGeneration
  readonly nodeId: NodeId
  readonly title?: string
  readonly status: NodeRunStatus
  readonly stale?: boolean
  readonly errorCode?: FlowErrorCode | 'HUA_GEN_INSUFFICIENT_BALANCE' | 'HUA_GEN_INVALID_KEY' | 'HUA_GW_AUTH_REQUIRED'
  readonly updatedAt: number
}

/** Safe persistent flow run projection delivered to the Client card. */
export interface CardFlowRunSnapshot {
  readonly actualAmount?: number
  readonly runId: FlowRunId
  readonly canvasId: CanvasId
  readonly status: FlowRunStatus
  readonly updatedAt: number
  readonly settledAt?: number
  readonly nodes: readonly CardFlowNodeSnapshot[]
}
