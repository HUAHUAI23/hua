import type { CreateChatMessageInput } from '@mina/contracts/modules/chat'
import type { MediaObject } from '@mina/contracts/modules/media/media-object'
import { DOCUMENT_MAX_BYTES, DOCUMENT_TOTAL_TEXT, isTextDocument } from '@mina/contracts/modules/media/document-text'

import type { AgentChatDraftAttachment } from '../store/agent-chat-ui-store'

export const CHAT_MESSAGE_PART_LIMIT = 32

export const isImageMimeType = (mimeType: string | undefined): boolean =>
  Boolean(mimeType?.startsWith('image/'))

/**
 * What the assistant can actually read, not what the uploader can carry.
 *
 * An image is shrunk to fit before it is sent to the model, so its ceiling is
 * simply how much of an original the server is willing to read. Anything else
 * has to arrive small enough to travel inside the model call as it is: above
 * this it reached the conversation as a line of metadata, which looked to the
 * person who attached it exactly like a model that ignored their file.
 */
export const CHAT_IMAGE_MAX_BYTES = 40 * 1024 * 1024
export const CHAT_FILE_MAX_BYTES = DOCUMENT_MAX_BYTES
/**
 * A video is not read by the conversation model: it goes straight to storage as an agent's
 * reference video, which the server caps on its own (`MINA_REFERENCE_VIDEO_MAX_BYTES`).
 */
export const CHAT_VIDEO_MAX_BYTES = 1024 * 1024 * 1024
/** The longest reference video an agent analyses. */
export const REFERENCE_VIDEO_MAX_SECONDS = 600

export const isVideoMimeType = (mimeType: string | undefined): boolean =>
  Boolean(mimeType?.startsWith('video/'))

export const attachmentTextTooLarge = (attachments: AgentChatDraftAttachment[]) =>
  attachments.reduce((total, item) => total + (item.extracted?.text.length ?? 0), 0) > DOCUMENT_TOTAL_TEXT

export const chatAttachmentMaxBytes = (mimeType: string | undefined): number =>
  isImageMimeType(mimeType) ? CHAT_IMAGE_MAX_BYTES : isVideoMimeType(mimeType) ? CHAT_VIDEO_MAX_BYTES : CHAT_FILE_MAX_BYTES

export type ChatAttachmentPolicy = 'any' | 'images' | 'documents' | 'none'

export const isDraftAttachmentAllowed = (
  attachment: AgentChatDraftAttachment,
  policy: ChatAttachmentPolicy,
): boolean => {
  if (policy === 'none') {
    return false
  }
  if (policy === 'any') {
    return true
  }
  if (policy === 'documents' && isTextDocument(attachment.fileName, attachment.mediaObject?.mimeType ?? attachment.mimeType)) return true
  return attachment.mediaObject?.kind === 'image' ||
    isImageMimeType(attachment.mediaObject?.mimeType ?? attachment.mimeType)
}

export const filterDraftAttachmentsForPolicy = (
  attachments: AgentChatDraftAttachment[],
  policy: ChatAttachmentPolicy,
): AgentChatDraftAttachment[] => attachments.filter((attachment) =>
  isDraftAttachmentAllowed(attachment, policy))

export const formatAttachmentBytes = (value: number | undefined): string | undefined => {
  if (value === undefined) {
    return undefined
  }
  if (value < 1024) {
    return `${value} B`
  }
  if (value < 1024 * 1024) {
    return `${Math.round(value / 102.4) / 10} KB`
  }
  return `${Math.round(value / 1024 / 102.4) / 10} MB`
}

const attachmentMediaObject = (attachment: AgentChatDraftAttachment): MediaObject => {
  if (!attachment.mediaObject) {
    throw new Error('Ready attachment is missing media object.')
  }
  return attachment.mediaObject
}

export const readyDraftAttachments = (
  attachments: AgentChatDraftAttachment[],
): AgentChatDraftAttachment[] =>
  attachments.filter((attachment) => attachment.status === 'ready' && attachment.mediaObject)

export const draftAttachmentsToMessageParts = (
  attachments: AgentChatDraftAttachment[],
): CreateChatMessageInput['parts'] =>
  readyDraftAttachments(attachments).map((attachment) => {
    const mediaObject = attachmentMediaObject(attachment)
    return mediaObject.kind === 'image'
      ? { type: 'image' as const, mediaObjectId: mediaObject.id, alt: attachment.fileName }
      : { type: 'file' as const, mediaObjectId: mediaObject.id, name: attachment.fileName }
  })

export type ChatAttachmentPlanError = 'limit' | 'size'

export type PlannedChatAttachment =
  | {
      attachment: AgentChatDraftAttachment
      file: File
      status: 'upload'
    }
  | {
      attachment: AgentChatDraftAttachment
      error: ChatAttachmentPlanError
      /** The ceiling this file ran into, so the message can name it. */
      maxBytes?: number
      status: 'error'
    }

export const chatAttachmentLimit = (hasTextPart: boolean): number =>
  hasTextPart ? CHAT_MESSAGE_PART_LIMIT - 1 : CHAT_MESSAGE_PART_LIMIT

export const planChatAttachmentFiles = (input: {
  currentAttachmentCount: number
  files: readonly File[]
  hasTextPart: boolean
  idFactory: () => string
  maxBytes?: number
}): PlannedChatAttachment[] => {
  const maxAttachments = chatAttachmentLimit(input.hasTextPart)
  let acceptedCount = input.currentAttachmentCount

  return input.files.map((file) => {
    const maxBytes = input.maxBytes ?? chatAttachmentMaxBytes(file.type)
    const attachmentBase = {
      fileName: file.name || 'attachment',
      file,
      id: input.idFactory(),
      mimeType: file.type || 'application/octet-stream',
      size: file.size,
    }
    if (acceptedCount >= maxAttachments) {
      return {
        attachment: {
          ...attachmentBase,
          status: 'error' as const,
        },
        error: 'limit' as const,
        status: 'error' as const,
      }
    }
    if (file.size > maxBytes) {
      return {
        attachment: {
          ...attachmentBase,
          status: 'error' as const,
        },
        error: 'size' as const,
        maxBytes,
        status: 'error' as const,
      }
    }
    acceptedCount += 1
    return {
      attachment: {
        ...attachmentBase,
        status: 'uploading' as const,
      },
      file,
      status: 'upload' as const,
    }
  })
}
