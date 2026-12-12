import * as uiMessages from '@mina/i18n/messages'
import { computeDocumentDiff } from '@mina/contracts/modules/diff/document'
import { useEffect,useMemo,useRef,useState } from 'react'
import type {
ScriptAttachment,
ScriptEpisode,
ScriptSessionArtifact,
ScriptSessionMessage,
ScriptStageRunStatus,
ScriptStageRun,
ScriptRunEvent,
ScriptStepRun,
ScriptStepRunOutput,
ScriptViolation,
ScriptRevisionDocumentState,
ScriptDocumentSummary,
} from '@mina/contracts/modules/screenwriting'
import { Check,Copy,FileText,Loader2,Paperclip,Pencil,RotateCcw,Send,X } from 'lucide-react'
import { Button } from '@mina/ui/components/button'
import { Textarea } from '@mina/ui/components/textarea'
import { Streamdown } from 'streamdown'
import { agentMarkdownSecurityProps } from '../../chat-core/domain/agent-markdown-security'
import { cn } from '@mina/ui/lib/utils'

import { useI18n,useMessages } from '../../../app/i18n-provider'
import { scriptDocumentLabel, scriptDocumentName } from '../domain/document-presentation'
import { canSendRevision,systemMessageText } from '../domain/session-presentation'
import { useScriptProposal,useScriptDocumentVersion } from '../hooks/use-screenwriting'
import { ScriptWorkProcess } from './ScriptWorkProcess'
import { useScriptAttachments } from '../hooks/use-script-attachments'
import { ScriptMessageAttachments } from './ScriptMessageAttachments'
import { GenerationRecoveryCard } from './GenerationRecoveryCard'
import type { ScriptGenerationFailure } from '../domain/step-retry'
import { copyTextToClipboard } from '../../../lib/clipboard'
import { getErrorMessage } from '../../../lib/http'
import { RevisionTargetPicker } from './RevisionTargetPicker'
import { RevisionMessageCard } from './RevisionMessageCard'

interface SessionPanelProps {
  activeDocumentId?: string
  busy?: boolean
  documents: ScriptDocumentSummary[]
  emptyState?: React.ReactNode
  generationDetails?: React.ReactNode
  stageRun?: ScriptStageRun | undefined
  episodes: readonly ScriptEpisode[]
  events?: readonly ScriptRunEvent[]
  messages: ScriptSessionMessage[]
  nextStepTitle?: string
  onOpenArtifact(artifact: ScriptSessionArtifact): void
  onSend(note: string, attachments?: ScriptAttachment[], editedMessage?: ScriptSessionMessage): void | boolean | Promise<void | boolean>
  onRetry?(): void
  retryLabel?: string
  /** The script's model, switched in place: shown beside the attach button. */
  modelControl?: React.ReactNode
  /** What went wrong with the last generation and how to recover; shown where the reply would be. */
  failure?: ScriptGenerationFailure | undefined
  /** The request of the failed generation, offered back for editing when the content needs to change. */
  failedRequest?: string | undefined
  onRegenerate?(message: ScriptSessionMessage | undefined, run: ScriptStepRun): void
  outputs?: ScriptStepRunOutput[]
  running?: boolean
  activeStepRun?: ScriptStepRun
  runningStep?: number
  scriptId: string
  status: ScriptStageRunStatus
  stepRuns?: readonly ScriptStepRun[]
  violations?: ScriptViolation[]
  /** Opens an amend or sync draft announced in the conversation. */
  onOpenRevision?(documentId: string, proposalId: string): void
  /** Set once the stage is complete: a message revises one manuscript instead of rerunning the stage. */
  revision?: {
    target: ScriptDocumentSummary | undefined
    options: readonly ScriptDocumentSummary[]
    states: readonly ScriptRevisionDocumentState[]
    onTargetChange(documentId: string): void
  }
}

export interface SelectedValidationFix {
  code: string
  patch: string
  where: string
}

export function composeValidationRevision(
  fixes: readonly SelectedValidationFix[],
  note: string,
  heading: string,
): string {
  const selected = fixes.length
    ? `${heading}\n${fixes.map((fix) => `- [${fix.code} @ ${fix.where}] ${fix.patch}`).join('\n')}`
    : ''
  return [selected, note.trim()].filter(Boolean).join('\n\n')
}

// 每次创作展示真实过程、完整回复和对应稿件；完成后的过程可就地展开。
const columnClassName = 'mx-auto grid min-h-full min-w-0 w-full max-w-[680px] grid-cols-[minmax(0,1fr)] content-end gap-5 px-4 py-6 wrap-anywhere'
const emptyColumnClassName = 'mx-auto grid min-h-full min-w-0 w-full max-w-[680px] grid-cols-[minmax(0,1fr)] content-center gap-5 px-4 py-6 wrap-anywhere'

