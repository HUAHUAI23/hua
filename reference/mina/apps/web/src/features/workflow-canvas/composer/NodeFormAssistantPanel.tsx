import * as uiMessages from '@mina/i18n/messages'
/** 节点表单 AI 修订会话的面板本体，供浮层与对话框两种容器复用。 */
import { useMemo, useRef, useState, type ReactNode } from 'react'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { Button } from '@mina/ui/components/button'
import { Textarea } from '@mina/ui/components/textarea'
import { Images, Loader2, Paperclip, Send, WandSparkles } from 'lucide-react'
import type { CreateChatMessageInput } from '@mina/contracts/modules/chat'
import type { NodeFormSnapshot } from '@mina/contracts/modules/canvas/node-form-revise'
import { DOCUMENT_ACCEPT, isTextDocument } from '@mina/contracts/modules/media/document-text'

import { useI18n, useMessages } from '../../../app/i18n-provider'
import { useCanvasStore } from '../store/canvas-store'
import { getErrorMessage } from '../../../lib/http'
import { createChatMessage } from '../agent-chat/api/chat-client'
import { chatKeys } from '../agent-chat/api/chat-keys'
import { useAgentChatEvents } from '../agent-chat/api/use-agent-chat-events'
import { useAgentChatThread } from '../agent-chat/api/use-agent-chat-thread'
import { AgentMessageCard } from '../agent-chat/components/AgentMessageCard'
import { AgentAttachmentChip } from '../agent-chat/components/AgentAttachmentChip'
import { useChatDraftAttachments } from '../agent-chat/components/use-chat-draft-attachments'
import { NodeFormProposalProvider } from '../agent-chat/components/node-form-proposal-context'
import {
  createOptimisticChatMessage,
  upsertChatMessage,
  type AgentChatMessageListCache,
} from '../../chat-core/domain/chat-message-cache'
import type { AgentChatSurface } from '../agent-chat/domain/chat-surface'
import { useNodeFormTarget, type NodeFormTargetRef } from '../assistant/node-form-target'
import { useCanvasAssistantStore } from '../assistant/assistant-store'
import { shotRefOfNode } from '@mina/contracts/modules/canvas/shot-bindings'

const nodeSurface: AgentChatSurface = {
  attachments: 'documents',
  chainKey: 'production.node_form_revise',
  kind: 'node',
  showChainPicker: false,
  showThreadHistory: true,
}

const contextParamText = (params: Record<string, unknown>): string =>
  Object.entries(params)
    .slice(0, 3)
    .map(([key, value]) => `${key}: ${typeof value === 'string' ? value : JSON.stringify(value)}`)
    .join(' · ')

function NodeFormContextBar({ snapshot }: { snapshot: NodeFormSnapshot }) {
  const m = useMessages()
  const { locale } = useI18n()
  const node = useCanvasStore(state => state.nodes.find(entry => entry.id === snapshot.nodeId))
  const bound = useCanvasStore(state => node?.data.nodeType === 'video_generation' && shotRefOfNode(state.shotBindings, node.id)?.role === 'video')
  const params = contextParamText(snapshot.params) || m.node_form_ai_context_default_params()
  return (
    <div
      aria-live="polite"
      className="grid min-w-0 gap-1 border-y border-border bg-muted/40 px-4 py-2 text-micro text-muted-foreground"
      title={m.node_form_ai_context({ count: snapshot.mediaSlots.length, model: snapshot.model, params })}
    >
      <div className="flex min-w-0 items-center gap-2">
        <Images aria-hidden="true" className="size-3.5 flex-none" />
        <span className="min-w-0 truncate">
          {m.node_form_ai_context({ count: snapshot.mediaSlots.length, model: snapshot.model, params })}
        </span>
      </div>
      <span className="leading-5">
        {bound ? (uiMessages.ui_this_node_is_linked_to_a_storyboard_shot_suggestions({}, { locale }))
          : snapshot.nodeId ? m.node_form_ai_context_scope_node() : m.node_form_ai_context_scope_draft()}
      </span>
    </div>
  )
}

