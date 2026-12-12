import { createHash } from 'node:crypto'
import type { ScriptAttachment, ScriptAttachmentRef } from '@mina/contracts/modules/screenwriting'
import { DOCUMENT_MAX_BYTES, DOCUMENT_TOTAL_TEXT, documentTextParserKey } from '@mina/contracts/modules/media/document-text'
import { attachmentTextNotFound, type AttachmentTextRepository } from '../media/attachment-text.repository'
import { extractDocumentText } from '../../lib/documents/extract-document-text'
import { HttpError } from '../../lib/http/http-error'
import type { MediaObjectService } from '../media/media-object.service'
import { prepareImageForModel, type ModelImage } from '../chat/model-image'

const MAX_BYTES = DOCUMENT_MAX_BYTES
const fail = (code: string, message: string) => new HttpError(422, code, { fallbackMessage: message })
const sha = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex')
type AttachmentMedia = Pick<MediaObjectService, 'getReadyMediaObject' | 'readBody' | 'createReadUrl'>
export class ScriptAttachmentService {
  constructor(private readonly media: AttachmentMedia, private readonly texts?: AttachmentTextRepository) {}

  async readStored(accountId: string, item: ScriptAttachment) {
    if (item.kind !== 'text') throw attachmentTextNotFound()
    if (item.textRef) {
      if (!this.texts) throw attachmentTextNotFound()
      return this.texts.read(accountId, item.mediaObjectId, item.textRef, item.contentHash)
    }
    if (!item.text) throw attachmentTextNotFound()
    return { text: item.text, ...(item.pages === undefined ? {} : { pages: item.pages }) }
  }

  async prepare(accountId: string, refs: ScriptAttachmentRef[], withPreview = false) {
    if (refs.length > 6 || new Set(refs.map(ref => ref.mediaObjectId)).size !== refs.length) throw fail('SCRIPT_ATTACHMENT_COUNT', '每条消息最多包含 6 个不同的附件。')
    const items: Array<ScriptAttachment & { previewUrl?: string }> = []
    const images: Array<ModelImage & { name: string }> = []
    let totalText = 0
    for (const ref of refs) {
      const media = await this.media.getReadyMediaObject(accountId, ref.mediaObjectId)
      if (media.byteSize > MAX_BYTES) throw fail('SCRIPT_ATTACHMENT_TOO_LARGE', '单个附件不能超过 8 MB。')
      const sourceHash = media.checksum && /^[a-f0-9]{64}$/.test(media.checksum) ? media.checksum : undefined
      // Text can reuse a server-verified immutable source; images still need bytes.
      const body = media.kind === 'image' || !sourceHash || !this.texts
        ? await this.media.readBody(accountId, ref.mediaObjectId, MAX_BYTES) : undefined
      const contentHash = body ? sha(body) : sourceHash!
      if (sourceHash && sourceHash !== contentHash) throw fail('SCRIPT_ATTACHMENT_CHANGED', '附件内容已变化，请重新上传并确认。')
      if (ref.contentHash && ref.contentHash !== contentHash) throw fail('SCRIPT_ATTACHMENT_CHANGED', '附件内容已变化，请重新上传并确认。')
      const mimeType = media.mimeType ?? 'application/octet-stream'
      const base = { mediaObjectId: media.id, name: ref.name, contentHash, mimeType, byteSize: body?.byteLength ?? media.byteSize }
      if (media.kind === 'image') {
        if (!['image/png', 'image/jpeg', 'image/webp', 'image/gif'].includes(mimeType)) throw fail('SCRIPT_ATTACHMENT_IMAGE_TYPE', '请将图片转换为 PNG、JPEG、WebP 或 GIF。')
        const image = await prepareImageForModel({ data: body!, mediaType: mimeType }, { maxBytes: 2 * 1024 * 1024 })
        if (!image) throw fail('SCRIPT_ATTACHMENT_IMAGE_LIMIT', '图片无法压缩到模型可读取的大小，请缩小后重试。')
        images.push({ ...image, name: ref.name })
        items.push({ ...base, kind: 'image', ...(withPreview ? { previewUrl: await this.media.createReadUrl(accountId, media.id) } : {}) })
      } else {
        const parserKey = documentTextParserKey(ref.name, mimeType)
        let textRef = ref.textRef ?? await this.texts?.find({ accountId, mediaObjectId: media.id, sourceHash: contentHash, parserKey })
        if (textRef && !this.texts) throw attachmentTextNotFound()
        let parsed
        if (textRef) parsed = await this.texts!.read(accountId, media.id, textRef, contentHash)
        else {
          const bytes = body ?? await this.media.readBody(accountId, media.id, MAX_BYTES)
          if (sha(bytes) !== contentHash) throw fail('SCRIPT_ATTACHMENT_CHANGED', '附件内容已变化，请重新上传并确认。')
          parsed = await extractDocumentText(bytes, ref.name, mimeType)
          textRef = await this.texts?.save({ accountId, mediaObjectId: media.id, sourceHash: contentHash, parserKey, document: parsed })
        }
        totalText += parsed.text.length
        if (totalText > DOCUMENT_TOTAL_TEXT) throw fail('ATTACHMENT_TOTAL_TEXT_LIMIT', '本条消息的附件文字不能超过 20 万字符，请分批发送。')
        items.push({ ...base, kind: 'text', ...parsed, ...(textRef ? { textRef } : {}) })
      }
    }
    return { items, images }
  }
}
