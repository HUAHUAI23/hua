/** 保存会话图片和其他媒体附件，并转换可用的模型输入。 */
import type { Context } from '@deepseek-ai/cordis'
import type { ModelModality, ContentBlock } from '@deepseek-ai/dsh-llm'
import {
  AttachmentStore,
  type ImageAttachmentLimits,
  type ImageAttachmentRef,
  type SaveImageAttachment,
  type StoredImageAttachment,
} from '@deepseek-ai/dsh-attachment'
import { Config, imageAdmission } from './admission.ts'
import { publish, read, registerImages } from './images.ts'
import { saveMedia, toModelInput, type MediaAttachmentRef, type SaveMediaAttachment } from './media.ts'

export { Config }
export type { MediaAttachmentRef, SaveMediaAttachment }

declare module '@deepseek-ai/cordis' {
  interface Context {
    mediaAttachments: {
      saveMedia(input: SaveMediaAttachment): Promise<MediaAttachmentRef>
      toModelInput(
        ref: MediaAttachmentRef | ImageAttachmentRef,
        inputModalities: readonly ModelModality[] | undefined,
        signal?: AbortSignal,
      ): Promise<readonly ContentBlock[]>
    }
  }
}

/** 挂载到 ctx.attachments，所有批次共享当前实例的解码并发额度。 */
export class MediaAttachmentStore extends AttachmentStore {
  static inject = ['huaDb', 'mediaStore', 'mediaDerive']
  static Config = Config

  private readonly config: Config
  readonly imageLimits: ImageAttachmentLimits
  private readonly admission: ReturnType<typeof imageAdmission>

  constructor(ctx: Context, config: Config) {
    super(ctx)
    this.config = config
    ctx.effect(() => ctx.provide('mediaAttachments', this), 'media attachment operations')
    registerImages(ctx)
    this.admission = imageAdmission(config)
    this.imageLimits = this.admission.limits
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
    return read(this.ctx, ref, signal)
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
  ): Promise<readonly ContentBlock[]> {
    return toModelInput(this.ctx, ref, inputModalities, this.config, signal)
  }
}

export default MediaAttachmentStore
