import type {
  CanvasCollageInput,
  CanvasCollageResult,
  CollageSettings,
  CanvasCropAspect,
  CanvasAnnotateImageInput,
  CanvasCropImageInput,
  CanvasCropImageResult,
  CanvasCropPosition,
  CanvasCropRect,
} from '@hua/canvas/types'
import type { EdgeInit, GenTaskStatus, LocalUploadMedia, ModelKey, NodeMediaSlots, SelectedOutput, VideoDurationLimit } from '@hua/contracts'
import type { CanvasId, EdgeId, GenTaskId, MediaObjectId, NodeId } from '@hua/ids'
import type { VideoInputChange } from './video-input.ts'

/** Primitive value accepted by dynamic ModelSpec parameter fields. */
export type ModelParamValue = string | number | boolean

/** Valid JSON value accepted in persisted generation node params. */
export type ModelParamJsonValue =
  | null
  | boolean
  | number
  | string
  | ModelParamJsonValue[]
  | { [key: string]: ModelParamJsonValue }

/** Selectable option used by ModelSpec parameter fields and frame selectors. */
export interface ModelParamOption {
  readonly label: string
  readonly value: string
}

/** Public UI description for one ModelSpec parameter field. */
export interface ModelParamField {
  readonly key: string
  readonly label: string
  readonly kind: 'select' | 'number' | 'integer' | 'boolean' | 'slider' | 'text'
  readonly section: 'basic' | 'advanced'
  readonly defaultValue?: ModelParamValue
  readonly min?: number
  readonly max?: number
  readonly step?: number
  readonly options?: readonly ModelParamOption[]
  readonly durationLimits?: readonly VideoDurationLimit[]
}

/** Output frame picker metadata across resolution and aspect-ratio axes. */
export interface ModelFrameSelector {
  readonly ratioKey?: string
  readonly ratios: readonly ModelParamOption[]
  readonly resolutionKey: string
  readonly resolutions: readonly ModelParamOption[]
  readonly sizes?: Readonly<Record<string, Readonly<Record<string, string>>>>
}

/** Public parameter UI metadata exposed by a ModelSpec without executable code. */
export interface ModelParamsUi {
  readonly defaults: Readonly<Record<string, ModelParamValue>>
  readonly fields: readonly ModelParamField[]
  readonly frame?: ModelFrameSelector
}

/** Validation summary for dynamic ModelSpec parameter values. */
export interface ModelParamValidationResult {
  readonly valid: boolean
  readonly missingKeys: readonly string[]
  readonly invalidKeys: readonly string[]
}

/** Request payload for reconciling persisted node parameters against a target ModelSpec schema. */
export interface ReconcileModelParamsRequest {
  readonly model: ModelKey
  readonly params: Readonly<Record<string, ModelParamJsonValue>>
}

/** Request payload for validating node parameters against a target ModelSpec schema. */
export interface ValidateModelParamsRequest {
  readonly model: ModelKey
  readonly params: Readonly<Record<string, ModelParamJsonValue>>
}

/** Input and output media limits declared by a ModelSpec for canvas slots and connection checks. */
export interface ModelMediaCapabilities {
  readonly maxInputImages?: number
  readonly maxInputVideos?: number
  readonly maxInputAudio?: number
  readonly maxReferenceImages?: number
  readonly maxReferenceVideos?: number
  readonly maxReferenceAudio?: number
  readonly minInputImageWidth?: number
  readonly minInputImageHeight?: number
  readonly supportsFirstFrame?: boolean
  readonly supportsLastFrame?: boolean
  readonly supportsReferenceImages?: boolean
  readonly supportsReferenceVideos?: boolean
  readonly supportsReferenceAudio?: boolean
  readonly supportsLastFrameOutput?: boolean
  readonly outputKind: 'image' | 'video' | 'audio'
  readonly maxOutputs?: number
}

/** Public generation model descriptor consumed by dynamic canvas parameter inspectors. */
export interface GenerationModelOption {
  /** Host 读取目录时该能力的计费来源。 */
  readonly source?: 'byok' | 'cloud'
  readonly key: ModelKey
  readonly kind: 'image' | 'video'
  readonly displayName: string
  readonly description?: string
  readonly ui: ModelParamsUi
  readonly capabilities?: ModelMediaCapabilities
  /** False when no enabled connection can serve this model. Defaults to true when omitted. */
  readonly hasConnection?: boolean
}

