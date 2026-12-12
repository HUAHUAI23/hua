import * as uiMessages from '@mina/i18n/messages'
import type { CreateChatMessageInput } from '@mina/contracts/modules/chat'
import type { ChainKey } from '@mina/contracts/modules/agent/chain'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { useCallback } from 'react'

import { useI18n, useMessages } from '../../../../app/i18n-provider'
import { getErrorMessage } from '../../../../lib/http'
import { prepareDraftAttachment } from '../api/prepare-draft-attachment'
import { useCanvasStore } from '../../store/canvas-store'
import { createChatMessage } from '../api/chat-client'
import { chatKeys } from '../api/chat-keys'
import {
  CHAT_FILE_MAX_BYTES,
  attachmentTextTooLarge,
  chatAttachmentLimit,
  draftAttachmentsToMessageParts,
  filterDraftAttachmentsForPolicy,
  formatAttachmentBytes,
  planChatAttachmentFiles,
  readyDraftAttachments,
  type ChatAttachmentPolicy,
} from '../domain/chat-attachments'
import {
  createOptimisticChatMessage,
  upsertChatMessage,
  type AgentChatMessageListCache,
} from '../../../chat-core/domain/chat-message-cache'
import { useAgentChatUiStore, type AgentChatDraftAttachment } from '../store/agent-chat-ui-store'

export interface AgentChatComposerController {
  attachFiles(files: FileList | File[]): void
  canSend: boolean
  closeComposer(): void
  draftAttachments: AgentChatDraftAttachment[]
  draftText: string
  hasUploading: boolean
  removeDraftAttachment(id: string): void
  retryAttachment(attachment: AgentChatDraftAttachment): void
  sendPending: boolean
  setDraftText(value: string): void
  submit(): void
  visibleError: string | undefined
}

export type AgentChatSubmission = CreateChatMessageInput

export interface AgentChatSubmissionBinding {
  fixedChainKey?: ChainKey | undefined
  selectedChainKey: ChainKey
  stageBinding?: {
    chainKey: ChainKey
    documentTarget?: CreateChatMessageInput['documentTarget']
    runIntent?: CreateChatMessageInput['runIntent']
  } | undefined
}

export const resolveAgentChatSubmissionBinding = ({
  fixedChainKey,
  selectedChainKey,
  stageBinding,
}: AgentChatSubmissionBinding) => {
  const chainKey = fixedChainKey ?? stageBinding?.chainKey ?? selectedChainKey
  const activeStageBinding = fixedChainKey && stageBinding?.chainKey !== fixedChainKey
    ? undefined
    : stageBinding
  return {
    chainKey,
    ...(activeStageBinding?.documentTarget ? { documentTarget: activeStageBinding.documentTarget } : {}),
    ...(activeStageBinding?.runIntent ? { runIntent: activeStageBinding.runIntent } : {}),
  }
}

