import type { ChatMessage, ChatMessagePart } from '@mina/contracts/modules/chat'
import { Link } from '@tanstack/react-router'
import { memo, useMemo, useState } from 'react'
import { ChevronDown, FileText, Loader2, RefreshCw, TriangleAlert } from 'lucide-react'
import { Streamdown } from 'streamdown'
import { Button } from '@mina/ui/components/button'
import { cn } from '@mina/ui/lib/utils'

import { useGenerationSettingsStore } from '../../store/generation-settings-store'
import { useMessages } from '../../../../app/i18n-provider'
import { ChatDocumentAttachment } from './ChatDocumentAttachment'
import { MediaImage } from '../../../../components/media/MediaImage'
import { ImageClickPreview } from '../../../../components/media/ImageClickPreview'
import { RunConfirmationCard } from '../../../../components/agent/RunConfirmationCard'
import { mediaObjectContentUrl } from '../../../../lib/media-url'
import { agentMarkdownSecurityProps } from '../../../chat-core/domain/agent-markdown-security'
import { agentChainTitle, assetOperationLabel } from '../domain/agent-chain-label'
import {
  agentChainKeyForMessage,
  isTextAuthoringChain,
  shouldShowDocumentOutputActions,
  shouldShowTextOutputActions,
} from '../domain/agent-output-policy'
import { formatAttachmentBytes } from '../domain/chat-attachments'
import { chatValidationDetailKeys, getChatErrorMessage, isChatModelUnavailable, isChatConnectionConfigurationError, isOwnConnectionFailure } from '../domain/chat-error-message'
import { createChatMessage, pinWorkflowStoryboard } from '../api/chat-client'
import { appendPromptModuleSuggestion } from '../api/agent-client'
import { useAgentChatUiStore } from '../store/agent-chat-ui-store'
import { settleTimeline, type AgentRunTimeline as AgentRunTimelineModel } from '../plan/run-timeline-store'
import { planSectionForEpisode } from '../plan/agent-plan-card-view'
import { AgentDocumentProgress } from './AgentDocumentProgress'
import { AgentDocumentArtifactCard } from './AgentDocumentArtifactCard'
import { AgentPlanCard } from './AgentPlanCard'
import { AgentOutputActions } from './AgentOutputActions'
import { AgentRunTimeline } from './AgentRunTimeline'
import { NodeFormProposalCard } from './NodeFormProposalCard'
import { ShotRevisionCard } from './ShotRevisionCard'
import { QualityReviewCard } from './QualityReviewCard'
import { AgentModelProgress } from './AgentModelProgress'
import { ModelFailureDetails } from '../../../../components/ai/ModelCallProgress'
import { MembershipRecoveryActions } from '../../../growth/components/membership-recovery-actions'
import { membershipBlockOf } from '../../../growth/domain/membership-recovery'

interface AgentMessageBubbleProps {
  autoProjectPlans?: boolean
  highlighted?: boolean | undefined
  message: ChatMessage
  onRetryAssistantMessage?: (messageId: string) => void
  planEpisodeId?: string | undefined
  retryingMessageId?: string
  timeline?: AgentRunTimelineModel | undefined
  workflowId?: string | undefined
}

const assistantTextClassName = 'min-w-0 w-full overflow-hidden break-words text-caption leading-6 text-foreground'
const userTextClassName = 'ml-auto grid w-fit max-w-[88%] min-w-0 gap-2 overflow-hidden rounded-md bg-muted px-3 py-2 text-caption leading-6 break-words whitespace-pre-wrap text-foreground'
const agentEventClassName = 'grid min-w-0 w-full gap-1.5 text-xs leading-5 text-muted-foreground'
const collapsedUserTextLength = 180
const taskPartTypes = new Set<ChatMessagePart['type']>([
  'asset_changes',
  'document',
  'handoff',
  'plan',
  'run_confirmation',
  'node_form_proposal',
])

