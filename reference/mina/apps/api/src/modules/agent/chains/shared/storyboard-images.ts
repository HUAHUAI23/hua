import type { ModelMessage } from 'ai'
import type { GenerateAssistantMessageInput } from '../../../chat/assistant-responder'
import { ClassifiedChatAssistantError, toClassification } from '../../../chat/chat-error-classifier'
import type { ChainRuntimeDeps } from '../../core/chain-module'
import { latestUserMessage, runLocale } from '../../core/runtime/messages'

export const storyboardRequestImages = (input: GenerateAssistantMessageInput) =>
  latestUserMessage(input.history)?.parts.filter(part => part.type === 'image') ?? []

/** A visual revision must never silently proceed using only attachment metadata. */
export async function storyboardImageMessages(deps: Pick<ChainRuntimeDeps, 'attachmentReader'>,
  input: GenerateAssistantMessageInput, analysisOnly = true): Promise<ModelMessage[]> {
  const images = storyboardRequestImages(input)
  if (!images.length) return []
  try {
    const attachments = latestUserMessage(input.history)!.parts.filter(part => part.type === 'image' || part.type === 'file')
    const expectedImages = attachments.filter(part => part.type === 'image' || part.mimeType?.startsWith('image/')).length
    const content = await deps.attachmentReader.toUserContent(input.accountId, attachments)
    if (typeof content === 'string' || content.filter(part => part.type === 'image'
      || (part.type === 'file' && part.mediaType.startsWith('image/'))).length !== expectedImages) {
      throw new Error('Incomplete storyboard images')
    }
    return [{ role: 'user', content: [{ type: 'text', text:
      'Visual references attached to the current request follow. A storyboard grid is reference material, not replacement shot IDs or permission to add/delete shots. Match panels to the selected stable shot IDs using labels, order and the current story. Never treat a panel count as a target shot number or apply every panel to each shot. Preserve the current story where a panel correspondence is uncertain; do not invent a correspondence. In a per-shot production call, use only details belonging to the CURRENT SOURCE SHOT.'
        + (analysisOnly ? ' These images are analysis references, not new video task media inputs.' : ''),
    }, ...content] }]
  } catch {
    const reason = runLocale(input) === 'zh-Hans'
      ? '未能完整读取本次参考图片，分镜正文和视频节点均未修改。请重新上传可读取的图片后重试。'
      : 'The reference images could not all be read. The storyboard and video nodes are unchanged. Upload readable images and retry.'
    throw new ClassifiedChatAssistantError({ ...toClassification('CHAT_ASSISTANT_RESPONSE_FAILED', reason),
      origin: 'application', message: reason, messageKey: 'chat_error_storyboard_validation', params: { reason },
      retryable: true, automaticRetryable: false })
  }
}