export const useAgentChatComposer = (
  threadId: string | undefined,
  fixedChainKey?: ChainKey,
  attachmentPolicy: ChatAttachmentPolicy = 'any',
  onSubmitted?: (message: AgentChatSubmission) => void,
  canvasNodeIds?: readonly string[],
): AgentChatComposerController => {
  const m = useMessages()
  const zh = useI18n().locale === 'zh-Hans'
  const queryClient = useQueryClient()
  const closeComposer = useAgentChatUiStore((state) => state.closeComposer)
  const draftText = useAgentChatUiStore((state) => state.draftText)
  const draftAttachments = useAgentChatUiStore((state) => state.draftAttachments)
  const addDraftAttachment = useAgentChatUiStore((state) => state.addDraftAttachment)
  const clearDraft = useAgentChatUiStore((state) => state.clearDraft)
  const removeDraftAttachment = useAgentChatUiStore((state) => state.removeDraftAttachment)
  const setDraftText = useAgentChatUiStore((state) => state.setDraftText)
  const updateDraftAttachment = useAgentChatUiStore((state) => state.updateDraftAttachment)
  const scopedDraftAttachments = filterDraftAttachmentsForPolicy(draftAttachments, attachmentPolicy)

  const uploadAttachment = useCallback((attachment: AgentChatDraftAttachment) => {
    const workflowId = useCanvasStore.getState().hydratedWorkflowId ?? undefined
    void prepareDraftAttachment(attachment, threadId, workflowId, values => updateDraftAttachment(attachment.id, values))
      .catch((error) => {
        updateDraftAttachment(attachment.id, {
          error: getErrorMessage(error, m.workflow_canvas_agent_upload_failed()),
          status: 'error',
        })
      })
  }, [m, threadId, updateDraftAttachment])

  // Name the ceiling the file actually ran into: an image and a document are
  // held to different ones, and "too large" without a number is not advice.
  const attachmentErrorMessage = useCallback((error: 'limit' | 'size', maxBytes?: number) => {
    if (error === 'limit') {
      return m.workflow_canvas_agent_attachment_limit({
        count: chatAttachmentLimit(Boolean(draftText.trim())),
      })
    }
    return m.workflow_canvas_agent_attachment_too_large({
      size: formatAttachmentBytes(maxBytes ?? CHAT_FILE_MAX_BYTES) ?? '8 MB',
    })
  }, [draftText, m])

  const sendMutation = useMutation({
    mutationFn: async (input: { message: CreateChatMessageInput; threadId: string }) =>
      createChatMessage(input.threadId, input.message),
    onMutate: async (input) => {
      const submittedText = draftText
      const submittedAttachments = readyDraftAttachments(scopedDraftAttachments)
      await queryClient.cancelQueries({ queryKey: chatKeys.messages(input.threadId) })
      const previous = queryClient.getQueryData<AgentChatMessageListCache>(chatKeys.messages(input.threadId))
      const optimisticOrderIndex = (previous?.items.reduce(
        (latest, message) => Math.max(latest, message.orderIndex),
        -1,
      ) ?? -1) + 1
      queryClient.setQueryData<AgentChatMessageListCache>(
        chatKeys.messages(input.threadId),
        (current) => upsertChatMessage(
          current,
          createOptimisticChatMessage(input.threadId, input.message, optimisticOrderIndex),
        ),
      )
      clearDraft()
      return { previous, submittedAttachments, submittedText }
    },
    onError: (_error, input, context) => {
      queryClient.setQueryData(chatKeys.messages(input.threadId), context?.previous)
      const currentDraft = useAgentChatUiStore.getState()
      if (context && !currentDraft.draftText.trim() && currentDraft.draftAttachments.length === 0) {
        setDraftText(context.submittedText)
        for (const attachment of context.submittedAttachments) {
          addDraftAttachment(attachment)
        }
      }
    },
    onSuccess: (response, input) => {
      queryClient.setQueryData<AgentChatMessageListCache>(
        chatKeys.messages(input.threadId),
        (current) => upsertChatMessage(current, response.item),
      )
      // POST returns the user message. Read the assistant placeholder too, even if
      // its creation event was lost, so active-task polling can take over.
      void queryClient.invalidateQueries({ queryKey: chatKeys.messages(input.threadId) })
      onSubmitted?.(input.message)
    },
  })

  const attachFiles = useCallback((files: FileList | File[]) => {
    const planned = planChatAttachmentFiles({
      currentAttachmentCount: scopedDraftAttachments.length,
      files: Array.from(files),
      hasTextPart: Boolean(draftText.trim()),
      idFactory: () => crypto.randomUUID(),
    })
    for (const item of planned) {
      const attachment = item.status === 'error'
        ? { ...item.attachment, error: attachmentErrorMessage(item.error, item.maxBytes) }
        : item.attachment
      addDraftAttachment(attachment)
      if (item.status === 'upload') {
        uploadAttachment(item.attachment)
      }
    }
  }, [addDraftAttachment, attachmentErrorMessage, draftText, scopedDraftAttachments.length, uploadAttachment])

  const retryAttachment = useCallback((attachment: AgentChatDraftAttachment) => {
    if (!attachment.file) {
      return
    }
    updateDraftAttachment(attachment.id, { error: undefined, status: 'uploading' })
    uploadAttachment(attachment)
  }, [updateDraftAttachment, uploadAttachment])

  const submit = useCallback(() => {
    if (!threadId || sendMutation.isPending || scopedDraftAttachments.some(item => item.status !== 'ready') || attachmentTextTooLarge(scopedDraftAttachments)) {
      return
    }
    const text = draftText.trim()
    const readyAttachments = readyDraftAttachments(scopedDraftAttachments)
    if (!text && readyAttachments.length === 0) {
      return
    }
    const parts: CreateChatMessageInput['parts'] = [
      ...(text ? [{ type: 'text' as const, text }] : []),
      ...draftAttachmentsToMessageParts(readyAttachments),
    ]
    const { chainKey: selectedChainKey, stageBinding } = useAgentChatUiStore.getState()
    const submission = resolveAgentChatSubmissionBinding({ fixedChainKey, selectedChainKey, stageBinding })
    sendMutation.mutate({
      message: {
        ...(submission.chainKey !== 'conversation.general' ? { chainKey: submission.chainKey } : {}),
        ...(canvasNodeIds?.length ? { canvasNodeIds: [...canvasNodeIds] } : {}),
        clientMessageId: crypto.randomUUID(),
        ...(submission.documentTarget ? { documentTarget: submission.documentTarget } : {}),
        parts,
        ...(submission.runIntent ? { runIntent: submission.runIntent } : {}),
      },
      threadId,
    })
  }, [canvasNodeIds, draftText, fixedChainKey, scopedDraftAttachments, sendMutation, threadId])

  const hasUploading = scopedDraftAttachments.some((attachment) => attachment.status === 'uploading' || attachment.status === 'parsing')
  const hasReady = readyDraftAttachments(scopedDraftAttachments).length > 0
  const tooLarge = attachmentTextTooLarge(scopedDraftAttachments)
  const canSend = Boolean(threadId) && scopedDraftAttachments.every(item => item.status === 'ready') && !tooLarge && Boolean(draftText.trim() || hasReady)
  const visibleError = tooLarge ? (uiMessages.ui_attachment_text_exceeds_200_000_characters_remove_some_files_2({}, { locale: zh ? "zh-Hans" : "en" })) : sendMutation.isError
    ? getErrorMessage(sendMutation.error, m.workflow_canvas_agent_message_failed())
    : undefined

  return {
    attachFiles,
    canSend,
    closeComposer,
    draftAttachments: scopedDraftAttachments,
    draftText,
    hasUploading,
    removeDraftAttachment,
    retryAttachment,
    sendPending: sendMutation.isPending,
    setDraftText,
    submit,
    visibleError,
  }
}
