/** Shared canvas transaction for locally composed images. */
import { COLLAGE_LAYOUTS, collageImageName, type CanvasCollageInput, type CanvasSnapshot, type CanvasCollageResult, type CanvasOrigin } from '@hua/canvas'
import { CanvasIdSchema, MediaObjectIdSchema, NodeIdSchema } from '@hua/contracts'
import { newNodeId } from '@hua/ids'
import { MediaError, type MediaDerive } from '@hua/media-store'
import { z } from 'zod'
import { rootBounds, union } from './bounds.ts'
import { resolveNodeImageMediaId, type CropCanvasHost } from './crop.ts'
import { invalidOperation } from './operations.ts'
import { nodeSize, placeNode } from './types.ts'

const requestSchema = z.strictObject({
  canvasId: CanvasIdSchema,
  nodeIds: z.array(NodeIdSchema).min(2),
  sourceMediaIds: z.array(MediaObjectIdSchema).optional(),
  layout: z.enum(COLLAGE_LAYOUTS),
  background: z.string().regex(/^(?:transparent|#[a-fA-F0-9]{6})$/u),
  gap: z.int().min(0).max(512),
  showNames: z.boolean(),
  preview: z.boolean().optional(),
})

/**
 * Resolve authoritative sources and publish only if those versions are still active.
 * @param host - Room reader and single transaction writer.
 * @param derive - Local media service.
 * @param input - Ordered nodes and rendering options.
 * @param origin - Authenticated person or agent.
 * @param signal - Caller cancellation.
 * @returns A preflight result or a new node and sequence.
 */
export async function collageCanvasImages(
  host: CropCanvasHost, derive: MediaDerive | undefined, input: CanvasCollageInput,
  origin: CanvasOrigin, signal?: AbortSignal,
): Promise<CanvasCollageResult> {
  const parsed = requestSchema.safeParse(input)
  if (!parsed.success || !derive) throw invalidOperation('Invalid collage settings or image service unavailable')
  const { canvasId, nodeIds, sourceMediaIds, preview, ...options } = parsed.data
  if (new Set(nodeIds).size !== nodeIds.length || (sourceMediaIds && sourceMediaIds.length !== nodeIds.length)) {
    throw invalidOperation('Choose distinct image nodes and one version per node')
  }
  function resolve(snapshot: CanvasSnapshot) {
    const nodes = new Map(snapshot.nodes.map(node => [node.id, node]))
    return nodeIds.map((id, i) => {
      const node = nodes.get(id)
      if (!node) throw invalidOperation('A collage source was removed')
      const mediaId = resolveNodeImageMediaId(node)
      if (sourceMediaIds && sourceMediaIds[i] !== mediaId) throw invalidOperation('A collage source changed')
      return { node, mediaId, name: collageImageName(node.data) }
    })
  }
  const sources = resolve(host.read(canvasId))
  const nodeId = newNodeId()
  const result = await derive.collage({
    ...options, sources: sources.map(({ mediaId, name }) => ({ mediaId, name })),
    ...(!preview && { target: { nodeId, sourceNodeIds: nodeIds } }),
  }, signal).catch((error: unknown) => {
    if (error instanceof MediaError) throw invalidOperation('Could not read or combine the selected images', error)
    throw error
  })
  if (result.status !== 'created') return result
  signal?.throwIfAborted()
  const snapshot = host.read(canvasId)
  const latest = resolve(snapshot)
  if (latest.some(({ mediaId, name }, i) =>
    mediaId !== sources[i]?.mediaId || (options.showNames && name !== sources[i].name))) {
    throw invalidOperation('A collage source changed during rendering')
  }
  const { width, height, media } = result
  const data = {
    nodeType: 'local_upload', title: '拼图', media: {
      kind: 'image', mediaObjectId: media.id, name: '拼图.png', mimeType: media.mime, width, height,
    },
  } as const
  const sourcesBox = union(rootBounds(latest.map(({ node }) => node)))
  const { w, h } = nodeSize(data)
  const position = placeNode(
    { x: sourcesBox.x + sourcesBox.width, y: sourcesBox.y, width: w, height: h }, undefined,
    rootBounds(snapshot.nodes).map(rect => ({ ...rect, position: rect })),
  )
  const seq = host.transact(canvasId, origin, [{
    kind: 'write_node', node: { id: nodeId, createdBy: origin.author, frame: { position }, data },
  }])
  return { status: 'created', seq, nodeId, mediaId: media.id, width, height }
}
