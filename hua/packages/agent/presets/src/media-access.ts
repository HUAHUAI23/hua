/** 会话绑定作品的媒体读取与资产附图权限。 */
import type { Context } from '@deepseek-ai/cordis'
import { scopeOf } from '@deepseek-ai/dsh-scope'
import type { Session } from '@deepseek-ai/dsh-session'
import type {} from '@hua/agent-kit'
import type {} from '@hua/canvas'
import { MediaObjectIdSchema } from '@hua/contracts'
import type {} from '@hua/media-store'
import type {} from '@hua/story-assets'

export const name = 'hua-media-access'
export const inject = ['tools', 'canvasSelection', 'canvas', 'mediaStore', 'storyAssets']

function canUseMedia(ctx: Context, session: Session | undefined, args: unknown): boolean {
  if (!session || !args || typeof args !== 'object' || !('mediaId' in args)) return false
  const parsed = MediaObjectIdSchema.safeParse(args.mediaId)
  if (!parsed.success) return false
  const mediaId = parsed.data
  const project = ctx.canvas.projectForSession?.(session.id, session.header.cwd)
  if (project) return ctx.mediaStore.projectAccess(project, mediaId)
  const id = ctx.canvasSelection.current(ctx.canvas, session)
  if (!id) return false
  const canvas = ctx.canvas.get(id)
  if (canvas.id !== id) return false
  if (canvas.projectId) return ctx.mediaStore.projectAccess(canvas.projectId, mediaId)

  // 独立画布没有项目归属，只接受本画布仍在使用的素材。
  for (const { data } of ctx.canvas.read(id).nodes) {
    if (data.nodeType === 'local_upload' && data.media?.mediaObjectId === mediaId) return true
    if (data.nodeType !== 'image_generation' && data.nodeType !== 'video_generation') continue
    if (data.mediaView.versions.some(version => version.mediaIds.includes(mediaId))) return true
    if (Object.values(data.mediaSlots).some(items => items.some(({ source }) =>
      source.type === 'media_object' && source.mediaObjectId === mediaId))) return true
  }
  return ctx.storyAssets.list({ kind: 'canvas', id }).some(asset => {
    const detail = ctx.storyAssets.get(asset.id)
    return detail.voices.includes(mediaId) || detail.videos.some(video => video.mediaId === mediaId)
      || detail.images.some(image => image.mediaId === mediaId)
  })
}

/** @param ctx - 当前预设的工具作用域。 */
export function apply(ctx: Context): void {
  if (!scopeOf(ctx)) throw new Error('Media access requires a preset scope')
  ctx.tools.guard(exec => {
    if (!exec.definition || !['media_view', 'asset_attach_image', 'asset_voice', 'asset_video'].includes(exec.name)) return
    if (canUseMedia(ctx, exec.agent?.session, exec.arguments)) return
    return {
      reason: '当前作品无权使用该媒体。请选择已关联到当前作品的素材。',
      info: { name: 'HuaMediaAccessError', code: 'HUA_DIRECTOR_MEDIA_DENIED' },
    }
  })
}