function NodeFormChatComposer({
  draftKey,
  send,
  snapshot,
  threadId,
}: {
  /** Unsent text survives switching to another target and back. */
  draftKey: string
  send: ReturnType<typeof useNodeFormMessageSender>
  snapshot(): NodeFormSnapshot | undefined
  threadId?: string | undefined
}) {
  const m = useMessages()
  const text = useCanvasAssistantStore(state => state.drafts[draftKey] ?? '')
  const setText = (value: string | ((current: string) => string)) => {
    const store = useCanvasAssistantStore.getState()
    store.setDraft(draftKey, typeof value === 'function' ? value(store.drafts[draftKey] ?? '') : value)
  }
  const zh = useI18n().locale === 'zh-Hans'
  const [attachmentError, setAttachmentError] = useState('')
  const files = useChatDraftAttachments(threadId, snapshot()?.workflowId ?? '')
  const fileInput = useRef<HTMLInputElement>(null)
  const attachFiles = (input: FileList) => {
    if (send.isPending) return
    const allowed = Array.from(input).filter(file => file.type.startsWith('image/') || isTextDocument(file.name, file.type))
    setAttachmentError(allowed.length !== input.length ? (uiMessages.ui_supported_files_images_pdf_word_txt_and_markdown({}, { locale: zh ? "zh-Hans" : "en" })) : '')
    files.attach(allowed)
  }
  const submit = () => {
    const value = text.trim()
    const formTarget = snapshot()
    if (!threadId || !formTarget || (!value && !files.parts.length) || send.isPending || files.blocked) return
    const submittedIds = new Set(files.attachments.filter(file => file.status === 'ready').map(file => file.id))
    send.mutate({
      message: {
        chainKey: 'production.node_form_revise',
        clientMessageId: crypto.randomUUID(),
        formTarget,
        parts: [...(value ? [{ text: value, type: 'text' as const }] : []), ...files.parts],
      },
      threadId,
    }, {
      onSuccess: () => { setText(current => current.trim() === value ? '' : current); files.removeSubmitted(submittedIds) },
    })
  }
  return (
    <div className="grid min-w-0 overflow-hidden rounded-md border border-input bg-background transition-colors focus-within:ring-2 focus-within:ring-(--ring-soft)"
      onDragOver={event => { if (event.dataTransfer.types.includes('Files')) event.preventDefault() }}
      onDrop={event => { if (event.dataTransfer.files.length) { event.preventDefault(); attachFiles(event.dataTransfer.files) } }}
      onPaste={event => { if (event.clipboardData.files.length) { event.preventDefault(); attachFiles(event.clipboardData.files) } }}>
      {files.attachments.length ? <div className="flex gap-2 overflow-x-auto p-2">{files.attachments.map(attachment => <AgentAttachmentChip key={attachment.id} attachment={attachment} onRemove={() => files.remove(attachment.id)} onRetry={() => files.retry(attachment)} />)}</div> : null}
      <Textarea
        aria-label={m.node_form_ai_input_label()}
        autoFocus
        className="h-20 max-h-20 min-h-16 resize-none overflow-y-auto rounded-none border-0 bg-transparent px-3 py-2.5 text-caption leading-6 shadow-none hover:bg-transparent focus-visible:bg-transparent focus-visible:ring-0"
        onChange={(event) => setText(event.target.value)}
        onKeyDown={(event) => {
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            submit()
          }
        }}
        placeholder={m.node_form_ai_input_placeholder()}
        value={text}
      />
      <div className="flex min-h-9 items-center justify-between gap-2 border-t border-border px-2">
        <input accept={`image/*,${DOCUMENT_ACCEPT}`} className="hidden" multiple ref={fileInput} type="file" onChange={event => { if (event.target.files) attachFiles(event.target.files); event.target.value = '' }} />
        <Button aria-label={m.workflow_canvas_agent_add_attachment()} disabled={send.isPending} onClick={() => fileInput.current?.click()} size="icon-sm" type="button" variant="ghost"><Paperclip aria-hidden /></Button>
        <span className="min-w-0 flex-1 break-words text-micro text-destructive" role={send.isError || attachmentError || files.tooLarge ? 'alert' : undefined}>
          {files.tooLarge ? (uiMessages.ui_attachment_text_exceeds_200_000_characters_remove_some_files({}, { locale: zh ? "zh-Hans" : "en" })) : attachmentError || (send.isError ? getErrorMessage(send.error, m.workflow_canvas_agent_message_failed()) : '')}
        </span>
        <Button
          aria-label={m.node_form_ai_send()}
          className="size-7"
          disabled={!threadId || (!text.trim() && !files.parts.length) || send.isPending || files.blocked}
          onClick={submit}
          size="icon-sm"
          type="button"
        >
          {send.isPending || files.uploading ? <Loader2 aria-hidden="true" className="animate-spin" /> : <Send aria-hidden="true" />}
        </Button>
      </div>
    </div>
  )
}

