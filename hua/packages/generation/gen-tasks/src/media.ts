/** Original bytes live only for one approved submission. */
import type { CanvasService } from '@hua/canvas'
import { InputMediaError, type CloudMediaInputPreparer, type MediaInput, type ValidatedGeneration } from '@hua/generation'
import type { CanvasId, MediaObjectId } from '@hua/ids'
import type { MediaStoreHost } from '@hua/media-store'
import { ReviewError } from '@hua/media-review'
import type { ProviderMediaResolver } from '@hua/provider-callers'
import type { GenTask } from './index.ts'

const MiB = 1024 ** 2

function accessible(
  canvas: Pick<CanvasService, 'get' | 'read'>, store: MediaStoreHost, task: Pick<GenTask, 'origin'>, id: MediaObjectId,
): boolean {
  const { canvasId } = task.origin
  const { projectId } = canvas.get(canvasId)
  if (projectId) return store.projectAccess(projectId, id)
  return canvasReferencesMedia(canvas, canvasId, id)
}

/**
 * @param canvas - Host 画布快照读取器。
 * @param canvasId - 当前画布。
 * @param id - 待使用的媒体。
 * @returns 上传、生成版本或输入槽仍在引用该媒体。
 */
export function canvasReferencesMedia(canvas: Pick<CanvasService, 'read'>, canvasId: CanvasId, id: MediaObjectId): boolean {
  return canvas.read(canvasId).nodes.some(({ data }) => {
    if (data.nodeType === 'local_upload') {
      return data.media?.mediaObjectId === id || data.uploadHistory?.versions.some(version => version.mediaObjectId === id)
    }
    if (data.nodeType !== 'image_generation' && data.nodeType !== 'video_generation') return false
    return data.mediaView.versions.some(version => version.mediaIds.includes(id))
      || Object.values(data.mediaSlots).some(items => items.some(({ source }) =>
        source.type === 'media_object' && source.mediaObjectId === id))
  })
}

/** 核实持久化草稿和当前画布权限，提取的尾帧仅可用于首帧。 */
export function canReadInput(
  canvas: Pick<CanvasService, 'get' | 'read'>, store: MediaStoreHost, task: Pick<GenTask, 'origin' | 'draft'>,
  output: ValidatedGeneration['kind'], input: MediaInput,
): boolean {
  const { mediaObjectId: id, kind, role } = input
  const listed = task.draft.media?.filter(item => item.mediaObjectId === id && item.kind === kind)
  if (!listed?.length) return false
  if (accessible(canvas, store, task, id)) return true

  // Only Host-recorded tail frames inherit read access from a video, and only as a first frame.
  if (output !== 'video' || kind !== 'image' || role !== 'first_frame') return false
  if (!listed.some(item => item.role === 'first_frame')) return false
  return store.tailFrameSources(id).some(video => accessible(canvas, store, task, video))
}

/**
 * Check the persisted draft and current access before opening originals, including on recovery and retry.
 * @param store - Host media service.
 * @param canvas - Live canvas and project lookup.
 * @param task - Persisted task owning the references.
 * @param validated - Provider inputs collected by the model.
 * @param signal - Submission cancellation.
 * @param references 本次备案已就绪的引用。真人任务不得内联原图。
 * @param videos 仅为本次选择的自带密钥连接中转参考视频。
 * @returns A lookup limited to the checked inputs of this attempt.
 */