export function SessionPanel({
  activeDocumentId,
  busy,
  documents,
  emptyState,
  generationDetails,
  stageRun,
  episodes,
  events = [],
  messages,
  nextStepTitle,
  onOpenArtifact,
  onSend,
  modelControl,
  onRetry,
  retryLabel,
  failure,
  failedRequest,
  onRegenerate,
  outputs = [],
  running,
  activeStepRun,
  scriptId,
  status,
  stepRuns = [],
  violations = [],
  onOpenRevision,
  revision,
}: SessionPanelProps) {
  const m = useMessages()
  const zh = useI18n().locale === 'zh-Hans'
  const [note, setNote] = useState('')
  const attachments = useScriptAttachments(scriptId, zh)
  const fileRef = useRef<HTMLInputElement>(null)
  const composerRef = useRef<HTMLTextAreaElement>(null)
  const [sending, setSending] = useState(false)
  const [sendError, setSendError] = useState('')
  const [submitted, setSubmitted] = useState<{ text: string; attachments: ScriptAttachment[]; previousIds: Set<string>; sourceMessage?: ScriptSessionMessage | undefined }>()
  const submitting = useRef(false)
  const working = Boolean(running || sending)
  // A pending request can still point at the last completed run. Never attach its progress to that old reply.
  const progressRun = running && activeStepRun?.status === 'running' ? activeStepRun : undefined
  const [editing, setEditing] = useState<ScriptSessionMessage>()
  const [selectedFixes, setSelectedFixes] = useState<Record<string, SelectedValidationFix>>({})
  const scrollRef = useRef<HTMLDivElement | null>(null)
  const endRef = useRef<HTMLDivElement | null>(null)
  const followLatest = useRef(true)
  const latestReplyId = [...messages].filter(message => message.role === 'agent' && message.body.type === 'step_report')
    .sort((a, b) => b.sequence - a.sequence)[0]?.id
  useEffect(() => {
    if (!followLatest.current) return
    const latestTurn = scrollRef.current?.querySelectorAll<HTMLElement>('[data-assistant-turn]').item(
      (scrollRef.current?.querySelectorAll('[data-assistant-turn]').length ?? 0) - 1,
    )
    // 新回复从第一句开始读；阅读历史时不因运行事件或自动保存抢滚动位置。
    if (!working && latestTurn) latestTurn.scrollIntoView({ block: 'start' })
    else endRef.current?.scrollIntoView({ block: 'nearest' })
  }, [latestReplyId, messages.length, working, progressRun?.id])
  const submit = async () => {
    if (submitting.current || busy || !composerEnabled || attachments.pending) return
    const value = composeValidationRevision(
      Object.values(selectedFixes),
      note,
      m.script_workbench_selected_fixes_prompt(),
    )
    if (!value && !attachments.ready.length) return
    followLatest.current = true
    submitting.current = true
    const original = { note, fixes: selectedFixes, attachments: attachments.ready, editing }
    const restore = () => { setNote(original.note); setSelectedFixes(original.fixes); attachments.replace(original.attachments); setEditing(original.editing) }
    setSending(true); setSendError('')
    setSubmitted({ text: value, attachments: original.attachments, previousIds: new Set(messages.map(message => message.id)), sourceMessage: original.editing })
    setNote(''); setSelectedFixes({}); attachments.clear(); setEditing(undefined)
    try {
      const accepted = await onSend(value, original.attachments, original.editing)
      if (accepted === false) { restore(); setSubmitted(undefined) }
    } catch (error) { restore(); setSubmitted(undefined); setSendError(getErrorMessage(error)) }
    finally { submitting.current = false; setSending(false) }
  }
  const edit = (message: ScriptSessionMessage) => {
    if (working || busy || message.body.type !== 'text') return
    setEditing(message); setNote(message.body.text); attachments.replace(message.body.attachments ?? [])
  }
  const useFix = (key: string, violation: ScriptViolation, patch: string) => {
    setSelectedFixes((current) => current[key]?.patch === patch
      ? Object.fromEntries(Object.entries(current).filter(([entryKey]) => entryKey !== key))
      : { ...current, [key]: { code: violation.code, patch, where: violation.where } })
  }
  const composerEnabled = canSendRevision(status) && !working && (!revision || Boolean(revision.target))
  const revisionTitle = revision?.target ? scriptDocumentLabel(m, revision.target, episodes) : undefined
  const startingStep = status === 'running' && !stageRun?.pendingStepRunId && !editing
  const ordered = [...messages].sort((a, b) => a.sequence - b.sequence).filter((message) => shouldRenderViolationMessage(message, events))
  const turns = groupSessionTurns(ordered)
  const activeRunHasTurn = Boolean(progressRun && ordered.some(
    (message) => message.stepRunId === progressRun.id && message.role === 'agent',
  ))
  const activeRunHasDurableViolations = Boolean(activeStepRun && ordered.some(
    (message) => message.stepRunId === activeStepRun.id && message.body.type === 'violations',
  ))

  const submittedPersisted = Boolean(submitted && messages.some(message => !submitted.previousIds.has(message.id)
    && message.role === 'user' && message.body.type === 'text' && message.body.text === submitted.text))
  useEffect(() => { if (submittedPersisted) setSubmitted(undefined) }, [submittedPersisted])

  return (
    <section className="grid h-full min-h-0 min-w-0 grid-cols-[minmax(0,1fr)] grid-rows-[minmax(0,1fr)_auto] bg-background">
      <div ref={scrollRef} className="min-h-0 min-w-0 overflow-y-auto" onScroll={event => {
        const element = event.currentTarget
        followLatest.current = element.scrollHeight - element.scrollTop - element.clientHeight < 100
      }}>
        {/* Centre an empty introduction; keep completed replies readable above their documents. */}
        <div className={ordered.length === 0 ? emptyColumnClassName : columnClassName}>
          {ordered.length === 0 && emptyState ? emptyState : null}
          {turns.map((turn) => (
            <SessionTurn
              {...(activeDocumentId ? { activeDocumentId } : {})}
              stageRun={stageRun}
              busy={Boolean(busy || working)}
              documents={documents}
              episodes={episodes}
              events={events}
              key={turn[0]!.id}
              messages={turn}
              onUseFix={composerEnabled ? useFix : undefined}
              onOpenArtifact={onOpenArtifact}
              {...(onOpenRevision ? { onOpenRevision } : {})}
              onEdit={edit}
              {...(onRegenerate ? { onRegenerate } : {})}
              originalMessage={ordered.filter(message => {
                const targetRun = stepRuns.find(item => item.id === turn[0]!.stepRunId)
                const scope = message.body.type === 'text' ? message.body.inputScope : undefined
                return message.role === 'user' && message.sequence < turn[0]!.sequence && targetRun && scope
                  && scope.stage === targetRun.stage && scope.step === targetRun.step
                  && (scope.cursorFrom ?? 0) === (targetRun.cursorFrom ?? 0) && (scope.cursorTo ?? 0) === (targetRun.cursorTo ?? 0)
              }).at(-1)}
              outputs={outputs}
              running={Boolean(progressRun && progressRun.id === turn[0]!.stepRunId)}
              selectedFixes={selectedFixes}
              scriptId={scriptId}
              stepRun={turn[0]!.stepRunId ? stepRuns.find((item) => item.id === turn[0]!.stepRunId) : undefined}
              stepRuns={stepRuns}
            />
          ))}
          {!activeRunHasDurableViolations ? violations.map((violation, index) => {
            const selectionKey = `current:${index}:${violation.code}:${violation.where}`
            return (
              <ViolationCard
                key={selectionKey}
                onUseFix={composerEnabled ? useFix : undefined}
                selectedPatch={selectedFixes[selectionKey]?.patch ?? ''}
                selectionKey={selectionKey}
                violation={violation}
              />
            )
          }) : null}
          {submitted && !submittedPersisted ? <article data-script-pending-message className="ml-auto min-w-0 max-w-[88%] space-y-2 rounded-md bg-muted px-3 py-2 text-caption leading-6">
            {submitted.attachments.length ? <ScriptMessageAttachments items={submitted.attachments} scriptId={scriptId} messageId={submitted.sourceMessage?.id}
              sourceItems={submitted.sourceMessage?.body.type === 'text' ? submitted.sourceMessage.body.attachments : undefined} /> : null}
            <div className="whitespace-pre-wrap">{submitted.text}</div>
          </article> : null}
          {working && !activeRunHasTurn ? <div role="status" aria-live="polite" data-script-current-progress className="min-w-0">
            {progressRun ? <ScriptWorkProcess events={events} run={progressRun} running scriptId={scriptId} stepRuns={stepRuns} /> : <div className="flex items-start gap-2.5 text-caption text-muted-foreground">
              <Loader2 aria-hidden="true" className="mt-0.5 size-4 shrink-0 motion-safe:animate-spin" />
              {revision && sending && !running && revisionTitle ? <div><span>{m.script_revision_revising({ title: revisionTitle })}</span>
                <span className="mt-1 block text-xs leading-5">{m.script_revision_revising_hint()}</span></div>
                : <div><span>{running ? m.script_chat_working() : m.script_chat_sending()}</span>
                <span className="mt-1 block text-xs leading-5">{m.script_chat_input_locked()}</span></div>}
            </div>}
          </div> : null}
          {generationDetails}
          {onRetry && failure ? <GenerationRecoveryCard failure={failure} busy={Boolean(busy || running)} onRetry={onRetry}
            retryLabel={retryLabel ?? (uiMessages.ui_retry({}, { locale: zh ? "zh-Hans" : "en" }))}
            {...(composerEnabled ? { onEditRequest: () => { if (failedRequest && !note.trim()) setNote(failedRequest); composerRef.current?.focus() } } : {})} />
            : onRetry ? <div className="flex items-center gap-2" role="status"><Button variant="outline" disabled={busy || running} onClick={onRetry}><RotateCcw />{retryLabel ?? (uiMessages.ui_retry({}, { locale: zh ? "zh-Hans" : "en" }))}</Button></div> : null}
          <div ref={endRef} />
        </div>
      </div>
      {canSendRevision(status) ? (
        <div className="border-t border-border px-4 py-3">
          <div className="mx-auto w-full max-w-[680px]">
            <div onDragOver={event => { if (composerEnabled && !busy && !sending && !revision) event.preventDefault() }}
              onDrop={event => { event.preventDefault(); if (composerEnabled && !busy && !sending && !revision) attachments.add(Array.from(event.dataTransfer.files)) }} className={cn(
              'rounded-md border border-input bg-background',
              composerEnabled && 'focus-within:ring-2 focus-within:ring-(--ring-soft)',
            )}>
              {editing ? <div className="flex min-h-8 items-center justify-between border-b border-border px-3 text-xs text-muted-foreground"><span>{uiMessages.ui_edit_message({}, { locale: zh ? "zh-Hans" : "en" })}</span><Button size="icon" variant="ghost" disabled={working || busy} aria-label={uiMessages.ui_cancel_editing({}, { locale: zh ? "zh-Hans" : "en" })} onClick={() => { setEditing(undefined); setNote(''); attachments.clear() }}><X /></Button></div> : null}
              {attachments.items.length ? <div className="max-h-52 space-y-2 overflow-y-auto px-3 pt-3">
                {attachments.ready.some(item => item.kind === 'image') ? <ScriptMessageAttachments items={attachments.ready.filter(item => item.kind === 'image')} /> : null}
                {attachments.items.map(item => <div key={item.id} className="flex min-w-0 items-center gap-2 text-xs">
                  {['uploading', 'parsing'].includes(item.status) ? <Loader2 className="size-4 shrink-0 motion-safe:animate-spin" /> : null}
                  <div className="min-w-0 flex-1">{item.attachment?.kind === 'text' ? <ScriptMessageAttachments items={[item.attachment]} scriptId={scriptId} messageId={editing?.id}
                    sourceItems={editing?.body.type === 'text' ? editing.body.attachments : undefined} /> : <span className="block truncate" title={item.name}>{item.name}</span>}</div>
                  <span className="text-muted-foreground">{item.status === 'uploading' ? (uiMessages.storage_status_uploading({}, { locale: zh ? "zh-Hans" : "en" })) : item.status === 'parsing' ? (uiMessages.ui_reading({}, { locale: zh ? "zh-Hans" : "en" })) : item.status === 'ready' ? (uiMessages.ui_ready({}, { locale: zh ? "zh-Hans" : "en" })) : item.status === 'error' && item.failureStage === 'upload' ? uiMessages.script_attachment_upload_failed({}, { locale: zh ? "zh-Hans" : "en" }) : item.status === 'error' && item.failureStage === 'parse' ? uiMessages.script_attachment_parse_failed({}, { locale: zh ? "zh-Hans" : "en" }) : ''}</span>
                  {item.status === 'error' ? <Button size="icon" variant="ghost" disabled={working || busy} aria-label={uiMessages.ui_retry_attachment({}, { locale: zh ? "zh-Hans" : "en" })} title={item.error} onClick={() => void attachments.retry(item)}><RotateCcw /></Button> : null}
                  <Button size="icon" variant="ghost" disabled={working || busy} aria-label={`${uiMessages.collaboration_remove({}, { locale: zh ? "zh-Hans" : "en" })} ${item.name}`} onClick={() => attachments.remove(item.id)}><X /></Button>
                </div>)}
                {attachments.items.filter(item => item.error).map(item => <p key={item.id} role="alert" className="break-words text-xs text-destructive">{item.name}: {item.error}</p>)}
              </div> : null}
              {attachments.error || sendError ? <p role="alert" className="px-3 pt-2 text-xs text-destructive">{attachments.error || sendError}</p> : null}
              <Textarea
                ref={composerRef}
                aria-label={startingStep ? (uiMessages.ui_writing_request({}, { locale: zh ? "zh-Hans" : "en" })) : m.script_workbench_revision_note()}
                className="max-h-40 min-h-16 resize-none overflow-y-auto rounded-none border-0 bg-transparent px-3 py-2.5 text-caption leading-6 focus-visible:ring-0"
                disabled={!composerEnabled || busy || sending}
                onPaste={event => { if (!composerEnabled || busy || revision) return; const files = Array.from(event.clipboardData.files); if (files.length) { event.preventDefault(); attachments.add(files) } }}
                onChange={(event) => setNote(event.target.value)}
                onKeyDown={(event) => {
                  if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
                    event.preventDefault()
                    void submit()
                  }
                }}
                placeholder={working ? m.script_chat_input_locked() : revision ? revisionTitle ? m.script_revision_placeholder({ title: revisionTitle }) : m.script_revision_pick_target() : composerEnabled ? startingStep ? (uiMessages.ui_share_your_ideas_or_requests_for_this_step({}, { locale: zh ? "zh-Hans" : "en" })) : m.script_workbench_revision_placeholder() : m.script_workbench_revision_locked()}
                value={note}
              />
              <div className="flex h-9 items-center justify-between gap-2 border-t border-border px-2">
                <input ref={fileRef} type="file" multiple accept="image/png,image/jpeg,image/webp,image/gif,.pdf,.doc,.docx,.txt,.md" className="hidden" disabled={!composerEnabled || busy} onChange={event => { if (composerEnabled && !busy) attachments.add(Array.from(event.target.files ?? [])); event.target.value = '' }} />
                {revision ? <RevisionTargetPicker target={revision.target} options={revision.options} states={revision.states} episodes={episodes}
                  disabled={working || busy} onChange={revision.onTargetChange} /> : null}
                {!revision ? <Button size="icon" variant="ghost" disabled={!composerEnabled || busy || sending} aria-label={uiMessages.ui_attach_files({}, { locale: zh ? "zh-Hans" : "en" })} title={uiMessages.ui_attach_files({}, { locale: zh ? "zh-Hans" : "en" })} onClick={() => fileRef.current?.click()}><Paperclip /></Button> : null}
                {modelControl}
                <span className="min-w-0 truncate pl-1 text-micro text-muted-foreground">
                  {working ? m.script_chat_input_locked() : Object.keys(selectedFixes).length
                    ? m.script_workbench_selected_fixes_hint({ count: Object.keys(selectedFixes).length })
                    : status === 'awaiting_checkpoint' && nextStepTitle
                    ? m.script_workbench_revision_flow_hint({ step: nextStepTitle })
                    : null}
                </span>
                <Button disabled={!composerEnabled || (!note.trim() && !Object.keys(selectedFixes).length && !attachments.ready.length) || attachments.pending || busy || sending} onClick={() => void submit()}>
                  <Send aria-hidden="true" />
                  {working ? m.script_chat_working_button() : startingStep ? (uiMessages.ui_send_and_start({}, { locale: zh ? "zh-Hans" : "en" })) : m.script_workbench_send()}
                </Button>
              </div>
            </div>
          </div>
        </div>
      ) : null}
    </section>
  )
}

