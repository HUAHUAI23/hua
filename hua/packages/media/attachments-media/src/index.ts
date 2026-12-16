/** 以媒体库原件保存 Harness 图片附件。 */
import type { Context } from '@deepseek-ai/cordis'
import {
  AttachmentStore,
  type ImageAttachmentLimits,
  type ImageAttachmentRef,
  type SaveImageAttachment,
  type StoredImageAttachment,
} from '@deepseek-ai/dsh-attachment'
import { Config, imageAdmission } from './admission.ts'
import { publish, read, registerImages } from './images.ts'

export { Config }

/** 挂载到 ctx.attachments，所有批次共享当前实例的解码并发额度。 */
export class MediaAttachmentStore extends AttachmentStore {
  static inject = ['huaDb', 'mediaStore']
  static Config = Config

  readonly imageLimits: ImageAttachmentLimits
  private readonly admission: ReturnType<typeof imageAdmission>

  constructor(ctx: Context, config: Config) {
    super(ctx)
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
}

export default MediaAttachmentStore
