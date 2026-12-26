/** Original bytes live only for one BYOK submission. */
import type { CanvasService } from '@hua/canvas'
import { InputMediaError, type ValidatedGeneration } from '@hua/generation'
import type { MediaObjectId } from '@hua/ids'
import type { MediaStore } from '@hua/media-store'
import type { ProviderMediaResolver } from '@hua/provider-callers'
import type { GenTask } from './index.ts'

const MiB = 1024 ** 2

function accessible(
  canvas: Pick<CanvasService, 'get' | 'read'>, store: MediaStore, task: Pick<GenTask, 'origin'>, id: MediaObjectId,
): boolean {
  const { canvasId } = task.origin
  const { projectId } = canvas.get(canvasId)
  if (projectId) return store.projectAccess(projectId, id)
  // Standalone canvases have no shared project. Only live sources on this canvas count.
  return canvas.read(canvasId).nodes.some(({ data }) => {
    if (data.nodeType === 'local_upload') return data.media?.mediaObjectId === id
    if (data.nodeType !== 'image_generation' && data.nodeType !== 'video_generation') return false
    return data.mediaView.versions.some(version => version.mediaIds.includes(id))
      || Object.values(data.mediaSlots).some(items => items.some(({ source }) =>
        source.type === 'media_object' && source.mediaObjectId === id))
  })
}

/**
 * Check the persisted draft and current access before opening originals, including on recovery and retry.
 * @param store - Host media service.
 * @param canvas - Live canvas and project lookup.
 * @param task - Persisted task owning the references.
 * @param validated - Provider inputs collected by the model.
 * @param signal - Submission cancellation.
 * @returns A lookup limited to the checked inputs of this attempt.
 */
export async function prepareMedia(
  store: MediaStore | undefined, canvas: Pick<CanvasService, 'get' | 'read'> | undefined,
  task: Pick<GenTask, 'origin' | 'draft'>, validated: ValidatedGeneration, signal: AbortSignal,
): Promise<ProviderMediaResolver> {
  if (!store || !canvas) throw new InputMediaError('媒体库或画布服务不可用，请重新启动应用。')
  const resolved = new Map<string, { kind: string; url: string }>()
  const google = validated.model.includes('/google/')
  const veo = google && validated.kind === 'video'
  // Reserve space for JSON, model options and up to 32k prompt characters after escaping.
  const seedream = validated.model.startsWith('image/volcengine/')
  let remaining = (google || seedream ? 16 : 64) * MiB - 256 * 1024
  try {
    for (const { mediaObjectId: id, kind } of validated.media) {
      signal.throwIfAborted()
      if (!task.draft.media?.some(item => item.mediaObjectId === id && item.kind === kind)
        || !accessible(canvas, store, task, id)) {
        throw new InputMediaError('当前任务或画布无权使用此素材，请重新选择参考素材。')
      }
      const object = store.get(id)
      if (!object || object.status !== 'ready') throw new InputMediaError('参考素材不可用，请重新导入。')
      const { mime, bytes } = object
      if (kind === 'audio') {
        if (mime !== 'audio/mpeg' && mime !== 'audio/wav') throw new InputMediaError('请将参考音频转为 MP3 或 WAV。')
      } else if (kind !== 'image' || (mime !== 'image/png' && mime !== 'image/jpeg' && (veo || mime !== 'image/webp'))) {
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
    if (error instanceof InputMediaError) throw error
    throw new InputMediaError('无法读取参考素材，请检查画布权限或重新导入。')
  }
  return (item, requestSignal) => {
    requestSignal?.throwIfAborted()
    const match = resolved.get(item.mediaObjectId)
    if (!match || match.kind !== item.kind) throw new InputMediaError('请使用当前任务已引用的素材。')
    return match.url
  }
}