/** Handle returned when a canvas flow run is accepted by ctx.flows.run. */
export interface CanvasFlowRunHandle {
  readonly id: string
  readonly createdAt?: number
}

/** Flow execution bridge delegating to Host ctx.flows.run({ nodeId } | { groupId }), downstream reruns, download/save recovery, ctx.flows.cancel(runId), and selectOutput. */
export interface CanvasFlowActions {
  estimate?(this: void, nodeId: NodeId, signal: AbortSignal): Promise<{ amount: number; currency: string }>
  run(target: { readonly nodeId: NodeId }): Promise<CanvasFlowRunHandle> | CanvasFlowRunHandle
  runDownstream?(target: { readonly nodeId: NodeId; readonly until?: NodeId }): Promise<CanvasFlowRunHandle> | CanvasFlowRunHandle
  runGroup?(target: CanvasGroupRunTarget): Promise<CanvasFlowRunHandle> | CanvasFlowRunHandle
  retryDownload?(target: { readonly nodeId: NodeId; readonly runId?: string }): Promise<CanvasFlowRunHandle> | CanvasFlowRunHandle
  retrySave?(target: { readonly nodeId: NodeId; readonly runId?: string }): Promise<CanvasNodeRunStateUpdate> | CanvasNodeRunStateUpdate
  cancel(runId: string): Promise<void> | void
  confirmUnknown?(target: { readonly nodeId: NodeId; readonly runId?: string }): void
  selectOutput?(target: { readonly nodeId: NodeId; readonly selected: SelectedOutput | null }): Promise<void> | void
}

/** Request payload for selecting or clearing a node's effective output version via Host ctx.flows.selectOutput. */
export interface SelectCanvasOutputRequest {
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  readonly selected: SelectedOutput | null
}

/** Group kind supported by canvas container nodes. */
export type CanvasGroupKind = 'flow_group' | 'node_group'

/** Request payload for grouping selected canvas nodes through the Host canvas service. */
export interface GroupCanvasNodesRequest {
  readonly canvasId: CanvasId
  readonly nodeIds: readonly NodeId[]
  readonly kind: CanvasGroupKind
}

/** Request payload for ungrouping a canvas group node through the Host canvas service. */
export interface UngroupCanvasNodeRequest {
  readonly canvasId: CanvasId
  readonly groupId: NodeId
}

/** Request payload for creating a canvas edge through the Host canvas service connect op. */
export interface ConnectCanvasEdgeRequest {
  readonly canvasId: CanvasId
  readonly edge: EdgeInit
}

/** Request payload for removing a canvas edge through the Host canvas service disconnect op. */
export interface DisconnectCanvasEdgeRequest {
  readonly canvasId: CanvasId
  readonly edgeId: EdgeId
}

/** Request payload for changing how a video node uses its connected media. */
export interface ChangeVideoInputRequest {
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  readonly change: VideoInputChange
}

/** Omitting memberIds runs the entire group. */
export interface CanvasGroupRunTarget {
  readonly groupId: NodeId
  readonly memberIds?: readonly NodeId[]
}

/** Host request to run a group or its selected generators. */
export interface RunCanvasGroupRequest extends CanvasGroupRunTarget {
  readonly canvasId: CanvasId
}

/** Target canvas for node run-state queries and live subscriptions. */
export interface CanvasRunTarget {
  readonly canvasId: CanvasId
}

/** Request payload for persisting edited generation node fields through the Host canvas service. */
export interface UpdateCanvasNodeRequest {
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  readonly nodeType: 'video_generation' | 'image_generation' | 'text'
  readonly title?: string
  readonly prompt?: string
  readonly text?: string
  readonly model?: ModelKey | null
  readonly params?: Readonly<Record<string, ModelParamJsonValue>>
  readonly mediaSlots?: NodeMediaSlots
  readonly selectedOutput?: { readonly taskId: GenTaskId; readonly index: number } | null
}

/** Request payload for triggering a Host flow run for a single canvas node. */
export interface RunCanvasNodeRequest {
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
}

/** Only predecessors in the same scheduled run can supply future media. */
export interface QuoteCanvasNodeRequest extends RunCanvasNodeRequest {
  readonly predecessors?: readonly NodeId[]
}

