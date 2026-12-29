/** Shared Host implementation for non-destructively cropping canvas image nodes. */
import {
  CANVAS_CROP_ASPECTS,
  CANVAS_CROP_POSITIONS,
  CanvasError,
  type CanvasCropImageInput,
  type CanvasCropImageResult,
  type CanvasOrigin,
  type CanvasSnapshot,
} from '@hua/canvas'
import {
  CanvasIdSchema,
  MediaObjectIdSchema,
  NodeIdSchema,
  type CanvasNode,
  type LocalUploadMedia,
  type NodeFrame,
  type NodeMediaView,
} from '@hua/contracts'
import { newGenTaskId, type CanvasId, type MediaObjectId } from '@hua/ids'
import { MediaError, type MediaDerive } from '@hua/media-store'
import { z } from 'zod'
import type { CanvasWrite } from './index.ts'
import { invalidOperation, stageOperations } from './operations.ts'
import { canvasNodeSizes } from './types.ts'

const cropRectSchema = z.strictObject({
  x: z.int().nonnegative(),
  y: z.int().nonnegative(),
  width: z.int().positive(),
  height: z.int().positive(),
})

const cropRequestSchema = z.strictObject({
  canvasId: CanvasIdSchema,
  nodeId: NodeIdSchema,
  sourceMediaId: MediaObjectIdSchema.optional(),
  rect: cropRectSchema.optional(),
  aspect: z.enum(CANVAS_CROP_ASPECTS).optional(),
  position: z.enum(CANVAS_CROP_POSITIONS).optional(),
  asNewNode: z.boolean().optional(),
}).refine(req => req.rect !== undefined || (req.aspect !== undefined && req.aspect !== 'free'), {
  message: 'Crop requires an explicit rectangle or a fixed aspect ratio.',
})

function effectiveOutputMediaId(mediaView: NodeMediaView): MediaObjectId | undefined {
  const { selected, versions } = mediaView
  if (selected !== undefined) {
    return versions.find(item => item.taskId === selected.taskId)?.mediaIds[selected.index]
  }
  return versions.at(-1)?.mediaIds[0]
}

function resolveNodeImageMediaId(node: CanvasNode, requestedSource?: MediaObjectId): MediaObjectId {
  if (node.data.nodeType === 'image_generation') {
    if (requestedSource !== undefined) {
      const owned = node.data.mediaView.versions.some(version => version.mediaIds.includes(requestedSource))
      if (!owned) throw invalidOperation('Requested source media does not belong to this image node')
      return requestedSource
    }
    const mediaId = effectiveOutputMediaId(node.data.mediaView)
    if (!mediaId) throw invalidOperation('Image generation node has no image output to crop')
    return mediaId
  }
  if (node.data.nodeType === 'local_upload') {
    if (!node.data.media || node.data.media.kind !== 'image') {
      throw invalidOperation('Upload node does not contain an image to crop')
    }
    if (requestedSource !== undefined) {
      const versions = node.data.uploadHistory?.versions ?? [node.data.media]
      const owned = versions.some(item => item.kind === 'image' && item.mediaObjectId === requestedSource)
      if (!owned) throw invalidOperation('Requested source media does not belong to this upload node')
      return requestedSource
    }
    return node.data.media.mediaObjectId
  }
  throw invalidOperation('Only image generation and image upload nodes can be cropped')
}

function buildCroppedUploadMedia(
  sourceNode: CanvasNode,
  mediaObjectId: MediaObjectId,
  mimeType: string,
  width: number,
  height: number,
): LocalUploadMedia {
  const rawBase = sourceNode.data.nodeType === 'local_upload' && sourceNode.data.media?.name
    ? sourceNode.data.media.name.replace(/\.[a-z0-9]+$/iu, '')
    : sourceNode.data.title
  const cleanBase = (rawBase.trim() || sourceNode.data.title).slice(0, 180)
  const ext = mimeType === 'image/jpeg' ? 'jpg' : 'png'
  return {
    mediaObjectId,
    kind: 'image',
    mimeType,
    name: `${cleanBase}-crop.${ext}`,
    width,
    height,
  }
}

function adjacentUploadFrame(node: CanvasNode): NodeFrame {
  const nodeWidth = node.frame.size?.width ?? canvasNodeSizes[node.data.nodeType].w
  return {
    position: {
      x: node.frame.position.x + nodeWidth + 60,
      y: node.frame.position.y,
    },
  }
}

/** Room access subset needed by {@link cropCanvasNodeImage}. */
export interface CropCanvasHost {
  read(id: CanvasId): CanvasSnapshot
  transact(id: CanvasId, origin: CanvasOrigin, writes: readonly CanvasWrite[]): number
}

/**
 * Derive a cropped image via `mediaDerive.editImage` and commit the resulting node version
 * (or adjacent upload node) as a single undoable transaction under `origin`.
 * @param host - Authoritative canvas reader and Y.Doc transaction writer.
 * @param mediaDerive - Host image derivation and lineage service.
 * @param rawInput - Unvalidated or caller-supplied crop request.
 * @param origin - Authenticated person or Agent transaction origin.
 * @param signal - Optional cancellation signal.
 * @returns Committed sequence, derived media identity, cropped pixel dimensions, and active version number.
 */