function AgentMessageBubbleView({
  autoProjectPlans = false,
  highlighted,
  message,
  onRetryAssistantMessage,
  planEpisodeId,
  retryingMessageId,
  timeline: liveTimeline,
  workflowId,
}: AgentMessageBubbleProps) {
  const m = useMessages()
  const isUser = message.role === 'user'
  const isAssistant = message.role === 'assistant'
  const isStreaming = message.status === 'streaming'
  const settled = message.status !== 'streaming' && message.status !== 'retrying'
  const timeline = useMemo(() => liveTimeline && settled ? settleTimeline(liveTimeline) : liveTimeline, [liveTimeline, settled])
  const hasAssistantText = message.parts.some((part) => part.type === 'text' && part.text.trim().length > 0)
  const hasTaskResult = message.parts.some((part) => taskPartTypes.has(part.type))
  const runningSteps = timeline?.steps.some((step) => step.state === 'running') ?? false
  const chainKey = agentChainKeyForMessage(message, timeline)
  const isTextAuthoringRun = isTextAuthoringChain(chainKey)
  const hasStructuredWorkStep = timeline?.steps.some((step) => step.stepId !== 'chain.generate') ?? false
  const documentProgress = isAssistant && timeline?.steps.some(step => step.data?.documentOperation)
  const shouldShowDocumentProgress = documentProgress && !message.parts.some(part => part.type === 'document')
  const shouldShowTimeline = Boolean(
    isAssistant &&
    timeline &&
    !isTextAuthoringRun && !documentProgress &&
    (
      hasTaskResult ||
      hasStructuredWorkStep ||
      timeline.steps.length > 1 ||
      timeline.steps.some((step) => step.state === 'failed') ||
      (
        runningSteps &&
        timeline.steps.some((step) => step.stepId !== 'chain.generate')
      )
    ),
  )
  const shouldShowTypingDots = isAssistant && isStreaming && !hasAssistantText && !shouldShowTimeline && !shouldShowDocumentProgress
  return (
    <article
      className={cn(
        'grid w-full max-w-full min-w-0',
        isUser ? 'justify-items-end py-1' : 'justify-items-start gap-2 py-1.5',
        highlighted && 'rounded-md bg-surface-container-high ring-1 ring-border',
      )}
      data-agent-message-id={message.id}
      data-agent-role={message.role}
    >
      {isStreaming && Boolean(message.stream?.offset) && <p className="text-xs text-muted-foreground">{m.chat_stream_tail_notice()}</p>}
      <div className={cn('grid w-full min-w-0 gap-2', isUser ? 'justify-items-end' : 'justify-items-start')}>
        {isAssistant ? <AgentModelProgress message={message} timeline={timeline} /> : null}
        {isAssistant && chainKey && !shouldShowTimeline && !documentProgress ? (
          <div
            className="flex min-w-0 items-center gap-1.5 text-micro text-foreground-quaternary"
            data-agent-chain-key={chainKey}
          >
            <span className="shrink-0">{m.workflow_canvas_agent_timeline_chain()}</span>
            <span className="min-w-0 truncate font-medium text-foreground-secondary">
              {assetOperationLabel(m, timeline?.steps) ?? agentChainTitle(m, chainKey)}
            </span>
          </div>
        ) : null}
        {shouldShowDocumentProgress && timeline ? <AgentDocumentProgress message={message} timeline={timeline} /> : null}
        {shouldShowTimeline && timeline ? (
          <AgentRunTimeline chainKey={chainKey} timeline={timeline} />
        ) : null}
        {message.parts.map((part, index) => {
          if (isAssistant && part.type === 'text' && part.text.trim().length === 0) {
            return null
          }
          return (
            <AgentMessagePart
              assistant={isAssistant}
              autoProjectPlans={autoProjectPlans}
              key={`${message.id}:${index}`}
              messageId={message.id}
              messageParts={message.parts}
              threadId={message.threadId}
              {...(workflowId ? { workflowId } : {})}
              partIndex={index}
              chainKey={chainKey}
              {...(planEpisodeId ? { planEpisodeId } : {})}
              {...(onRetryAssistantMessage ? { onRetryAssistantMessage } : {})}
              part={part}
              retrying={retryingMessageId === message.id}
              streaming={isStreaming}
              user={isUser}
            />
          )
        })}
        {shouldShowTypingDots ? <TypingDots /> : null}
      </div>
    </article>
  )
}