/** Delivery diagnostics remain visible until the author resolves them. */
export function shouldRenderViolationMessage(_message: ScriptSessionMessage, _events: readonly ScriptRunEvent[]): boolean {
  return true
}

/** 同一次执行的回复和稿件一起显示；用户消息与其他执行不能并入。 */
export function groupSessionTurns(messages: readonly ScriptSessionMessage[]): ScriptSessionMessage[][] {
  const turns: ScriptSessionMessage[][] = []
  for (const message of messages) {
    const previous = turns.at(-1)
    if (message.role === 'agent' && message.stepRunId && previous?.[0]?.role === 'agent'
      && previous[0].stepRunId === message.stepRunId) previous.push(message)
    else turns.push([message])
  }
  return turns
}

function SessionTurn({ messages, ...props }: Omit<Parameters<typeof SessionMessage>[0], 'message'> & { messages: ScriptSessionMessage[] }) {
  const { locale, messages: m } = useI18n(), zh = locale === 'zh-Hans'
  const first = messages[0]!
  if (first.role !== 'agent') return <SessionMessage {...props} message={first} />
  const reports = messages.filter(message => message.body.type === 'step_report')
  const texts = messages.filter(message => message.body.type === 'text')
  const artifacts = messages.flatMap(message => message.body.type === 'proposal' ? proposalArtifacts(message.body, props.documents, props.outputs) : [])
  const replyText = [...texts.flatMap(message => message.body.type === 'text' ? [message.body.text] : []),
    ...reports.flatMap(message => message.body.type === 'step_report' ? message.body.sections.map(section => section.content) : [])].filter(text => text.trim()).join('\n\n')
  // The reply is written after the drafts are delivered; until it lands, say so instead of "no reply".
  const replyPhase = [...(props.events ?? [])].reverse().find(event => event.payload.stepRunId === first.stepRunId
    && typeof event.payload.phase === 'string' && event.payload.phase.startsWith('reply_'))?.payload.phase
  const replyPending = !replyText && replyPhase === 'reply_started'
  return <article className="group min-w-0 space-y-4" data-assistant-turn={first.stepRunId ?? first.id}>
    {props.stepRun ? <ScriptWorkProcess events={props.events} run={props.stepRun} running={props.running} scriptId={props.scriptId} stepRuns={props.stepRuns} /> : null}
    <div data-assistant-reply className="space-y-3">
      {texts.map(message => <SessionMessage key={message.id} {...props} message={message} />)}
      {reports.map(message => message.body.type === 'step_report' ? <StepReport key={message.id} body={message.body} /> : null)}
      {replyText && props.stepRun?.detailsVisible && props.stepRun.moduleKeys.length ? <p className="text-xs leading-5 text-muted-foreground" data-reply-methods>
        {m.script_reply_methods({ names: props.stepRun.moduleKeys.map(key => props.stepRun?.moduleNames?.[key] ?? key).join(m.script_list_separator()) })}
      </p> : null}
      {replyPending ? <p role="status" className="flex items-center gap-2 text-caption leading-7 text-muted-foreground">
        <Loader2 aria-hidden="true" className="size-3.5 motion-safe:animate-spin" />{uiMessages.ui_preparing_the_reply({}, { locale: zh ? "zh-Hans" : "en" })}</p>
        : !replyText && artifacts.length ? <p className="text-caption leading-7 text-muted-foreground">{uiMessages.ui_the_draft_is_ready_without_an_accompanying_reply_open({}, { locale: zh ? "zh-Hans" : "en" })}</p> : null}
    </div>
    {!props.running ? <div className="flex min-h-8 gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
      {replyText ? <MessageCopy text={replyText} label={uiMessages.ui_copy_reply({}, { locale: zh ? "zh-Hans" : "en" })} /> : null}
      {props.onRegenerate && props.stepRun?.status === 'succeeded' ? <Button size="icon" variant="ghost" disabled={props.busy} aria-label={uiMessages.ui_regenerate({}, { locale: zh ? "zh-Hans" : "en" })} title={uiMessages.ui_regenerate({}, { locale: zh ? "zh-Hans" : "en" })} onClick={() => props.onRegenerate?.(props.originalMessage, props.stepRun!)}><RotateCcw /></Button> : null}
    </div> : null}
    {artifacts.length ? <div className="grid gap-2">{artifacts.map(artifact => <ProposalCard key={artifact.proposalId} {...props} artifact={artifact} onOpen={props.onOpenArtifact} />)}</div> : null}
    {messages.filter(message => !['step_report', 'proposal', 'text'].includes(message.body.type)).map(message => <SessionMessage key={message.id} {...props} message={message} />)}
  </article>
}

