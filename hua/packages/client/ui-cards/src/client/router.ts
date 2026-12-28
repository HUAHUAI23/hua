import { readChain } from './chain.ts'
import { brandString } from '@deepseek-ai/dsh-brand'
import {
  CanvasIdSchema, GenTaskIdSchema, GenTaskStatusSchema, MediaObjectIdSchema, NodeIdSchema,
  type GenTaskStatus,
} from '@hua/contracts'
import type { BasisRef, DocumentId, DocumentKind } from '@hua/documents'
import type { FlowRunId, FlowRunStatus } from '@hua/flows'
import { isUuidV7, type CanvasId, type GenTaskId, type MediaObjectId, type NodeId } from '@hua/ids'
import type { ComposeTaskId } from '@hua/compose'
import { z } from 'zod'
import type { JobId } from '@deepseek-ai/dsh-jobs'
import type { AssetType } from '@hua/story-assets/types'
import {
  readCanvasNodesAddedPresentation, readCanvasReadPresentation, readCanvasUpdateNodePresentation,
} from '@hua/tool-canvas/types'
import { readPlaybook } from './playbook.ts'
import type { CardTaskSource } from '../types.ts'

const stage = z.enum(['check', 'transcode', 'join', 'mix', 'subtitle', 'mux', 'import'])
const count = z.int().nonnegative()
const splitCard = z.object({
  schema: z.literal('hua.canvas.split.v1'), version: z.literal(1),
  status: z.enum(['created', 'updated', 'existing']),
  copyOnly: z.boolean().optional(),
  canvases: z.array(z.object({ canvasId: CanvasIdSchema, nodeId: NodeIdSchema.optional(), title: z.string().trim().min(1) })),
  gaps: z.array(z.object({ start: z.int().positive(), end: z.int().positive(), characters: z.int().positive() })
    .refine(gap => gap.end - gap.start === gap.characters)),
})
/** 从工具结果或会话事件还原拆分卡片。 */
export function readSplit(value: unknown) {
  const raw = isRecord(value) && 'presentationMeta' in value ? value.presentationMeta : value
  return splitCard.safeParse(raw).data ?? null
}

const recordedCompose = {
  version: z.literal(1),
  taskId: z.string().refine(isUuidV7).transform(id => brandString<ComposeTaskId>(id)),
  status: z.enum(['queued', 'running', 'succeeded', 'failed', 'cancelled']),
  statusVersion: z.int().positive(),
  durationMs: z.int().positive(),
  progress: z.object({ stage, completed: count, total: count }),
  outputMediaId: MediaObjectIdSchema.optional(),
  error: z.object({ code: z.string().startsWith('HUA_COMPOSE_'), stage, itemIndex: count.optional() }).optional(),
  summary: z.string().trim().min(1),
}
const composeCards = {
  compose_final_cut: z.object({
    ...recordedCompose, schema: z.literal('hua.compose.final-cut.v1'),
    jobId: z.string().trim().min(1).transform(id => brandString<JobId>(id)),
    shotCount: z.int().positive().max(120),
    outputSize: z.enum(['1920x1080', '1080x1920']),
  }),
  compose_status: z.object({ ...recordedCompose, schema: z.literal('hua.compose.status.v1') }),
  compose_cancel: z.object({ ...recordedCompose, schema: z.literal('hua.compose.cancel.v1') }),
}

function readComposePresentation(tool: keyof typeof composeCards, value: unknown) {
  const raw = isRecord(value) && 'presentationMeta' in value ? value.presentationMeta : value
  const parsed = composeCards[tool].safeParse(raw)
  if (!parsed.success) return null
  const card = parsed.data
  if ((card.status === 'succeeded') !== !!card.outputMediaId || (card.status === 'failed') !== !!card.error) return null
  return card
}

/** Approved cost estimate recorded in a generation or flow presentation payload. */
export interface GenerateImageEstimate {
  readonly amount: number
  readonly currency: string
}

interface GenerationTaskPresentationBase {
  readonly version: 1
  readonly taskId: GenTaskId
  readonly jobId: string
  readonly canvasId: CanvasId
  readonly nodeId: NodeId
  readonly status: GenTaskStatus
  readonly modelName: string
  readonly estimate: GenerateImageEstimate
  readonly mediaIds: readonly MediaObjectId[]
  readonly statusVersion?: number
  readonly source?: CardTaskSource
  readonly errorCode?: string
}

/** Versioned display projection for a generate_image tool result. */
export interface GenerateImagePresentation extends GenerationTaskPresentationBase {
  readonly schema: 'hua.generate-image.v1'
}

