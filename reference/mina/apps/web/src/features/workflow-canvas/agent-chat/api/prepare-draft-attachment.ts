import { isTextDocument } from '@mina/contracts/modules/media/document-text'
import { uploadLargeMedia, uploadMediaObject } from '../../api/media-mutations'
import { isVideoMimeType, REFERENCE_VIDEO_MAX_SECONDS } from '../domain/chat-attachments'
import type { AgentChatDraftAttachment } from '../store/agent-chat-ui-store'
import { prepareChatAttachment } from './chat-client'

export async function prepareDraftAttachment(
  attachment: AgentChatDraftAttachment,
  threadId: string | undefined,
  workflowId: string | undefined,
  patch: (values: Partial<AgentChatDraftAttachment>) => void,
) {
  patch({ error: undefined, status: attachment.mediaObject ? 'parsing' : 'uploading' })
  const video = !attachment.mediaObject && attachment.file && isVideoMimeType(attachment.file.type)
  if (video) {
    const seconds = await videoDurationSeconds(attachment.file!)
    if (seconds !== undefined && seconds > REFERENCE_VIDEO_MAX_SECONDS + 1) throw new VideoTooLongError(REFERENCE_VIDEO_MAX_SECONDS / 60)
  }
  const mediaObject = attachment.mediaObject ?? (video
    ? await uploadLargeMedia(attachment.file!, { kind: 'video', purpose: 'chat_attachment' })
    : await uploadMediaObject(attachment.file!, { purpose: 'chat_attachment', ...(workflowId ? { workflowId } : {}) })).item
  patch({ mediaObject })
  if (mediaObject.kind !== 'image' && isTextDocument(attachment.fileName, mediaObject.mimeType ?? attachment.mimeType)) {
    if (!threadId) throw new Error('Chat thread is not ready. Retry once the conversation has loaded.')
    patch({ status: 'parsing' })
    const prepared = await prepareChatAttachment(threadId, { mediaObjectId: mediaObject.id, name: attachment.fileName })
    patch({ extracted: prepared.extracted, status: 'ready' })
  } else patch({ status: 'ready' })
}

/** A video longer than an agent analyses; the caller words it for the person. */
export class VideoTooLongError extends Error {
  constructor(readonly minutes: number) { super(`A reference video can be at most ${minutes} minutes long.`) }
}

/** The video's length as the browser reads it, or undefined when it cannot. */
const videoDurationSeconds = (file: File): Promise<number | undefined> => new Promise(resolve => {
  if (typeof document === 'undefined') { resolve(undefined); return }
  const url = URL.createObjectURL(file)
  const element = document.createElement('video')
  const done = (value: number | undefined) => { URL.revokeObjectURL(url); resolve(value) }
  element.preload = 'metadata'
  element.onloadedmetadata = () => done(Number.isFinite(element.duration) ? element.duration : undefined)
  element.onerror = () => done(undefined)
  setTimeout(() => done(undefined), 8_000)
  element.src = url
})
