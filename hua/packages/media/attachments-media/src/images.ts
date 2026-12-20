/** 附件与媒体对象之间的本地索引。只有通过图片校验并成功发布的对象可被附件引用。 */
import { createHash } from 'node:crypto'
import { ReadableStream } from 'node:stream/web'
import type { Context } from '@deepseek-ai/cordis'
import {
  AttachmentError, isAttachmentError, type ImageAttachmentRef, type StoredImageAttachment,
} from '@deepseek-ai/dsh-attachment'
import type { PreparedImageFile } from '@deepseek-ai/dsh-attachment-local'
import { readImageFile } from '@deepseek-ai/dsh-attachment-local'
import { type attachmentDecoder, results } from './decoder.ts'
import { MediaObjectIdSchema } from '@hua/contracts'
import type { ModuleMigration } from '@hua/db'
import { MediaError, type MediaObject } from '@hua/media-store'

const ownerKind = 'chat_attachment'
const imageIndex: ModuleMigration = {
  version: 1,
  up(db) {
    db.exec(`CREATE TABLE attachment_images (
      media_id TEXT PRIMARY KEY NOT NULL,
      attachment_id TEXT UNIQUE NOT NULL,
      created_at INTEGER NOT NULL,
      updated_at INTEGER NOT NULL
    ) STRICT`)
  },
}

// fork 和恢复只复制附件 ID。单个 Session 的关闭或删除不能释放这个共享所有者。
function imageOwner(id: string) {
  return { kind: ownerKind, id, role: 'image' }
}

/** 卸载只撤销所有者类型注册。明确的附件释放信号到来前保留引用。 */
export function registerImages(ctx: Context): void {
  ctx.effect(() => ctx.mediaStore.registerOwnerKind(ownerKind, 'backup'), 'attachment image owner')
  // 附件按内容寻址并跨 Session 共享，不属于任何项目。
  ctx.effect(() => ctx.mediaStore.registerOwnerScope(ownerKind, () => undefined), 'attachment image project scope')
  const migrations: readonly ModuleMigration[] = [imageIndex, {
    version: 2,
    up(db) {
      // 在同一事务中接管 v1 的本机引用，避免旧附件在升级后失去 GC 保护。
      const rows = db.all(`SELECT r.id, r.media_id, r.owner_id FROM media_runtime_refs r
        JOIN attachment_images a ON a.media_id=r.media_id AND a.attachment_id=r.owner_id
        WHERE r.owner_kind=? AND r.role='image'`, [ownerKind])
      for (const row of rows) {
        if (typeof row.owner_id !== 'string' || typeof row.id !== 'string') {
          throw new AttachmentError('图片附件引用无效。', 'INVALID_ATTACHMENT_REF')
        }
        ctx.mediaStore.ref(MediaObjectIdSchema.parse(row.media_id), imageOwner(row.owner_id), db)
        db.run('DELETE FROM media_runtime_refs WHERE id=?', [row.id])
      }
    },
  }]
  ctx.effect(() => ctx.huaDb.registerMigrations('attachment_images', migrations), 'attachment image index')
}

function matches(object: MediaObject, ref: ImageAttachmentRef): boolean {
  return ref.attachmentId === `sha256:${object.sha256}` && object.mime === ref.mediaType
    && object.bytes === ref.bytes && object.width === ref.width && object.height === ref.height
}

/** 媒体库按内容去重。只有索引和保留引用一起提交后，调用方才能发布附件。 */
export async function publish(ctx: Context, { data, ref }: PreparedImageFile): Promise<void> {
  try {
    const object = await ctx.mediaStore.importStream(new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(data)
        controller.close()
      },
    }), { purpose: 'chat_attachment', mimeHint: ref.mediaType })
    if (!matches(object, ref)) {
      throw new AttachmentError('媒体库返回的图片与附件不符。', 'ATTACHMENT_CORRUPT')
    }
    ctx.huaDb.transaction(db => {
      ctx.mediaStore.ref(object.id, imageOwner(ref.attachmentId), db)
      const now = Date.now()
      db.run(`INSERT INTO attachment_images(media_id, attachment_id, created_at, updated_at) VALUES(?,?,?,?)
        ON CONFLICT(attachment_id) DO UPDATE SET media_id=excluded.media_id, updated_at=excluded.updated_at
        WHERE media_id!=excluded.media_id`, [object.id, ref.attachmentId, now, now])
    })
  } catch (error) {
    if (isAttachmentError(error)) throw error
    throw new AttachmentError('无法保存图片附件。', 'ATTACHMENT_WRITE_FAILED', { cause: error })
  }
}

/**
 * 显式读取并校验原件。仅当媒体索引没有该引用时查找旧本机原件。
 * @param ctx - 已挂载媒体库与附件索引的 Host。
 * @param ref - 会话中持久化的图片引用。
 * @param legacyRoot - 旧本机 provider 的版本化附件目录。
 * @param decode - 桌面图片解码子进程。
 * @param signal - 可取消本机或媒体库读取。
 * @returns 校验后的原件字节与原引用。
 */
export async function read(ctx: Context, ref: ImageAttachmentRef, legacyRoot: string,
  decode: ReturnType<typeof attachmentDecoder>, signal?: AbortSignal): Promise<StoredImageAttachment> {
  signal?.throwIfAborted()
  if (!/^sha256:[a-f0-9]{64}$/.test(ref.attachmentId)) {
    throw new AttachmentError('图片附件引用无效。', 'INVALID_ATTACHMENT_REF')
  }
  try {
    const row = ctx.huaDb.read(db => db.get('SELECT media_id FROM attachment_images WHERE attachment_id=?', [ref.attachmentId]))
    if (!row) {
      if (!decode) return await readImageFile(legacyRoot, ref, signal)
      return await decode({ method: 'readImageFile', args: [legacyRoot, ref], maxBytes: ref.bytes, signal }, results.stored)
    }
    const id = MediaObjectIdSchema.parse(row.media_id)
    const { object, stream } = await ctx.mediaStore.open(id, undefined, signal)
    if (!matches(object, ref)) {
      await stream.cancel()
      throw new AttachmentError('图片元数据与附件引用不符。', 'ATTACHMENT_CORRUPT')
    }
    const hash = createHash('sha256')
    const chunks: Uint8Array[] = []
    let bytes = 0
    for await (const chunk of stream) {
      signal?.throwIfAborted()
      hash.update(chunk)
      bytes += chunk.byteLength
      chunks.push(chunk)
    }
    signal?.throwIfAborted()
    if (bytes !== ref.bytes || hash.digest('hex') !== object.sha256) {
      throw new AttachmentError('图片附件完整性校验失败。', 'ATTACHMENT_CORRUPT')
    }
    return { ref, data: Buffer.concat(chunks, bytes) }
  } catch (error) {
    signal?.throwIfAborted()
    if (isAttachmentError(error)) throw error
    if (error instanceof MediaError && (error.code === 'HUA_MEDIA_NOT_FOUND' || error.code === 'HUA_MEDIA_FILE_MISSING')) {
      throw new AttachmentError('找不到图片附件原件。', 'ATTACHMENT_NOT_FOUND', { cause: error })
    }
    throw new AttachmentError('无法读取图片附件。', 'ATTACHMENT_READ_FAILED', { cause: error })
  }
}