function SessionMessage({ message, onUseFix, selectedFixes, onEdit, busy, scriptId, documents, episodes, activeDocumentId, onOpenRevision }: {
  onOpenRevision?(documentId: string, proposalId: string): void
  stageRun: ScriptStageRun | undefined
  busy: boolean
  activeDocumentId?: string
  documents: ScriptDocumentSummary[]
  episodes: readonly ScriptEpisode[]
  events: readonly ScriptRunEvent[]
  message: ScriptSessionMessage
  onOpenArtifact(artifact: ScriptSessionArtifact): void
  onEdit?(message: ScriptSessionMessage): void
  onRegenerate?(message: ScriptSessionMessage | undefined, run: ScriptStepRun): void
  originalMessage: ScriptSessionMessage | undefined
  onUseFix: ((key: string, violation: ScriptViolation, patch: string) => void) | undefined
  outputs: ScriptStepRunOutput[]
  running: boolean
  selectedFixes: Record<string, SelectedValidationFix>
  scriptId: string
  stepRun: ScriptStepRun | undefined
  stepRuns: readonly ScriptStepRun[]
}) {
  const m = useMessages()
  const zh = useI18n().locale === 'zh-Hans'
  const body = message.body

  if (body.type === 'system') {
    if (body.code === 'SCRIPT_STAGE_OPENING') return <p data-stage-opening className="whitespace-pre-wrap break-words text-caption leading-6">{body.text}</p>
    return <p className="text-center text-xs text-muted-foreground">{systemMessageText(m, body)}</p>
  }
  if (message.role === 'user') {
    return (
      <article className="group ml-auto min-w-0 max-w-[88%] text-caption leading-6">
        <div className="space-y-2 rounded-md bg-muted px-3 py-2">
          {body.type === 'text' && body.attachments?.length ? <ScriptMessageAttachments items={body.attachments} scriptId={scriptId} messageId={message.id} /> : null}
          {body.type === 'text' ? <div className="whitespace-pre-wrap">{body.text}</div> : null}
        </div>
        {body.type === 'text' ? <div className="flex min-h-8 justify-end gap-1 opacity-0 group-hover:opacity-100 group-focus-within:opacity-100 [@media(hover:none)]:opacity-100">
          <MessageCopy text={body.text} label={uiMessages.ui_copy_message({}, { locale: zh ? "zh-Hans" : "en" })} />
          {onEdit ? <Button size="icon" variant="ghost" disabled={busy} aria-label={uiMessages.ui_edit_message({}, { locale: zh ? "zh-Hans" : "en" })} title={uiMessages.ui_edit_message({}, { locale: zh ? "zh-Hans" : "en" })} onClick={() => onEdit(message)}><Pencil /></Button> : null}
        </div> : null}
      </article>
    )
  }
  // The assistant turn is plain body text with no container and no avatar:
  // there is one agent in this workbench and it never needs introducing.
  return (
    <article className="min-w-0">
      {body.type === 'text' ? <div className="text-sm leading-7"><Streamdown {...agentMarkdownSecurityProps} mode="static">{body.text}</Streamdown></div> : null}
      {body.type === 'violations' ? <div className="grid gap-2">
        {body.items.map((violation, index) => {
          const selectionKey = `${message.id}:${index}:${violation.code}:${violation.where}`
          return (
            <ViolationCard
              key={selectionKey}
              onUseFix={onUseFix}
              selectedPatch={selectedFixes[selectionKey]?.patch ?? ''}
              selectionKey={selectionKey}
              violation={violation}
            />
          )
        })}
      </div> : null}
      {body.type === 'revision' ? <RevisionMessageCard body={body} documents={documents} episodes={episodes}
        active={activeDocumentId === body.documentId} onOpen={(documentId, proposalId) => onOpenRevision?.(documentId, proposalId)} /> : null}
      {body.type === 'gate' ? (
        <p className="text-caption leading-6">
          {body.state === 'required'
            ? m.script_workbench_gate_required()
            : m.script_workbench_gate_answered({ count: body.totalEpisodes ?? 0 })}
        </p>
      ) : null}

    </article>
  )
}

