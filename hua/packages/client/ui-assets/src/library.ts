/** User-directed reuse of local originals and deletion checks against live canvas snapshots. */
import type { Context } from '@deepseek-ai/cordis'
import type { CanvasOp, CanvasOrigin } from '@hua/canvas'
import { CanvasIdSchema, MediaObjectIdSchema, NodeIdSchema } from '@hua/contracts'
import type { CanvasId, MediaObjectId } from '@hua/ids'
import type { LibrarySelection } from '@hua/media-store/library-types'
import { AssetError } from '@hua/story-assets'
import type { LibraryNode, MediaUse } from './types.ts'

function selection(ids: MediaObjectId[]) {
  if (!Array.isArray(ids) || !ids.length || new Set(ids).size !== ids.length) throw new AssetError('HUA_ASSET_INVALID_INPUT')
  return new Set(ids.map(id => MediaObjectIdSchema.parse(id)))
}

/** Reject missing versions before handing the selection to the local store. */
export function validateSelection(items: LibrarySelection[]) {
  if (!Array.isArray(items) || items.some(item => !Number.isSafeInteger(item.revision) || item.revision < 0)) {
    throw new AssetError('HUA_ASSET_INVALID_INPUT')
  }
}

/** Query once per canvas, even when a selection includes many versions of one node. */
export function libraryUses(ctx: Context, ids: MediaObjectId[]): MediaUse[] {
  const { canvas } = ctx
  const selected = selection(ids)
  const uses: MediaUse[] = []
  for (const { id: canvasId, title: canvasTitle } of canvas.list()) {
    let snapshot
    try {
      snapshot = canvas.read(canvasId)
    } catch (error) {
      ctx.logger('ui-assets').warn('Could not check media usage', { canvasId, error })
      throw error
    }
    for (const { id: nodeId, data } of snapshot.nodes) {
      const media = new Set<MediaObjectId>()
      if (data.nodeType === 'local_upload') {
        if (data.media) media.add(data.media.mediaObjectId)
        for (const version of data.uploadHistory?.versions ?? []) media.add(version.mediaObjectId)
      } else if ('mediaView' in data) {
        for (const version of data.mediaView.versions) {
          for (const id of version.mediaIds) media.add(id)
        }
        for (const inputs of Object.values(data.mediaSlots)) {
          for (const { source } of inputs) {
            if (source.type === 'media_object') media.add(source.mediaObjectId)
          }
        }
      }
      for (const mediaId of media) {
        if (selected.has(mediaId)) uses.push({ mediaId, canvasId, canvasTitle, nodeId, nodeTitle: data.title })
      }
    }
  }
  return uses
}

/** Read trusted metadata from the store and commit all local uploads as one person edit. */
export function addLibraryNodes(ctx: Context, canvasId: CanvasId, items: LibraryNode[], origin: Extract<CanvasOrigin, { author: 'person' }>) {
  const target = CanvasIdSchema.parse(canvasId)
  selection(items.map(item => item.id))
  const ops = items.map(({ id, title }, index): CanvasOp => {
    const media = ctx.mediaStore.get(id)
    if (!media || !/^(image|audio|video)\//u.test(media.mime)) throw new AssetError('HUA_ASSET_MEDIA_INVALID')
    const name = title.trim().slice(0, 200) || media.mime
    return {
      op: 'add_node', tempId: String(index),
      node: { nodeType: 'local_upload', title: name, media: {
        mediaObjectId: id, mimeType: media.mime, name,
        kind: media.mime.startsWith('audio/') ? 'audio' : media.mime.startsWith('video/') ? 'video' : 'image',
        ...(media.width && { width: media.width }), ...(media.height && { height: media.height }),
        ...(media.durationMs && { durationMs: media.durationMs }),
      } },
    }
  })
  const result = ctx.canvas.apply(target, ops, origin)
  return NodeIdSchema.parse(result.created['0'])
}