function TypingDots() {
  const m = useMessages()

  return (
    <div
      aria-label={m.workflow_canvas_agent_preparing()}
      className="flex h-7 items-center gap-1.5 px-0.5 text-foreground-quaternary"
      role="status"
    >
      <span className="size-1.5 animate-bounce rounded-full bg-current [animation-delay:-0.24s]" />
      <span className="size-1.5 animate-bounce rounded-full bg-current [animation-delay:-0.12s]" />
      <span className="size-1.5 animate-bounce rounded-full bg-current" />
    </div>
  )
}

function AgentMessagePart({
  assistant,
  autoProjectPlans,
  chainKey,
  messageId,
  messageParts,
  partIndex,
  onRetryAssistantMessage,
  part,
  retrying,
  planEpisodeId,
  streaming,
  threadId,
  user,
  workflowId,
}: {
  assistant: boolean
  autoProjectPlans: boolean
  chainKey?: string | undefined
  messageId: string
  messageParts: ChatMessagePart[]
  partIndex: number
  onRetryAssistantMessage?: (messageId: string) => void
  part: ChatMessagePart
  planEpisodeId?: string | undefined
  retrying: boolean
  streaming: boolean
  threadId: string
  user: boolean
  workflowId?: string | undefined
}) {
  const m = useMessages()
  const [actionPending, setActionPending] = useState(false)
  const [pinned, setPinned] = useState(false)
  const [suggestionSaved, setSuggestionSaved] = useState(false)
  const [actionError, setActionError] = useState<string>()
  const [confirmed, setConfirmed] = useState(false)
  const stageBinding = useAgentChatUiStore((state) => state.stageBinding)
  const openStageArtifact = useAgentChatUiStore((state) => state.openStageArtifact)
  if (part.type === 'quality_review') return <QualityReviewCard report={part} messageId={messageId} threadId={threadId}
    parts={messageParts} episodeId={planEpisodeId} streaming={streaming} />
  if (part.type === 'split_rules') return <p className="text-xs text-muted-foreground">{part.instructions ? m.studio_split_rules_saved() : m.studio_split_default_rules()}</p>
  if (part.type === 'text') {
    if (assistant) {
      const showOutputActions = shouldShowTextOutputActions({ chainKey, text: part.text })
      return (
        <div className="grid w-full min-w-0 gap-1.5">
          <div className={assistantTextClassName}>
            <Streamdown
              className="mina-wc-agent-markdown space-y-2.5"
              controls={{
                code: { copy: true, download: false },
                mermaid: false,
                table: { copy: true, download: false, fullscreen: false },
              }}
              {...agentMarkdownSecurityProps}
              caret="circle"
              dir="auto"
              isAnimating={streaming}
              mode={streaming ? 'streaming' : 'static'}
            >
              {part.text}
            </Streamdown>
          </div>
          {showOutputActions && !stageBinding ? (
            <AgentOutputActions
              insertTitle={outputNodeTitle(m, chainKey)}
              text={part.text}
            />
          ) : null}
        </div>
      )
    }
    return (
      user
        ? <UserTextMessage text={part.text} />
        : <div className={assistantTextClassName}>{part.text}</div>
    )
  }
  if (part.type === 'image') {
    return (
      <ImageClickPreview alt={part.alt ?? ''} source={{ type: 'media', media: { mediaObjectId: part.mediaObjectId, url: `mina://media/${part.mediaObjectId}` } }}>
        <button type="button" aria-label={part.alt || m.workflow_canvas_image()} className={cn('block w-full cursor-zoom-in rounded-md focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring', user ? 'max-w-[80%]' : 'max-w-full')}>
          <MediaImage alt={part.alt ?? ''} className="max-h-72 w-full rounded-md border border-border object-contain" source={{ type: 'media', media: { mediaObjectId: part.mediaObjectId, url: `mina://media/${part.mediaObjectId}` } }} />
        </button>
      </ImageClickPreview>
    )
  }
  if (part.type === 'file') {
    if (part.extractedRef || part.extracted) return <ChatDocumentAttachment part={part} user={user} threadId={threadId} messageId={messageId} partIndex={partIndex} />
    return (
      <a
        className={cn(
          'flex w-full items-center gap-2 rounded-sm border border-border bg-background px-2 py-1.5 text-caption text-foreground-secondary hover:bg-accent',
          user ? 'max-w-[88%] justify-self-end' : 'max-w-full',
        )}
        href={mediaObjectContentUrl(part.mediaObjectId)}
        rel="noreferrer"
        target="_blank"
      >
        <FileText aria-hidden="true" className="size-4 flex-none text-foreground-quaternary" />
        <span className="min-w-0 flex-1 truncate">{part.name}</span>
        {formatAttachmentBytes(part.byteSize) ? (
          <span className="flex-none text-xs text-foreground-quaternary">{formatAttachmentBytes(part.byteSize)}</span>
        ) : null}
      </a>
    )
  }
  if (part.type === 'document' && part.videoSync && part.landing?.kind === 'committed') {
    return <ShotRevisionCard part={part} threadId={threadId} {...(planEpisodeId ? { episodeId: planEpisodeId } : {})} />
  }
  if (part.type === 'document' && (stageBinding?.documentTarget || (openStageArtifact && (part.landing || part.batch)))) {
    return <AgentDocumentArtifactCard messageId={messageId} part={part} partIndex={partIndex} />
  }
  if (part.type === 'document') {
    return (
      <section className={agentEventClassName}>
        <div className="flex min-h-7 items-center justify-between gap-2">
          <div className="flex min-w-0 items-center gap-1.5 text-xs font-medium text-foreground-secondary">
            <FileText aria-hidden className="size-3.5 flex-none text-foreground-quaternary" />
            <span className="truncate">{outputNodeTitle(m, chainKey, part.protocol)}</span>
            {stageBinding?.documentTarget ? (
              // In the workbench this document is already the current
              // version of a story document, not something to insert.
              <span className="flex-none rounded-sm bg-muted px-1.5 py-0.5 text-micro font-medium text-muted-foreground">
                {m.series_studio_document_saved()}
              </span>
            ) : null}
          </div>
          {shouldShowDocumentOutputActions(part.text) && !stageBinding ? (
            <AgentOutputActions
              insertTitle={outputNodeTitle(m, chainKey, part.protocol)}
              text={part.text}
            />
          ) : null}
        </div>
        <pre className="max-h-72 overflow-y-auto rounded-sm border border-border bg-muted px-3 py-2 whitespace-pre-wrap break-words font-mono text-xs leading-5 text-foreground-secondary">
          {part.text}
        </pre>
        {assistant && workflowId && chainKey === 'writing.storyboard' && !stageBinding ? (
          <Button
            className="h-7 justify-self-start px-2"
            disabled={actionPending || pinned}
            onClick={() => {
              setActionPending(true)
              void pinWorkflowStoryboard(workflowId, part.text)
                .then(() => setPinned(true))
                .catch(() => undefined)
                .finally(() => setActionPending(false))
            }}
            size="xs"
            type="button"
            variant="outline"
          >
            {pinned
              ? m.series_studio_pin_storyboard_success()
              : actionPending
                ? m.series_studio_pin_storyboard_running()
                : m.series_studio_pin_storyboard_action()}
          </Button>
        ) : null}
        {part.changes && part.changes.length > 0 ? (
          <ul className="grid gap-1 text-xs text-muted-foreground">
            {part.changes.map((change) => (
              <li key={change.shotId}>{change.shotId}</li>
            ))}
          </ul>
        ) : null}
      </section>
    )
  }
  if (part.type === 'plan') {
    const section = planSectionForEpisode(part, planEpisodeId)
    return <AgentPlanCard autoProject={autoProjectPlans} part={part} threadId={threadId} {...(section ? { section } : {})} />
  }
  if (part.type === 'asset_changes') {
    return (
      <div className={agentEventClassName}>
        <span>
          {m.workflow_canvas_agent_asset_changes_summary({
            applied: part.applied.length,
            rejected: part.rejected.length,
          })}
        </span>
        {part.applied.length > 0 ? (
          <div className="grid gap-1 rounded-sm bg-muted p-2">
            <span className="font-medium text-foreground-secondary">{m.workflow_canvas_agent_asset_applied()}</span>
            <ul className="grid gap-1">
              {part.applied.map((item, index) => (
                <li className="grid gap-0.5" key={`${item.op}:${item.assetRef ?? item.variantRef ?? index}`}>
                  <code className="break-words text-micro text-foreground-secondary">
                    {item.op === 'merge_asset' && item.sourceRefKey && item.targetRefKey
                      ? `${item.op}: @${item.sourceRefKey} → @${item.targetRefKey}`
                      : item.op === 'link_identity' && item.alias && item.targetRefKey
                        ? `${item.op}: ${item.alias} → @${item.targetRefKey}`
                        : `${item.op}${item.assetRef ? `: @${item.assetRef}` : ''}${item.variantRef ? `: @${item.variantRef}` : ''}`}
                  </code>
                  {item.reason ? <span className="break-words text-muted-foreground">{item.reason}</span> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {part.rejected.length > 0 ? (
          <div className="grid gap-1 rounded-sm border border-destructive/20 bg-destructive/5 p-2">
            <span className="font-medium text-foreground-secondary">{m.workflow_canvas_agent_asset_rejected()}</span>
            <ul className="grid gap-1">
              {part.rejected.map((item, index) => (
                <li className="grid gap-0.5" key={`${item.op}:${item.assetRef ?? item.variantRef ?? index}`}>
                  <code className="break-words text-micro text-foreground-secondary">
                    {item.op === 'merge_asset' && item.sourceRefKey && item.targetRefKey
                      ? `${item.op}: @${item.sourceRefKey} → @${item.targetRefKey}`
                      : item.op === 'link_identity' && item.alias && item.targetRefKey
                        ? `${item.op}: ${item.alias} → @${item.targetRefKey}`
                        : `${item.op}${item.assetRef ? `: @${item.assetRef}` : ''}${item.variantRef ? `: @${item.variantRef}` : ''}`}
                  </code>
                  {item.reason ? <span className="break-words text-destructive">{item.reason}</span> : null}
                </li>
              ))}
            </ul>
          </div>
        ) : null}
        {part.refRewrites && part.refRewrites.length > 0 ? (
          <div className="grid gap-1 rounded-sm border border-warning/30 bg-warning/10 p-2">
            <span className="font-medium text-foreground-secondary">{m.workflow_canvas_agent_asset_ref_rewrites()}</span>
            <ul className="grid gap-0.5">
              {part.refRewrites.map((rewrite) => (
                <li key={`${rewrite.fromRefKey}:${rewrite.toRefKey}`}>
                  <code className="break-words text-micro">@{rewrite.fromRefKey} → @{rewrite.toRefKey}</code>
                </li>
              ))}
            </ul>
            <span className="text-muted-foreground">{m.workflow_canvas_agent_asset_ref_rewrites_hint()}</span>
          </div>
        ) : null}
        {part.unresolved && part.unresolved.length > 0 ? (
          <div className="grid gap-1 rounded-sm bg-muted p-2">
            <span className="font-medium text-foreground-secondary">
              {m.workflow_canvas_agent_asset_unresolved({ count: part.unresolved.length })}
            </span>
            <ul className="grid gap-0.5">
              {part.unresolved.map((item) => <li key={item}>{item}</li>)}
            </ul>
          </div>
        ) : null}
        <Button
          className="h-7 justify-self-start px-2"
          onClick={() => useAgentChatUiStore.getState().setAssetsPanelOpen(true)}
          size="xs"
          type="button"
          variant="outline"
        >
          {m.workflow_canvas_agent_view_assets()}
        </Button>
      </div>
    )
  }
  if (part.type === 'episode_changes') {
    return (
      <div className={agentEventClassName}>
        <span>
          {m.workflow_canvas_agent_episode_changes_summary({
            created: part.created.length,
            skipped: part.skipped.length,
          })}
        </span>
        {part.skipped.length > 0 ? (
          // Existing episodes are visible as protected, append-only work.
          <ul className="grid gap-0.5 text-xs text-muted-foreground">
            {part.skipped.map((item) => (
              <li key={item.episodeNumber}>
                {m.workflow_canvas_agent_episode_skipped({ number: item.episodeNumber })}
              </li>
            ))}
          </ul>
        ) : null}
      </div>
    )
  }
  if (part.type === 'run_confirmation') {
    return (
      <div className="grid w-full gap-2">
        <RunConfirmationCard
          affected={part.affected}
          selectTargets={part.selectTargets}
          {...(part.assetMerges ? { assetMerges: part.assetMerges } : {})}
          estimatedModelCalls={part.estimatedModelCalls}
          imagelessAssets={part.imagelessAssets}
          onConfirm={(targetIds) => {
              if (actionPending || confirmed) return
              setActionError(undefined)
              setActionPending(true)
              void createChatMessage(threadId, {
                clientMessageId: `confirm:${messageId}:${partIndex}`,
                chainKey: part.chainKey,
                ...(part.documentTarget ? { documentTarget: part.documentTarget } : stageBinding?.documentTarget ? { documentTarget: stageBinding.documentTarget } : {}),
                runIntent: targetIds ? { mode: 'revise', targetIds } : part.runIntent,
                parts: [...(part.confirmImages?.length === 32 ? [] : [{
                  type: 'text' as const,
                  text: part.confirmText ?? 'Confirm the diagnosed targets and continue.',
                }]), ...(part.confirmImages ?? []).map(({ mediaObjectId, alt }) => ({
                  type: 'image' as const, mediaObjectId, ...(alt ? { alt } : {}),
                }))],
              }).then(() => setConfirmed(true)).catch(error => setActionError(error instanceof Error ? error.message : m.series_studio_flow_action_failed())).finally(() => setActionPending(false))
          }}
          pending={actionPending}
          submitted={confirmed}
          staleAfterRun={part.staleAfterRun}
          title={part.title}
        />
        {actionError ? <p className="text-xs text-destructive" role="alert">{actionError}</p> : null}
        {part.promptModuleSuggestion ? (
          <Button
            disabled={actionPending || suggestionSaved}
            onClick={() => {
              setActionPending(true)
              void appendPromptModuleSuggestion(part.promptModuleSuggestion!)
                .then(() => setSuggestionSaved(true))
                .catch(() => undefined)
                .finally(() => setActionPending(false))
            }}
            size="xs"
            type="button"
            variant="outline"
          >
            {suggestionSaved
              ? m.workflow_canvas_prompt_rule_saved()
              : m.workflow_canvas_prompt_rule_save()}
          </Button>
        ) : null}
      </div>
    )
  }
  if (part.type === 'handoff') {
    return (
      <section className="grid w-full min-w-0 gap-2 rounded-md border border-border bg-surface-container-low p-3 text-xs">
        <p className="text-muted-foreground">{part.reason}</p>
        <Button
          className="h-7 justify-self-start px-2"
          onClick={() => {
            const store = useAgentChatUiStore.getState()
            store.setStageBinding({ chainKey: part.chainKey, runIntent: { mode: 'generate' } })
            store.setDraftText(part.suggestedText ?? part.reason)
            store.openChat()
          }}
          size="xs"
          type="button"
          variant="outline"
        >
          {m.agent_chat_handoff_action({ chain: agentChainTitle(m, part.chainKey) })}
        </Button>
      </section>
    )
  }
  if (part.type === 'node_form_proposal') {
    return <NodeFormProposalCard part={part} />
  }
  if (part.type === 'style_change') return <p className="text-xs text-muted-foreground">v{part.fromVersion} → v{part.toVersion}</p>
  // Free chat's own parts never reach canvas conversations.
  if (part.type === 'output_ref' || part.type === 'compress_request' || part.type === 'reference_summary') return null
  if (part.type === 'canvas_nodes') {
    // The selection the message was about, as chips; the facts themselves are for the model.
    return (
      <div className={cn('flex flex-wrap gap-1', user ? 'justify-end' : undefined)} aria-label={m.canvas_assistant_message_nodes()}>
        {part.nodes.map(node => (
          <span className="inline-flex max-w-48 items-center gap-1 rounded-sm border border-border bg-muted/40 px-1.5 py-0.5 text-micro text-muted-foreground" key={node.id}>
            <span className="truncate">{node.title}</span>
          </span>
        ))}
      </div>
    )
  }
  // A reference another domain renders; a canvas conversation shows only its plain reading.
  if (part.type === 'ref') return part.label ? <p className="text-xs text-muted-foreground">{part.label}</p> : null
  const retryable = part.retryable === true && part.retryState !== 'retrying'
  const showRetrying = retrying || part.retryState === 'retrying'
  // A refusal on the account's own keys arrives as an application failure naming its domain code.
  const membershipBlock = membershipBlockOf(typeof part.params?.domainCode === 'string' ? part.params.domainCode : part.code)
  const retry = retryable && onRetryAssistantMessage ? () => onRetryAssistantMessage(messageId) : undefined
  // A failure on the person's own connection: switching or fixing it is theirs to do, next to retrying.
  const ownConnection = !membershipBlock && isOwnConnectionFailure(part)
  return (
    <div className="grid w-full min-w-0 gap-0.5 text-caption leading-6" role="alert">
      <div className="flex min-w-0 items-start gap-2 text-destructive">
        <span className="flex h-6 flex-none items-center">
          {showRetrying ? (
            <Loader2 aria-hidden="true" className="size-3.5 animate-spin" />
          ) : (
            <TriangleAlert aria-hidden="true" className="size-3.5" />
          )}
        </span>
        <span className="min-w-0 break-words">{getChatErrorMessage(part, m)}</span>
      </div>
      <ModelFailureDetails data={part.params} />
      {part.params?.domainCode === 'LANGUAGE_MODEL_UNAVAILABLE' ? <div className="ml-5 py-1 text-xs text-muted-foreground">
        {part.params.scope === 'thread' ? m.model_defaults_current_conversation()
          : part.params.scope === 'workflow' || part.params.scope === 'project' ? (part.params.scope === 'project' && typeof part.params.projectId === 'string'
            ? <Button asChild size="xs" variant="link"><Link to="/studio/$projectId" params={{ projectId: part.params.projectId }} search={{ stage: 'models' }}>{m.model_defaults_configure_workspace()}</Link></Button>
            : <Button size="xs" variant="link" onClick={() => useGenerationSettingsStore.getState().setOpen(true)}>{m.model_defaults_configure_workspace()}</Button>)
          : <Button asChild size="xs" variant="link"><Link to="/account/agent">{m.model_defaults_configure()}</Link></Button>}
      </div> : isChatModelUnavailable(part) ? <div className="ml-5 py-1">
        <Button asChild size="xs" variant="link"><Link to="/account/agent">{m.model_defaults_open_preferences()}</Link></Button>
      </div> : isChatConnectionConfigurationError(part) ? <div className="ml-5 py-1">
        <Button asChild size="xs" variant="link"><Link to="/account/ai-credentials" target="_blank" rel="noopener noreferrer">{m.studio_configure_connection()}</Link></Button>
      </div> : null}
      {part.messageKey && chatValidationDetailKeys.includes(part.messageKey) && (part.params?.reason ?? part.message) ? <details className="ml-5 text-xs text-muted-foreground">
        <summary className="cursor-pointer py-1">{m.chat_storyboard_validation_details()}</summary>
        <p className="whitespace-pre-wrap break-words">{String(part.params?.reason ?? part.message)}</p>
      </details> : null}
      {membershipBlock || retry || ownConnection ? <div className={cn('flex min-w-0 flex-wrap items-center gap-2', membershipBlock && 'ml-5 py-1')}>
      {membershipBlock ? <MembershipRecoveryActions block={membershipBlock} size="xs" onRetry={retry} /> : null}
      {retry ? (
        <Button
          className="h-7 justify-self-start px-2 text-xs font-medium text-muted-foreground hover:bg-accent hover:text-foreground [&_svg]:size-3.5"
          disabled={retrying}
          onClick={retry}
          size="xs"
          type="button"
          variant="ghost"
        >
          {retrying ? (
            <Loader2 aria-hidden="true" className="animate-spin" />
          ) : (
            <RefreshCw aria-hidden="true" />
          )}
          {m.workflow_canvas_agent_retry()}
        </Button>
      ) : null}
      {ownConnection ? (
        <Button asChild className="h-7 px-2 text-xs text-muted-foreground" size="xs" variant="link">
          <Link to="/account/ai-credentials" target="_blank" rel="noopener noreferrer">{m.agent_stop_open_connections()}</Link>
        </Button>
      ) : null}
      </div> : null}
    </div>
  )
}

const outputNodeTitle = (
  m: ReturnType<typeof useMessages>,
  chainKey: string | undefined,
  protocol?: string,
): string => {
  if (protocol === 'storyboard' || chainKey === 'writing.storyboard') {
    return m.agent_chain_writing_storyboard_title()
  }
  if (chainKey === 'writing.screenplay') {
    return m.agent_chain_writing_screenplay_title()
  }
  if (chainKey === 'writing.novel') {
    return m.agent_chain_writing_novel_title()
  }
  return protocol ?? m.workflow_canvas_agent_output_default_title()
}

function UserTextMessage({ text }: { text: string }) {
  const m = useMessages()
  const [expanded, setExpanded] = useState(false)
  const shouldCollapse = text.length > collapsedUserTextLength || text.split(/\r?\n/).length > 4
  const toggleLabel = expanded
    ? m.workflow_canvas_agent_collapse_message()
    : m.workflow_canvas_agent_expand_message()
  return (
    <div className={userTextClassName}>
      <div className={cn(!expanded && shouldCollapse && 'line-clamp-4')}>
        {text}
      </div>
      {shouldCollapse ? (
        <button
          className="inline-flex items-center gap-1 justify-self-end text-xs font-medium text-muted-foreground hover:text-foreground"
          onClick={() => setExpanded((value) => !value)}
          type="button"
        >
          {toggleLabel}
          <ChevronDown aria-hidden="true" className={cn('size-3 transition-transform', expanded && 'rotate-180')} />
        </button>
      ) : null}
    </div>
  )
}

export const AgentMessageBubble = memo(AgentMessageBubbleView)
