/** 保存会话图片和其他媒体附件，并转换可用的模型输入。 */
import { join } from 'node:path'
import type { Context } from '@deepseek-ai/cordis'
import type { ModelModality, ImageBlock, TextBlock } from '@deepseek-ai/dsh-llm'
import {
  AttachmentStore,
  AttachmentId,
  type ImageAttachmentLimits,
  type ImageAttachmentRef,
  type ImageRequestTarget,
  type RequestImageAttachment,
  type SaveImageAttachment,
  type StoredImageAttachment,
  type StagedPromptMedia,
} from '@deepseek-ai/dsh-attachment'
import { readRequestImageFile } from '@deepseek-ai/dsh-attachment-local'
import { dshCachePath, resolveDshHome } from '@deepseek-ai/dsh-home-paths'
import { results } from './decoder.ts'
import { Config, imageAdmission } from './admission.ts'
import { publish, read, registerImages } from './images.ts'
import { MediaError } from '@hua/media-store'
import { MEDIA_TYPES, readAll, saveMedia, toModelInput, type MediaAttachmentRef, type SaveMediaAttachment } from './media.ts'

export { Config }
export type { MediaAttachmentRef, SaveMediaAttachment }

declare module '@deepseek-ai/cordis' {
  interface Context {
    mediaAttachments: Pick<MediaAttachmentStore, 'saveMedia' | 'toModelInput' | 'hasVideo' | 'readText'>
  }
}

/** 挂载到 ctx.attachments，所有批次共享当前实例的解码并发额度。 */
export class MediaAttachmentStore extends AttachmentStore {
  static inject = ['huaDb', 'mediaStore', 'mediaDerive']
  static Config = Config

  private readonly config: Config
  private readonly legacyRoot: string
  private readonly requestCacheRoot: string
  override readonly promptMedia: NonNullable<AttachmentStore['promptMedia']>
  readonly imageLimits: ImageAttachmentLimits
  private readonly admission: ReturnType<typeof imageAdmission>

  constructor(ctx: Context, config: Config) {
    super(ctx)
    this.config = config
    const dshHome = resolveDshHome(config.dshHome)
    this.legacyRoot = join(dshHome, 'attachments', 'v1')
    this.requestCacheRoot = dshCachePath({ dshHome }, 'attachments')
    registerImages(ctx)
    this.admission = imageAdmission(config, ctx.mediaStore.imageRuntime)
    ctx.effect(() => () => this.admission.dispose(), 'attachment image admission')
    this.imageLimits = this.admission.limits
    ctx.provide('mediaAttachments', this)
    this.promptMedia = {
      maxBytes: config.maxAttachmentBytes,
      stage: async input => {
        const mediaType = MEDIA_TYPES.find(type => type === input.mediaType)
        if (!mediaType) throw new MediaError('HUA_MEDIA_UNSUPPORTED_TYPE')
        const ref = await ctx.mediaAttachments.saveMedia({ ...input, mediaType })
        const object = ctx.mediaStore.get(ref.mediaId)
        if (!object) throw new MediaError('HUA_MEDIA_UNAVAILABLE')
        return {
          type: 'media',
          file: { attachmentId: AttachmentId(`sha256:${object.sha256}`), name: ref.name, bytes: ref.bytes },
          project: images => ctx.mediaAttachments.toModelInput(ref, images ? ['text', 'image'] : ['text']),
          accepted: sessionId => {
            const role = ref.mediaType.startsWith('video/') ? 'video' : ref.mediaType.startsWith('text/') ? 'text' : undefined
            if (role) {
              ctx.mediaStore.ref(ref.mediaId, { kind: 'chat_attachment', id: sessionId, role })
            }
          },
        }
      },
    }
  }

  /**
   * @param sessionId - 对话接收上传回执时的会话。
   * @param mediaId - 已存储的视频。
   * @returns 是否存在该会话已接收的视频引用。
   */
  hasVideo(sessionId: Parameters<StagedPromptMedia['accepted']>[0], mediaId: MediaAttachmentRef['mediaId']): boolean {
    return !!this.ctx.huaDb.read(db => db.get(`SELECT 1 FROM media_refs
      WHERE media_id=? AND owner_kind='chat_attachment' AND owner_id=? AND role='video' AND deleted_at IS NULL`, [mediaId, sessionId]))
  }