const useNodeFormMessageSender = () => {
  const queryClient = useQueryClient()
  return useMutation({
    mutationFn: (input: { message: CreateChatMessageInput; threadId: string }) =>
      createChatMessage(input.threadId, input.message),
    onMutate: async (input) => {
      await queryClient.cancelQueries({ queryKey: chatKeys.messages(input.threadId) })
      const previous = queryClient.getQueryData<AgentChatMessageListCache>(chatKeys.messages(input.threadId))
      const orderIndex = (previous?.items.reduce((latest, message) => Math.max(latest, message.orderIndex), -1) ?? -1) + 1
      queryClient.setQueryData<AgentChatMessageListCache>(
        chatKeys.messages(input.threadId),
        (current) => upsertChatMessage(current, createOptimisticChatMessage(input.threadId, input.message, orderIndex)),
      )
      return { previous }
    },
    onError: (_error, input, context) => {
      queryClient.setQueryData(chatKeys.messages(input.threadId), context?.previous)
    },
    onSuccess: (response, input) => {
      queryClient.setQueryData<AgentChatMessageListCache>(
        chatKeys.messages(input.threadId),
        (current) => upsertChatMessage(current, response.item),
      )
    },
  })
}

/**
 * The node form's AI revision conversation. It fills whatever box it is
 * given — the canvas assistant's side panel, a column inside a dialog — so
 * the container decides the space and this only decides the content. It
 * reads the node from the canvas (or its open form), so it needs no form
 * of its own to be mounted.
 */
export function NodeFormAssistantPanel({
  active,
  closable = true,
  contextTop,
  onClose,
  target,
}: {
  active: boolean
  closable?: boolean
  /** Rendered above the form context line (the canvas assistant's scope bar). */
  contextTop?: ReactNode
  onClose(): void
  target: NodeFormTargetRef
}) {
  const m = useMessages()
  const formTarget = useNodeFormTarget(target)
  const snapshot = formTarget.current
  const workflowId = useCanvasStore(state => state.workflowId)
  const nodeId = target.kind === 'node' ? target.nodeId : undefined
  const scope = useMemo(() => ({
    ...(nodeId ? { nodeId } : {}),
    purpose: 'node_form' as const,
    workflowId,
  }), [nodeId, workflowId])
  const controller = useAgentChatThread(scope, active)
  useAgentChatEvents(active ? controller.activeThread?.id : undefined)
  const send = useNodeFormMessageSender()
  const nodeRunner = useCanvasAssistantStore(state => state.nodeRunner)
  const proposalController = useMemo(() => snapshot ? ({
    applyChanges: formTarget.applyChanges,
    regenerate: () => {
      const threadId = controller.activeThread?.id
      const latest = formTarget.snapshot()
      if (!threadId || !latest || send.isPending) return
      send.mutate({
        message: {
          chainKey: 'production.node_form_revise',
          clientMessageId: crypto.randomUUID(),
          formTarget: latest,
          parts: [{ text: m.node_form_ai_regenerate_instruction(), type: 'text' }],
        },
        threadId,
      })
    },
    regenerating: send.isPending,
    ...(nodeId && nodeRunner ? { run: () => nodeRunner(nodeId) } : {}),
    snapshot,
  }) : undefined, [controller.activeThread?.id, formTarget, m, nodeId, nodeRunner, send, snapshot])
  const draftKey = `node_form:${workflowId}:${nodeId ?? 'draft'}`

  const card = (
    <AgentMessageCard
      closable={closable}
      composer={<NodeFormChatComposer draftKey={draftKey} send={send} snapshot={formTarget.snapshot} threadId={controller.activeThread?.id} />}
      contextBar={<>{contextTop}{snapshot ? <NodeFormContextBar snapshot={snapshot} /> : null}</>}
      controller={controller}
      emptyState={(
        <div className="grid max-w-xs justify-items-center gap-3 text-center">
          <span className="grid size-10 place-items-center rounded-md bg-muted text-foreground-secondary">
            <WandSparkles aria-hidden="true" className="size-4" />
          </span>
          <span className="text-caption leading-5 text-muted-foreground">{m.node_form_ai_empty()}</span>
        </div>
      )}
      onClose={onClose}
      surface={nodeSurface}
      title={m.node_form_ai_title()}
    />
  )
  return proposalController ? <NodeFormProposalProvider value={proposalController}>{card}</NodeFormProposalProvider> : card
}