export async function cropCanvasNodeImage(
  host: CropCanvasHost,
  mediaDerive: MediaDerive | undefined,
  rawInput: CanvasCropImageInput,
  origin: CanvasOrigin,
  signal?: AbortSignal,
): Promise<CanvasCropImageResult> {
  const parsed = cropRequestSchema.safeParse(rawInput)
  if (!parsed.success) {
    throw invalidOperation('Canvas image crop request is invalid', parsed.error)
  }
  if (!mediaDerive) {
    throw invalidOperation('Image derivation service is unavailable')
  }
  const input = parsed.data
  const initialSnapshot = host.read(input.canvasId)
  const initialNode = initialSnapshot.nodes.find(item => item.id === input.nodeId)
  if (!initialNode) {
    throw new CanvasError('Canvas node was not found', 'HUA_CANVAS_NODE_NOT_FOUND')
  }
  const sourceMediaId = resolveNodeImageMediaId(initialNode, input.sourceMediaId)

  const edited = await mediaDerive.editImage({
    kind: 'crop',
    sourceMediaId,
    ...(input.rect !== undefined ? { rect: input.rect } : {}),
    ...(input.aspect !== undefined ? { aspect: input.aspect } : {}),
    ...(input.position !== undefined ? { anchor: input.position } : {}),
  }, signal).catch((error: unknown) => {
    if (error instanceof MediaError) {
      if (
        error.code === 'HUA_MEDIA_NOT_FOUND'
        || error.code === 'HUA_MEDIA_FILE_MISSING'
        || error.code === 'HUA_MEDIA_UNAVAILABLE'
      ) {
        throw invalidOperation('Source image file is unavailable for cropping', error)
      }
      throw invalidOperation('Crop parameters are invalid or exceed image bounds', error)
    }
    throw error
  })

  const width = edited.media.width ?? edited.rect.width
  const height = edited.media.height ?? edited.rect.height

  // Re-read after async image processing so concurrent prompt, title, or layout edits are never overwritten.
  const latestSnapshot = host.read(input.canvasId)
  const latestNode = latestSnapshot.nodes.find(item => item.id === input.nodeId)
  if (!latestNode) {
    throw new CanvasError('Canvas node was not found', 'HUA_CANVAS_NODE_NOT_FOUND')
  }

  resolveNodeImageMediaId(latestNode, sourceMediaId)
  const createAdjacentNode = input.asNewNode
    || (latestNode.data.nodeType === 'local_upload' && !latestNode.data.uploadHistory)

  if (createAdjacentNode) {
    const uploadMedia = buildCroppedUploadMedia(latestNode, edited.media.id, edited.media.mime, width, height)
    const siblingTitle = `${latestNode.data.title}（裁切）`.slice(0, 200)
    const { writes, created } = stageOperations(latestSnapshot, [{
      op: 'add_node',
      tempId: 'cropped',
      frame: adjacentUploadFrame(latestNode),
      node: {
        nodeType: 'local_upload',
        title: siblingTitle,
        media: uploadMedia,
      },
    }], origin)
    const createdNodeId = created.cropped
    if (!createdNodeId) throw invalidOperation('Failed to stage adjacent cropped image node')
    const seq = host.transact(input.canvasId, origin, writes)
    return {
      canvasId: input.canvasId,
      seq,
      nodeId: createdNodeId,
      sourceNodeId: latestNode.id,
      sourceMediaId,
      mediaId: edited.media.id,
      width,
      height,
      rect: edited.rect,
      versionNumber: 1,
      createdNode: true,
    }
  }

  if (latestNode.data.nodeType === 'image_generation') {
    const version = { taskId: newGenTaskId(), mediaIds: [edited.media.id] }
    const versions = [...latestNode.data.mediaView.versions, version]
    const updatedNode: CanvasNode = {
      ...latestNode,
      data: {
        ...latestNode.data,
        mediaView: { versions },
      },
    }
    const seq = host.transact(input.canvasId, origin, [{ kind: 'write_node', node: updatedNode }])
    return {
      canvasId: input.canvasId,
      seq,
      nodeId: latestNode.id,
      sourceNodeId: latestNode.id,
      sourceMediaId,
      mediaId: edited.media.id,
      width,
      height,
      rect: edited.rect,
      versionNumber: versions.length,
    }
  }

  if (latestNode.data.nodeType === 'local_upload') {
    const uploadMedia = buildCroppedUploadMedia(latestNode, edited.media.id, edited.media.mime, width, height)
    const { writes } = stageOperations(latestSnapshot, [{
      op: 'update_node',
      nodeId: latestNode.id,
      patch: { nodeType: 'local_upload', media: uploadMedia },
    }], origin)
    const seq = host.transact(input.canvasId, origin, writes)
    const committed = host.read(input.canvasId).nodes.find(item => item.id === latestNode.id)
    const versionNumber = committed?.data.nodeType === 'local_upload'
      ? (committed.data.uploadHistory?.versions.length ?? 1)
      : 2
    return {
      canvasId: input.canvasId,
      seq,
      nodeId: latestNode.id,
      sourceNodeId: latestNode.id,
      sourceMediaId,
      mediaId: edited.media.id,
      width,
      height,
      rect: edited.rect,
      versionNumber,
    }
  }

  throw invalidOperation('Only image generation and image upload nodes can be cropped')
}