/** Request payload for triggering a Host downstream flow rerun starting from a canvas node. */
export interface RunCanvasDownstreamRequest {
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  /** Run only the nodes on the way to this one, instead of everything downstream. */
  readonly until?: NodeId
}

/** Request payload for resuming result download of a failed canvas node task without re-billing generation. */
export interface RetryCanvasNodeDownloadRequest {
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  readonly runId?: string
}

/** Request payload for retrying persistence of an already-succeeded task output onto a canvas node. */
export interface RetryCanvasNodeSaveRequest {
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  readonly runId?: string
}

/** Request payload for cancelling an active Host flow run. */
export interface CancelCanvasRunRequest {
  readonly runId: string
}

/** Per-run member progress snapshot projected from a group FlowRunView.nodes list. */
export interface CanvasGroupRunProgress {
  readonly total: number
  readonly succeeded: number
  readonly running: number
  readonly queued: number
  readonly failed: number
  readonly cancelled: number
  readonly unknown: number
}

/** Runtime status projected onto canvas nodes from Host flow and task events. */
export type CanvasNodeRunStatus = GenTaskStatus | 'skipped'

/** Wire-safe runtime snapshot for a single canvas node delivered from Host flow events. */
export interface CanvasNodeRunStateUpdate {
  readonly nodeId: NodeId
  readonly runId: string
  readonly status: CanvasNodeRunStatus
  readonly stale?: boolean
  readonly staleReason?: import('@hua/flows').NodeStaleReason
  readonly createdAt?: number
  readonly updatedAt?: number
  readonly error?: string
  readonly byok?: boolean
  readonly cloudDisplay?: import('@hua/gen-tasks').CloudTaskDisplay
  readonly modelDisplay?: import('@hua/gen-tasks').ModelTaskDisplay
  readonly submission?: import('@hua/ui-kit').SubmittedGeneration
  readonly errorCode?: string
  readonly groupProgress?: CanvasGroupRunProgress
}

/** Text-to-image options exposed by the M1 inspector. */
export interface ImageField {
  key: 'size' | 'quality'
  options: string[]
  initial: string
}

/** Public image model summary returned by the canvasImages remote service. */
export interface ImageModel {
  key: ModelKey
  displayName: string
  fields: ImageField[]
  ui?: ModelParamsUi
}

/** Request payload for submitting an M1 image preview task. */
export interface RunImage {
  canvasId: CanvasId
  nodeId: NodeId
  key: string
  model: ModelKey
  prompt: string
  params?: Readonly<Record<string, ModelParamValue>>
  size?: string
  quality?: string
}

/** Only task outputs belonging to this person's node may reach the renderer. */
export interface ImageTask {
  id: GenTaskId
  status: GenTaskStatus
  mediaIds: MediaObjectId[]
}

/** Ordered sources and settings persisted for a collage node. */
export interface CollageHistory extends CollageSettings {
  nodeIds: readonly NodeId[]
  sourceMediaIds: readonly MediaObjectId[]
}

/** Target identifier for polling an M1 image preview task. */
export interface ImageTarget {
  canvasId: CanvasId
  nodeId: NodeId
  taskId: GenTaskId
}

/** Authenticated endpoint accepting a single raw media file. */
export const CANVAS_UPLOAD_PATH = '/api/hua.canvas.upload'

/** Append a local file or select a stored upload by its zero-based index. */
export type ReplaceUploadRequest = RunCanvasNodeRequest & (
  | { readonly media: LocalUploadMedia }
  | { readonly selectedUpload: number }
)

/** Regroup the members under a different execution mode. */
export interface ChangeGroupModeRequest extends UngroupCanvasNodeRequest {
  readonly kind: CanvasGroupKind
}

/** Display metadata for a node task. Output references come from the canvas mirror. */
export interface NodeHistoryItem {
  readonly taskId: GenTaskId
  readonly status: GenTaskStatus
  readonly createdAt: number
  readonly prompt?: string
  readonly error?: string
}

/** Select the new group only after the mirror reaches this sequence. */
export interface GroupModeResult {
  readonly nodeId: NodeId
  readonly seq: number
}

export type {
  CanvasCollageInput,
  CanvasCollageResult,
  CollageSettings,
  CanvasCropAspect,
  CanvasAnnotateImageInput,
  CanvasCropImageInput,
  CanvasCropImageResult,
  CanvasCropPosition,
  CanvasCropRect,
}