/** Versioned display projection for a generate_video tool result. */
export interface GenerateVideoPresentation extends GenerationTaskPresentationBase {
  readonly schema: 'hua.generate-video.v1'
}

/** Versioned display projection for a flow_run tool result. */
export interface FlowRunPresentation {
  readonly schema: 'hua.flow.run.v1'
  readonly version: 1
  readonly runId: FlowRunId
  readonly jobId: string
  readonly canvasId: CanvasId
  readonly nodeId?: NodeId
  readonly groupId?: NodeId
  readonly status: FlowRunStatus
  readonly nodeCount: number
  readonly estimate: GenerateImageEstimate
  readonly updatedAt?: number
}

function readGenerationTaskPresentation<S extends 'hua.generate-image.v1' | 'hua.generate-video.v1'>(
  schema: S,
  value: unknown,
): (GenerationTaskPresentationBase & { readonly schema: S }) | null {
  if (!isRecord(value)) return null
  const raw = 'presentationMeta' in value ? value.presentationMeta : value
  if (!isRecord(raw) || raw.schema !== schema || raw.version !== 1) return null
  const taskId = GenTaskIdSchema.safeParse(raw.taskId)
  const canvasId = CanvasIdSchema.safeParse(raw.canvasId)
  const nodeId = NodeIdSchema.safeParse(raw.nodeId)
  const status = GenTaskStatusSchema.safeParse(raw.status)
  if (!taskId.success || !canvasId.success || !nodeId.success || !status.success) return null
  if (!isNonEmptyString(raw.jobId)) return null
  if (!isNonEmptyString(raw.modelName)) return null
  const estimate = readEstimate(raw.estimate)
  if (!estimate) return null
  if (!Array.isArray(raw.mediaIds)) return null
  const mediaIds: MediaObjectId[] = []
  for (const entry of raw.mediaIds) {
    const parsed = MediaObjectIdSchema.safeParse(entry)
    if (!parsed.success) return null
    mediaIds.push(parsed.data)
  }
  if (raw.statusVersion !== undefined && !isNonnegativeInteger(raw.statusVersion)) return null
  if (raw.source !== undefined && raw.source !== 'byok' && raw.source !== 'cloud') return null
  if (raw.errorCode !== undefined && !isNonEmptyString(raw.errorCode)) {
    return null
  }
  return {
    schema,
    version: 1,
    taskId: taskId.data,
    jobId: raw.jobId,
    canvasId: canvasId.data,
    nodeId: nodeId.data,
    status: status.data,
    modelName: raw.modelName,
    estimate,
    mediaIds,
    ...(raw.statusVersion === undefined ? {} : { statusVersion: raw.statusVersion }),
    ...(raw.source === undefined ? {} : { source: raw.source }),
    ...(raw.errorCode === undefined ? {} : { errorCode: raw.errorCode }),
  }
}

/**
 * Read a versioned generate_image result from direct metadata or a tool event envelope.
 * @param value - raw tool result metadata recorded in the Session.
 * @returns Parsed v1 presentation payload, or null when missing or invalid.
 */
export function readGenerateImagePresentation(value: unknown): GenerateImagePresentation | null {
  return readGenerationTaskPresentation('hua.generate-image.v1', value)
}

/**
 * Read a versioned generate_video result from direct metadata or a tool event envelope.
 * @param value - raw tool result metadata recorded in the Session.
 * @returns Parsed v1 presentation payload, or null when missing or invalid.
 */
export function readGenerateVideoPresentation(value: unknown): GenerateVideoPresentation | null {
  return readGenerationTaskPresentation('hua.generate-video.v1', value)
}

/**
 * Read a versioned flow_run result from direct metadata or a tool event envelope.
 * @param value - raw tool result metadata recorded in the Session.
 * @returns Parsed v1 presentation payload, or null when missing or invalid.
 */