function MessageCopy({ text, label }: { text: string; label: string }) {
  const [copied, setCopied] = useState(false), [error, setError] = useState('')
  return <><Button size="icon" variant="ghost" aria-label={label} title={label} onClick={() => {
    void copyTextToClipboard(text).then(() => { setCopied(true); setError('') }).catch(error => setError(getErrorMessage(error)))
  }}>{copied ? <Check /> : <Copy />}</Button>{error ? <span role="alert" className="text-xs text-destructive">{error}</span> : null}</>
}

/**
 * What the agent just did, stated before the writer is asked to confirm it:
 * the document stays one click away; change details live in the document view.
 */
function ProposalCard({ activeDocumentId, artifact, documents, episodes, onOpen }: {
  stageRun: ScriptStageRun | undefined
  busy: boolean
  activeDocumentId?: string
  artifact: ScriptSessionArtifact
  documents: ScriptDocumentSummary[]
  episodes: readonly ScriptEpisode[]
  onOpen(artifact: ScriptSessionArtifact): void
}) {
  const m = useMessages()
  const document = documents.find((item) => item.id === artifact.documentId)
  const episodeNumber = artifact.episodeNumber
    ?? episodes.find((episode) => episode.id === document?.episodeId)?.number
  const proposal = useScriptProposal(artifact.documentId, artifact.proposalId)
  const base = useScriptDocumentVersion(artifact.documentId, proposal.data?.baseVersion)
  const revision = proposal.data?.revisions?.find(item => item.changeKind === 'ai')
  const stats = useMemo(() => proposal.data && (revision || base.data) ? computeDocumentDiff({ before: revision?.before ?? base.data!.content, after: revision?.after ?? proposal.data.revisions?.[0]?.before ?? proposal.data.proposedContent, fromVersion: proposal.data.baseVersion, toVersion: proposal.data.baseVersion + 1 }).stats : undefined, [base.data, proposal.data, revision])
  const zh = useI18n().locale === 'zh-Hans'
  const status = proposal.data?.status
  const settled = status === 'applied' || status === 'rejected'

  return (
    <div>
    <button
      aria-current={activeDocumentId === artifact.documentId ? 'true' : undefined}
      className={cn(
        'grid w-full min-w-0 gap-1 rounded-md border border-border-subtle bg-card px-3 py-2.5 text-left transition-colors hover:bg-accent',
        activeDocumentId === artifact.documentId && 'bg-accent',
      )}
      onClick={() => onOpen(artifact)}
      type="button"
    >
      <span className="flex min-w-0 items-center gap-2.5">
        <FileText aria-hidden="true" className="size-4 flex-none text-foreground-quaternary" />
        <span className="min-w-0 flex-1 truncate text-caption font-medium">
          {document ? scriptDocumentLabel(m, document, episodes) : scriptDocumentName(m, artifact.docType, episodeNumber)}
        </span>
        <span className="flex-none text-xs text-muted-foreground">
          {settled
            ? status === 'applied' ? m.script_workbench_applied() : m.script_workbench_rejected()
            : m.script_workbench_view_changes()}
        </span>
      </span>
      {stats ? <span className="flex items-center gap-2 pl-6.5 text-xs" data-diff-summary>
        <span className="text-success">{uiMessages.ui_lines({ value1: stats.addedLines }, { locale: zh ? "zh-Hans" : "en" })}</span>
        <span className="text-destructive">{uiMessages.ui_lines_2({ value1: stats.deletedLines }, { locale: zh ? "zh-Hans" : "en" })}</span>
        <span className="text-muted-foreground">{uiMessages.ui_changes_compare({ value1: stats.hunkCount }, { locale: zh ? "zh-Hans" : "en" })}</span>
      </span> : null}
    </button>
    </div>
  )
}

