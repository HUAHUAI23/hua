/** 作品附件与对话共用媒体接收和文档投影。只接受能完整读取的文字。 */
import type { Context } from '@deepseek-ai/cordis'
import type {} from '@deepseek-ai/dsh-attachment'
import { PlaybookError } from './errors.ts'
import type { ScriptChange, ScriptView } from './types.ts'

/**
 * @param ctx - 已挂载对话附件服务的 Host。
 * @param view - 当前授权作品。
 * @param expectedRevision - 上传前读取的作品修订，提交时再次检查。
 * @param change - UTF-8 文件的名称与正文。
 */
export async function admitMaterialAttachment(
  ctx: Context, view: ScriptView, expectedRevision: number, change: Extract<ScriptChange, { kind: 'addMaterial' | 'replaceMaterial' }>,
): Promise<void> {
  if (view.revision !== expectedRevision) throw new PlaybookError('HUA_PLY_REVISION_CONFLICT')
  if (view.activeRun) throw new PlaybookError('HUA_PLY_BUSY')
  if (change.kind === 'replaceMaterial' && !view.supplements?.some(s =>
    s.documentId === change.target.documentId && s.version === change.target.version)) throw new PlaybookError('HUA_PLY_STALE_INPUT')
  const { fileName: name, text } = change
  const media = ctx.get('attachments')?.promptMedia
  if (!media || !name || !/\.(txt|md|markdown)$/i.test(name) || !text.trim() || text.includes('\0')) {
    throw new PlaybookError('HUA_PLY_UNREADABLE_ATTACHMENT')
  }
  try {
    const data = new TextEncoder().encode(text)
    if (data.byteLength > media.maxBytes) throw new PlaybookError('HUA_PLY_UNREADABLE_ATTACHMENT')
    const upload = await media.stage({ data, mediaType: /\.txt$/i.test(name) ? 'text/plain' : 'text/markdown', name })
    const [block] = await upload.project(false)
    if (block?.type !== 'text' || !block.text.endsWith('\n' + text)) throw new PlaybookError('HUA_PLY_UNREADABLE_ATTACHMENT')
  } catch (cause) {
    if (cause instanceof PlaybookError) throw cause
    throw new PlaybookError('HUA_PLY_UNREADABLE_ATTACHMENT', {}, { cause })
  }
}