export function readFlowRunPresentation(value: unknown): FlowRunPresentation | null {
  if (!isRecord(value)) return null
  const raw = 'presentationMeta' in value ? value.presentationMeta : value
  if (!isRecord(raw) || raw.schema !== 'hua.flow.run.v1' || raw.version !== 1) return null
  if (typeof raw.runId !== 'string' || !isUuidV7(raw.runId)) return null
  if (!isNonEmptyString(raw.jobId)) return null
  const canvasId = CanvasIdSchema.safeParse(raw.canvasId)
  if (!canvasId.success) return null
  if (!isFlowRunStatus(raw.status)) return null
  if (!isPositiveInteger(raw.nodeCount)) return null
  const estimate = readEstimate(raw.estimate)
  if (!estimate) return null
  const hasNodeId = raw.nodeId !== undefined
  const hasGroupId = raw.groupId !== undefined
  if (hasNodeId === hasGroupId) return null
  let nodeId: NodeId | undefined
  let groupId: NodeId | undefined
  if (hasNodeId) {
    const parsed = NodeIdSchema.safeParse(raw.nodeId)
    if (!parsed.success) return null
    nodeId = parsed.data
  }
  if (hasGroupId) {
    const parsed = NodeIdSchema.safeParse(raw.groupId)
    if (!parsed.success) return null
    groupId = parsed.data
  }
  if (raw.updatedAt !== undefined && !isNonnegativeInteger(raw.updatedAt)) return null
  return {
    schema: 'hua.flow.run.v1',
    version: 1,
    runId: brandString<FlowRunId>(raw.runId),
    jobId: raw.jobId,
    canvasId: canvasId.data,
    ...(nodeId === undefined ? {} : { nodeId }),
    ...(groupId === undefined ? {} : { groupId }),
    status: raw.status,
    nodeCount: raw.nodeCount,
    estimate,
    ...(raw.updatedAt === undefined ? {} : { updatedAt: raw.updatedAt }),
  }
}

/** Versioned display projection for asset writes and image attachments. */
export type AssetChangedPresentation =
  | {
      readonly schema: 'hua.asset.changed.v1'
      readonly version: 1
      readonly action: 'upsert'
      readonly ref: string
      readonly name: string
      readonly type: AssetType
      readonly mediaId?: MediaObjectId
    }
  | {
      readonly schema: 'hua.asset.changed.v1'
      readonly version: 1
      readonly action: 'attach_image'
      readonly ref: string
      readonly assetRef: string
      readonly mediaId: MediaObjectId
      readonly name?: string
      readonly type?: AssetType
    }

/** Versioned display projection for a doc_create or doc_save tool result. */
export interface DocumentChangedPresentation {
  readonly schema: 'hua.document.changed.v1'
  readonly version: 1
  readonly action: 'created' | 'saved'
  readonly documentId: DocumentId
  readonly documentVersion: number
  readonly basisRefs: readonly BasisRef[]
  readonly title?: string
  readonly kind?: DocumentKind
}

/**
 * Read a versioned story-asset change result from direct metadata or a tool event envelope.
 * @param value - raw tool result metadata recorded in the Session.
 * @returns Parsed v1 presentation payload, or null when missing or invalid.
 */
export function readAssetChangedPresentation(value: unknown): AssetChangedPresentation | null {
  if (!isRecord(value)) return null
  const raw = 'presentationMeta' in value ? value.presentationMeta : value
  if (!isRecord(raw) || raw.schema !== 'hua.asset.changed.v1' || raw.version !== 1) return null
  if (raw.action === 'upsert') {
    if (!isNonEmptyString(raw.ref) || !isNonEmptyString(raw.name) || !isAssetType(raw.type)) return null
    let mediaId: MediaObjectId | undefined
    if (raw.mediaId !== undefined) {
      const parsed = MediaObjectIdSchema.safeParse(raw.mediaId)
      if (!parsed.success) return null
      mediaId = parsed.data
    }
    return {
      schema: 'hua.asset.changed.v1',
      version: 1,
      action: 'upsert',
      ref: raw.ref,
      name: raw.name,
      type: raw.type,
      ...(mediaId === undefined ? {} : { mediaId }),
    }
  }
  if (raw.action === 'attach_image') {
    if (!isNonEmptyString(raw.ref) || !isNonEmptyString(raw.assetRef)) return null
    const parsedMedia = MediaObjectIdSchema.safeParse(raw.mediaId)
    if (!parsedMedia.success) return null
    if (raw.name !== undefined && !isNonEmptyString(raw.name)) return null
    if (raw.type !== undefined && !isAssetType(raw.type)) return null
    return {
      schema: 'hua.asset.changed.v1',
      version: 1,
      action: 'attach_image',
      ref: raw.ref,
      assetRef: raw.assetRef,
      mediaId: parsedMedia.data,
      ...(raw.name === undefined ? {} : { name: raw.name }),
      ...(raw.type === undefined ? {} : { type: raw.type }),
    }
  }
  return null
}

/**
 * Read a versioned document change result from direct metadata or a tool event envelope.
 * @param value - raw tool result metadata recorded in the Session.
 * @returns Parsed v1 presentation payload, or null when missing or invalid.
 */