export async function prepareMedia(
  store: MediaStoreHost | undefined, canvas: Pick<CanvasService, 'get' | 'read'> | undefined,
  task: Pick<GenTask, 'origin' | 'draft'>, validated: ValidatedGeneration, signal: AbortSignal,
  references?: ReadonlyMap<MediaObjectId, string>,
  videos?: { put(id: MediaObjectId, signal: AbortSignal): Promise<string> },
): Promise<ProviderMediaResolver> {
  if (!store || !canvas) throw new InputMediaError('媒体库或画布服务不可用，请重新启动应用。')
  const resolved = new Map<string, { kind: string; url: string }>()
  const google = validated.model.includes('/google/')
  const veo = google && validated.kind === 'video'
  // Reserve space for JSON, model options and up to 32k prompt characters after escaping.
  const seedream = validated.model.startsWith('image/volcengine/')
  let remaining = (google || seedream ? 16 : 64) * MiB - 256 * 1024
  try {
    for (const input of validated.media) {
      signal.throwIfAborted()
      const { mediaObjectId: id, kind } = input
      if (!canReadInput(canvas, store, task, validated.kind, input)) {
        throw new InputMediaError('当前任务或画布无权使用此素材，请重新选择参考素材。')
      }
      const object = store.get(id)
      if (!object || object.status !== 'ready') throw new InputMediaError('参考素材不可用，请重新导入。')
      if (kind === 'video') {
        if (validated.kind !== 'video' || input.role !== 'reference' || !videos || !object.mime.startsWith('video/') || !object.bytes) {
          throw new InputMediaError('参考视频需要可用的 HTTPS 中转，请检查连接与素材。', 'HUA_GEN_REFERENCE_VIDEO_REQUIRES_HTTPS')
        }
        if (resolved.has(id)) continue
        const url = await videos.put(id, signal).catch((error: unknown) => {
          if (error instanceof ReviewError && error.failure === 'upload_timeout') throw error
          throw new InputMediaError('参考视频中转失败，请检查存储权限、格式和文件大小。')
        })
        resolved.set(id, { kind, url })
        continue
      }
      const reviewed = references?.get(id)
      if (reviewed) {
        resolved.set(id, { kind, url: reviewed })
        continue
      }
      if (task.draft.realPersonMode && validated.kind === 'video' && kind === 'image') {
        throw new InputMediaError('视频参考图尚未完成备案，请检查备案设置。')
      }
      const { mime, bytes } = object
      if (kind === 'audio') {
        if (mime !== 'audio/mpeg' && mime !== 'audio/wav') throw new InputMediaError('请将参考音频转为 MP3 或 WAV。')
      } else if (mime !== 'image/png' && mime !== 'image/jpeg' && (veo || mime !== 'image/webp')) {
        throw new InputMediaError('请将参考图片转为 PNG 或 JPEG。')
      }
      const limit = validated.model.includes('/openai/') ? 32_000_000 : 10_000_000
      if (!bytes || bytes >= limit) throw new InputMediaError(`请将单个参考素材压缩到 ${limit / 1_000_000} MB 以下。`)
      remaining -= Math.ceil(bytes / 3) * 4 + 128
      if (remaining < 0) throw new InputMediaError('参考素材总大小超过请求上限，请压缩或减少参考素材。')
      if (resolved.has(id)) continue
      const { stream } = await store.open(id, undefined, signal)
      const buffer = Buffer.alloc(bytes)
      let offset = 0
      for await (const chunk of stream) {
        signal.throwIfAborted()
        buffer.set(chunk, offset)
        offset += chunk.byteLength
      }
      if (offset !== bytes) throw new InputMediaError('参考素材不完整，请重新导入。')
      resolved.set(id, { kind, url: `data:${mime};base64,${buffer.toString('base64')}` })
    }
  } catch (error) {
    signal.throwIfAborted()
    if (error instanceof InputMediaError || error instanceof ReviewError) throw error
    throw new InputMediaError('无法读取参考素材，请检查画布权限或重新导入。')
  }
  return (item, requestSignal) => {
    requestSignal?.throwIfAborted()
    const match = resolved.get(item.mediaObjectId)
    if (!match || match.kind !== item.kind) throw new InputMediaError('请使用当前任务已引用的素材。')
    return match.url
  }
}

/**
 * Open only the approved slot and stream its original without buffering the entire file.
 * @param store - Local originals and their verified digests.
 * @param canvas - Live access check for this submission.
 * @param task - Persisted owner and draft.
 * @param validated - Model-ordered inputs.
 * @returns A per-slot resolver for the gateway caller.
 */
export function cloudInputPreparer(
  store: MediaStoreHost, canvas: Pick<CanvasService, 'get' | 'read'> | undefined,
  task: GenTask, validated: ValidatedGeneration,
): CloudMediaInputPreparer {
  return async (media, index, signal) => {
    signal?.throwIfAborted()
    const input = validated.media[index]
    if (!canvas || !input || input.mediaObjectId !== media.mediaObjectId || input.kind !== media.kind
      || !canReadInput(canvas, store, task, validated.kind, input)) {
      throw new InputMediaError('当前任务或画布无权使用此素材，请重新选择参考素材。')
    }
    const object = store.get(input.mediaObjectId)
    if (!object || object.status !== 'ready' || !object.mime.startsWith(input.kind + '/') || !object.bytes) {
      throw new InputMediaError('参考素材不可用，请重新导入。')
    }
    const { stream } = await store.open(object.id, undefined, signal)
    // node:stream/web and fetch use the same stream class but declare different BYOB reader overloads.
    const body = stream as ReadableStream<Uint8Array>
    return { slot: String(index), mime: object.mime, bytes: String(object.bytes), sha256: object.sha256, body }
  }
}