function StepReport({ body }: { body: Extract<ScriptSessionMessage['body'], { type: 'step_report' }> }) {
  return <div className="space-y-3">{body.sections.filter(section => section.content.trim()).map(section => <div key={section.id}>
    {section.id !== 'assistant_reply' ? <p className="mb-1 text-caption font-medium">{section.title}</p> : null}
    <div className="text-sm leading-7 [&_p]:my-3 [&_li]:my-1"><Streamdown {...agentMarkdownSecurityProps} mode="static">{section.content}</Streamdown></div>
  </div>)}</div>
}

function ViolationCard({ onUseFix, selectedPatch, selectionKey, violation }: {
  onUseFix: ((key: string, violation: ScriptViolation, patch: string) => void) | undefined
  selectedPatch: string
  selectionKey: string
  violation: ScriptViolation
}) {
  const m = useMessages()
  return (
    <article className={cn(
      'min-w-0 max-w-full rounded-md border p-3 wrap-anywhere',
      violation.severity === 'block' ? 'border-destructive/40' : 'border-warning/40',
    )}>
      <div className="flex min-w-0 flex-wrap items-baseline justify-between gap-x-3 gap-y-1">
        <strong className="text-caption font-medium">{m.script_workbench_validation()}</strong>
        <span className="min-w-0 font-mono text-micro text-foreground-quaternary">{violation.code}</span>
      </div>
      <p className="mt-1 max-h-60 overflow-y-auto whitespace-pre-wrap text-caption leading-6 text-muted-foreground">{violation.message}</p>
      <p className="mt-1 font-mono text-micro text-foreground-quaternary">{violation.where}</p>
      <div className="mt-2 grid min-w-0 grid-cols-[minmax(0,1fr)] gap-1">
        {violation.fixes.map((fix, index) => {
          const selected = selectedPatch === fix.patch
          return (
            <button
              aria-pressed={selected}
              className={cn(
                'flex min-w-0 items-start gap-2 rounded-md border px-2.5 py-2 text-left text-xs transition-colors',
                selected
                  ? 'border-primary/40 bg-primary/10 text-foreground'
                  : 'border-transparent text-foreground-secondary hover:border-border hover:bg-accent',
                !onUseFix && 'cursor-default',
              )}
              disabled={!onUseFix}
              key={`${fix.label}-${index}`}
              onClick={() => onUseFix?.(selectionKey, violation, fix.patch)}
              type="button"
            >
              <span className="grid size-5 flex-none place-items-center rounded-full border border-current font-medium">
                {selected ? <Check aria-hidden="true" className="size-3" /> : index === 0 ? 'A' : 'B'}
              </span>
              <span className="min-w-0 pt-0.5 leading-5">{fix.patch}</span>
            </button>
          )
        })}
      </div>
    </article>
  )
}

export function proposalArtifacts(
  body: Extract<ScriptSessionMessage['body'], { type: 'proposal' }>,
  documents: ScriptDocumentSummary[],
  outputs: ScriptStepRunOutput[],
): ScriptSessionArtifact[] {
  if (body.artifacts?.length) return body.artifacts
  return body.proposalIds.flatMap((proposalId) => {
    const output = outputs.find((item) => item.proposalId === proposalId)
    const document = output ? documents.find((item) => item.id === output.documentId) : undefined
    if (!output || !document) return []
    return [{
      documentId: document.id,
      docType: document.docType,
      proposalId,
      sectionIds: [output.sectionId],
    }]
  })
}
