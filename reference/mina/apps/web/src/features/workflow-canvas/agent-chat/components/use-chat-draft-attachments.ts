import { useRef, useState } from 'react'
import { useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { prepareDraftAttachment, VideoTooLongError } from '../api/prepare-draft-attachment'
import { attachmentTextTooLarge, chatAttachmentLimit, draftAttachmentsToMessageParts, formatAttachmentBytes, planChatAttachmentFiles } from '../domain/chat-attachments'
import type { AgentChatDraftAttachment } from '../store/agent-chat-ui-store'

export function useChatDraftAttachments(threadId?: string, workflowId?: string) {
  const m = useMessages()
  const [attachments, setAttachments] = useState<AgentChatDraftAttachment[]>([])
  const current = useRef(attachments)
  const update = (change: (items: AgentChatDraftAttachment[]) => AgentChatDraftAttachment[]) => {
    current.current = change(current.current)
    setAttachments(current.current)
  }
  const upload = (attachment: AgentChatDraftAttachment) => {
    if (!attachment.file) return
    const patch = (values: Partial<AgentChatDraftAttachment>) => update(items => items.map(item => item.id === attachment.id ? { ...item, ...values } : item))
    void prepareDraftAttachment(attachment, threadId, workflowId, patch)
      .catch(error => patch({ error: error instanceof VideoTooLongError ? m.agent_reference_video_too_long({ minutes: error.minutes }) : getErrorMessage(error, m.workflow_canvas_agent_upload_failed()), status: 'error' }))
  }
  const attach = (files: FileList | File[]) => {
    const plan = planChatAttachmentFiles({ currentAttachmentCount: current.current.length, files: Array.from(files), hasTextPart: true, idFactory: () => crypto.randomUUID() })
    update(items => [...items, ...plan.map(item => item.status === 'upload' ? item.attachment : {
      ...item.attachment,
      error: item.error === 'limit'
        ? m.workflow_canvas_agent_attachment_limit({ count: chatAttachmentLimit(true) })
        : m.workflow_canvas_agent_attachment_too_large({ size: formatAttachmentBytes(item.maxBytes) ?? '' }),
    })])
    for (const item of plan) if (item.status === 'upload') upload(item.attachment)
  }
  return {
    attach, attachments,
    attachMedia: (mediaObject: NonNullable<AgentChatDraftAttachment['mediaObject']>, fileName: string) => {
      if (current.current.length >= chatAttachmentLimit(true)) throw new Error(m.workflow_canvas_agent_attachment_limit({ count: chatAttachmentLimit(true) }))
      if (mediaObject.status !== 'ready' || mediaObject.kind !== 'image') throw new Error(m.canvas_assets_attach_failed())
      if (current.current.some(item => item.mediaObject?.id === mediaObject.id)) return
      update(items => [...items, { id: crypto.randomUUID(), fileName, mediaObject, mimeType: mediaObject.mimeType ?? 'image/png', size: mediaObject.byteSize, status: 'ready' }])
    },
    parts: draftAttachmentsToMessageParts(attachments),
    uploading: attachments.some(item => item.status === 'uploading' || item.status === 'parsing'),
    blocked: attachments.some(item => item.status !== 'ready') || attachmentTextTooLarge(attachments),
    tooLarge: attachmentTextTooLarge(attachments),
    remove: (id: string) => update(items => items.filter(item => item.id !== id)),
    removeSubmitted: (ids: Set<string>) => update(items => items.filter(item => !ids.has(item.id))),
    retry: upload,
  }
}