export function readDocumentChangedPresentation(value: unknown): DocumentChangedPresentation | null {
  if (!isRecord(value)) return null
  const raw = 'presentationMeta' in value ? value.presentationMeta : value
  if (!isRecord(raw) || raw.schema !== 'hua.document.changed.v1' || raw.version !== 1) return null
  if (raw.action !== 'created' && raw.action !== 'saved') return null
  if (typeof raw.documentId !== 'string' || !isUuidV7(raw.documentId)) return null
  if (!isPositiveInteger(raw.documentVersion)) return null
  if (!Array.isArray(raw.basisRefs)) return null
  const basisRefs: BasisRef[] = []
  for (const entry of raw.basisRefs) {
    if (!isRecord(entry) || typeof entry.documentId !== 'string' || !isUuidV7(entry.documentId) || !isPositiveInteger(entry.version)) {
      return null
    }
    basisRefs.push({ documentId: brandString<DocumentId>(entry.documentId), version: entry.version })
  }
  if (raw.title !== undefined && !isNonEmptyString(raw.title)) return null
  if (raw.kind !== undefined && !isDocumentKind(raw.kind)) return null
  return {
    schema: 'hua.document.changed.v1',
    version: 1,
    action: raw.action,
    documentId: brandString<DocumentId>(raw.documentId),
    documentVersion: raw.documentVersion,
    basisRefs,
    ...(raw.title === undefined ? {} : { title: raw.title }),
    ...(raw.kind === undefined ? {} : { kind: raw.kind }),
  }
}

/**
 * Only the producing tool may claim a versioned result. Invalid JSON values fall through.
 * @param tool - recorded tool name.
 * @param value - raw tool result metadata or envelope.
 * @returns Parsed card metadata or null when unsupported/invalid.
 */
export function routeCanvasCard(tool: string, value: unknown) {
  switch (tool) {
    case 'split_text_to_canvases': return readSplit(value)
    case 'canvas_add_nodes': return readCanvasNodesAddedPresentation(value)
    case 'canvas_update_node': return readCanvasUpdateNodePresentation(value)
    case 'canvas_read': return readCanvasReadPresentation(value)
    case 'generate_image': return readGenerateImagePresentation(value)
    case 'generate_video': return readGenerateVideoPresentation(value)
    case 'compose_final_cut':
    case 'compose_status':
    case 'compose_cancel': return readComposePresentation(tool, value)
    case 'flow_run': return readFlowRunPresentation(value)
    case 'create_asset':
    case 'update_asset':
    case 'asset_upsert': {
      const parsed = readAssetChangedPresentation(value)
      return parsed?.action === 'upsert' ? parsed : null
    }
    case 'asset_attach_image': {
      const parsed = readAssetChangedPresentation(value)
      return parsed?.action === 'attach_image' ? parsed : null
    }
    case 'doc_create': {
      const parsed = readDocumentChangedPresentation(value)
      return parsed?.action === 'created' ? parsed : null
    }
    case 'doc_save': {
      const parsed = readDocumentChangedPresentation(value)
      return parsed?.action === 'saved' ? parsed : null
    }
    default: {
      const raw = isRecord(value) && 'presentationMeta' in value ? value.presentationMeta : value
      return readChain(tool, raw) ?? readPlaybook(tool, raw)
    }
  }
}

export type CanvasCardMeta = NonNullable<ReturnType<typeof routeCanvasCard>>

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
}

function isNonEmptyString(value: unknown): value is string {
  return typeof value === 'string' && value.trim().length > 0
}

function isNonnegativeInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0
}

function isPositiveInteger(value: unknown): value is number {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 1
}

function isAssetType(value: unknown): value is AssetType {
  return value === 'character' || value === 'scene' || value === 'prop'
}

function isDocumentKind(value: unknown): value is DocumentKind {
  return value === 'script' || value === 'storyboard' || value === 'text'
}

function isFlowRunStatus(value: unknown): value is FlowRunStatus {
  return value === 'running'
    || value === 'succeeded'
    || value === 'failed'
    || value === 'cancelled'
    || value === 'unknown'
}

function readEstimate(value: unknown): GenerateImageEstimate | null {
  if (!isRecord(value)
    || typeof value.amount !== 'number'
    || !Number.isFinite(value.amount)
    || value.amount < 0
    || !isNonEmptyString(value.currency)) {
    return null
  }
  return { amount: value.amount, currency: value.currency }
}