  /**
   * @param sessionId - 已接收文本的对话。
   * @param mediaId - 文字附件 ID。
   * @param signal - 调用中断信号。
   * @returns 未按模型预算截断的原文，未授权时不读取媒体。
   */
  async readText(sessionId: Parameters<StagedPromptMedia['accepted']>[0], mediaId: MediaAttachmentRef['mediaId'], signal: AbortSignal): Promise<string | undefined> {
    const accepted = this.ctx.huaDb.read(db => db.get(`SELECT 1 FROM media_refs
      WHERE media_id=? AND owner_kind='chat_attachment' AND owner_id=? AND role='text' AND deleted_at IS NULL`, [mediaId, sessionId]))
    if (!accepted) return undefined
    const object = this.ctx.mediaStore.get(mediaId)
    if (!object) throw new MediaError('HUA_MEDIA_UNAVAILABLE')
    const bytes = await readAll(this.ctx, { mediaId, bytes: object.bytes }, signal)
    return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes)
  }

  async validateImage(input: SaveImageAttachment): Promise<void> {
    await this.admission.prepare(input)
  }

  async saveImage(input: SaveImageAttachment): Promise<ImageAttachmentRef> {
    const image = await this.admission.prepare(input)
    await publish(this.ctx, image)
    return image.ref
  }

  override async saveImages(inputs: readonly SaveImageAttachment[]): Promise<readonly ImageAttachmentRef[]> {
    this.validateImageBatch(inputs)
    const images = await Promise.all(inputs.map(input => this.admission.prepare(input)))
    const published = new Set<string>()
    for (const image of images) {
      if (published.has(image.ref.attachmentId)) continue
      await publish(this.ctx, image)
      published.add(image.ref.attachmentId)
    }
    return images.map(image => image.ref)
  }

  readImage(ref: ImageAttachmentRef, signal?: AbortSignal): Promise<StoredImageAttachment> {
    return read(this.ctx, ref, this.legacyRoot, this.admission.decode, signal)
  }

  override async readImageRequest(
    ref: ImageAttachmentRef,
    target: ImageRequestTarget,
    signal?: AbortSignal,
  ): Promise<RequestImageAttachment> {
    signal?.throwIfAborted()
    return this.admission.run(async () => {
      const image = await this.readImage(ref, signal)
      const policy = {
        minShrinkFactor: this.config.requestImageMinShrinkFactor,
        byteHeadroom: this.config.requestImageByteHeadroom,
      }
      if (this.admission.decode) return this.admission.decode({
        method: 'readRequestImageFile', args: [this.requestCacheRoot, { ref: image.ref }, target, policy],
        data: image.data, maxBytes: target.maxImageBytes, signal,
      }, results.request)
      return readRequestImageFile(this.requestCacheRoot, image, target, policy, signal)
    })
  }

  /**
   * Store video, audio, text, Markdown, or PDF bytes under a media-library ID.
   * @param input - source bytes, declared media type, and optional display name.
   * @returns durable media identity and probed metadata.
   */
  saveMedia(input: SaveMediaAttachment): Promise<MediaAttachmentRef> {
    return saveMedia(this.ctx, input, this.config)
  }

  /**
   * Convert a durable image or media attachment to deterministic blocks supported by one model route.
   * @param ref - durable image or media identity.
   * @param inputModalities - capabilities advertised by the selected model route.
   * @param signal - optional cancellation for reads and video derivation.
   * @returns persisted image blocks and bounded text metadata in model input order.
   */
  toModelInput(
    ref: MediaAttachmentRef | ImageAttachmentRef,
    inputModalities: readonly ModelModality[] | undefined,
    signal?: AbortSignal,
  ): Promise<readonly (TextBlock | ImageBlock)[]> {
    return toModelInput(this.ctx, ref, inputModalities, this.config, signal)
  }
}

export default MediaAttachmentStore
