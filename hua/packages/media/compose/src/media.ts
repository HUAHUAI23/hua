/** CMP 预检的项目素材读取器：MED 判定项目访问权，再读取元数据与可用性。 */
import { localTaskOwner } from '@hua/gen-tasks'
import type { CanvasId, MediaObjectId } from '@hua/ids'
import { MediaError, type MediaObject, type MediaStore } from '@hua/media-store'
import type { ComposeMediaInfo, ComposePreflightOptions } from './preflight.ts'

function info(object: MediaObject | undefined): ComposeMediaInfo | undefined {
  if (!object || object.durationMs === null) return undefined
  if (object.mime.startsWith('video/')) return { kind: 'video', durationMs: object.durationMs, status: object.status }
  if (object.mime.startsWith('audio/')) return { kind: 'audio', durationMs: object.durationMs, status: object.status }
  return undefined
}

/**
 * 用 MED 的 `projectAccess` 与 `get` 实现 {@link ComposePreflightOptions.media}。
 * @param store - Host 媒体服务。
 * @param referenced - 独立画布的实时媒体引用检查。
 * @returns 素材读取器；无项目引用、非 ready、原件不可读、非音视频或缺少时长时返回 undefined。owner kind 缺少项目解析器时抛出 MED 错误。
 */
export function projectComposeMedia(store: Pick<MediaStore, 'projectAccess' | 'get'>, referenced?: (id: CanvasId, media: MediaObjectId) => boolean): ComposePreflightOptions['media'] {
  return (scope, mediaId) => {
    const owner = localTaskOwner(scope)
    if (owner.kind === 'project' ? !store.projectAccess(owner.id, mediaId) : !referenced?.(owner.id, mediaId)) return undefined
    let object: MediaObject | undefined
    try {
      object = store.get(mediaId)
    } catch (error) {
      // 原件缺失、损坏或被隔离时，预检按素材不可用报告。
      if (error instanceof MediaError) return undefined
      throw error
    }
    return info(object)
  }
}
