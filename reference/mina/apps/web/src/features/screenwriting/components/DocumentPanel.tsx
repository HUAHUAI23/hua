import * as uiMessages from '@mina/i18n/messages'
import { useExpandedEscape } from '../../../hooks/use-expanded-escape'
import { useCallback,useEffect,useRef,useState } from 'react'
import { History,Maximize2,Minimize2,Minus,PanelRightClose,Plus } from 'lucide-react'
import type { ScriptDocument,ScriptDocumentProposalStatus,ScriptEpisode,ScriptRevisionDocumentState,ScriptStaleReference,ScriptViolation, ScriptDocumentSummary } from '@mina/contracts/modules/screenwriting'
import { Button } from '@mina/ui/components/button'
import { Popover,PopoverAnchor,PopoverContent } from '@mina/ui/components/popover'
import { cn } from '@mina/ui/lib/utils'

import { useI18n,useMessages } from '../../../app/i18n-provider'
import { scriptDocumentLabel } from '../domain/document-presentation'
import { useDocumentActions,useScriptProposal } from '../hooks/use-screenwriting'
import type { ScriptSelectionContext, ScriptEditorHandle } from '@mina/editor'
import { ScriptEditor } from '../../../components/ScriptEditor'
import { editorLabels } from '../../../lib/editor-labels'

import { SelectionAssistantCard,type SelectionConversationMessage } from './SelectionAssistantCard'
import { DocumentRevisionBar } from './DocumentRevisionBar'
import { useScriptLiveText } from '../store/live-text'

interface DocumentPanelProps {
  allowDocumentEdit?: boolean
  interactionLocked?: boolean
  document: ScriptDocument | undefined
  /** The listed document exists and its body is still being read, or the read failed. */
  loading?: 'pending' | 'failed'
  episodes: readonly ScriptEpisode[]
  expanded: boolean
  onClose(): void
  onDraftBusyChange?(busy: boolean): void
  onOpenReview(): void
  onToggleExpanded(): void
  proposalId?: string
  violations?: ScriptViolation[]
  /** Set once the owner stage is complete: the manuscript is revised in place (docs/design/script-revision-sync). */
  revision?: {
    state: ScriptRevisionDocumentState | undefined
    dependents: readonly ScriptDocumentSummary[]
    onViewChanges(fromVersion: number): void
    onViewDraft(proposalId: string): void
    onViewUpstream(reference: ScriptStaleReference): void
    episodeCount?: Parameters<typeof DocumentRevisionBar>[0]['episodeCount']
  }
}

type SaveState = 'idle' | 'waiting' | 'saving' | 'saved' | 'error'
export type DocumentEditTarget = 'document' | 'none' | 'proposal'

const panelClassName = 'flex h-full min-h-0 flex-col overflow-hidden rounded-md border border-border bg-background shadow-floating'
const headerClassName = 'flex min-h-11 flex-wrap flex-none items-center gap-2 border-b border-border pl-4 pr-2'
const fontSizes = [12, 13, 14, 16, 18] as const
export const documentPanelLayoutClassNames = {
  body: 'grid min-h-0 min-w-0 flex-1 grid-rows-[minmax(0,1fr)_auto]',
  footer: 'flex min-h-11 min-w-0 flex-none items-center justify-between gap-2 border-t border-border px-3',
  sectionList: 'h-10 min-w-max max-w-none justify-start gap-4 p-0',
  sectionViewport: 'min-w-0 flex-none overflow-x-auto border-b border-border px-3 [scrollbar-width:none] [&::-webkit-scrollbar]:hidden',
  tabs: 'h-full min-h-0 min-w-0 w-full flex-col gap-0',
} as const

type SelectionPopoverSide = 'bottom' | 'left' | 'right' | 'top'

interface SelectionPopoverPosition {
  left: number
  side: SelectionPopoverSide
  top: number
}

interface TextSelectionRange {
  end: number
  start: number
}

export const replaceTextSelection = (
  text: string,
  selection: TextSelectionRange,
  replacement: string,
): { selection: TextSelectionRange; text: string } | undefined => {
  if (selection.start < 0 || selection.end <= selection.start || selection.end > text.length) return undefined
  return {
    selection: { start: selection.start, end: selection.start + replacement.length },
    text: text.slice(0, selection.start) + replacement + text.slice(selection.end),
  }
}

export const resolveSelectionPopoverSide = (input: {
  desiredWidth: number
  left: number
  top: number
  viewportHeight: number
  viewportWidth: number
}): SelectionPopoverSide => {
  const sideGap = 18
  const spaceLeft = input.left - sideGap
  const spaceRight = input.viewportWidth - input.left - sideGap
  if (spaceLeft >= input.desiredWidth || spaceRight >= input.desiredWidth) {
    return spaceLeft >= input.desiredWidth && spaceLeft >= spaceRight ? 'left' : 'right'
  }
  return input.top >= input.viewportHeight - input.top ? 'top' : 'bottom'
}

/** 区分正在审阅的 AI 提案和已经应用、仍可修改的阶段文档。 */
export function resolveDocumentEditTarget(input: {
  allowDocumentEdit: boolean
  documentVersion: number
  finalizedVersion?: number
  proposalStatus?: ScriptDocumentProposalStatus
}): DocumentEditTarget {
  if ((input.proposalStatus === 'pending' || input.proposalStatus === 'conflict') && input.allowDocumentEdit) return 'proposal'
  if (input.proposalStatus === 'rejected') return 'none'
  if (input.allowDocumentEdit) return 'document'
  return 'none'
}

/**
 * Whether a newer version of the open document replaces the text on screen.
 * The panel keeps its own copy of the text while the author types, so a new
 * version that arrives later (an adopted draft, a sync, another window) has to
 * be taken in explicitly. Unsaved typing and this panel's own save in flight
 * win; a draft under review is shown instead of the document.
 */
export function adoptsIncomingVersion(input: {
  incomingVersion: number | undefined
  heldVersion: number | undefined
  proposalVisible: boolean
  dirty: boolean
  saving: boolean
}): boolean {
  if (input.incomingVersion === undefined || input.proposalVisible || input.dirty || input.saving) return false
  return input.incomingVersion !== input.heldVersion
}

/** 文档内容刷新或切换后，优先保留仍存在的当前小节。 */
export function resolveActiveSectionId(activeId: string | undefined, sectionIds: readonly string[]): string {
  if (activeId && sectionIds.includes(activeId)) return activeId
  return sectionIds[0] ?? ''
}

/** 检查点提案和阶段文档共享同一个自动保存编辑器，确认动作仍是唯一的流程推进入口。 */
export function DocumentPanel({
  allowDocumentEdit = false,
  loading,
  interactionLocked = false,
  document,
  episodes,
  expanded,
  onClose,
  onDraftBusyChange,
  onOpenReview,
  onToggleExpanded,
  proposalId,
  revision,
}: DocumentPanelProps) {
  useExpandedEscape(expanded, onToggleExpanded)
  const m = useMessages()
  const { locale } = useI18n()
  const proposalQuery = useScriptProposal(document?.id, proposalId)
  const proposal = proposalQuery.data
  const editTarget = document && (!proposalId || proposal) ? resolveDocumentEditTarget({
    allowDocumentEdit: allowDocumentEdit && !interactionLocked,
    documentVersion: document.version,
    ...(document.finalizedVersion !== undefined ? { finalizedVersion: document.finalizedVersion } : {}),
    ...(proposal?.status ? { proposalStatus: proposal.status } : {}),
  }) : 'none'
  const editable = editTarget !== 'none'
  const proposalVisible = proposal?.status === 'pending' || proposal?.status === 'conflict'
  const sourceContent = proposalVisible ? proposal?.proposedContent ?? '' : document?.content ?? ''
  const [content, setContent] = useState(sourceContent)
  const [savedContent, setSavedContent] = useState(sourceContent)
  // While the model writes this document its text is shown as it arrives, until what the panel
  // holds changes: the delivered draft then takes its place without the old text flashing back.
  const liveText = useScriptLiveText(document?.id)
  const liveBase = useRef<string | undefined>(undefined)
  if (liveText === undefined) liveBase.current = undefined
  else if (liveBase.current === undefined) liveBase.current = sourceContent
  const reading = liveText !== undefined && liveBase.current === sourceContent
  const liveScroll = useRef<HTMLDivElement | null>(null)
  const liveFollows = useRef(true)
  useEffect(() => {
    const element = liveScroll.current
    // Follows the writing unless the reader scrolled up to read something.
    if (element && liveFollows.current) element.scrollTop = element.scrollHeight
  }, [liveText, reading])
  const [expectedUpdatedAt, setExpectedUpdatedAt] = useState(proposal?.updatedAt)
  const [expectedDocumentVersion, setExpectedDocumentVersion] = useState(document?.version)
  const [saveState, setSaveState] = useState<SaveState>('idle')
  const [saveError, setSaveError] = useState('')
  const [fontSize, setFontSize] = useState<number>(13)
  const editorRef = useRef<ScriptEditorHandle | null>(null)
  const editorContainer = useRef<HTMLDivElement | null>(null)
  const saveChangeKindRef = useRef<'manual' | 'selection'>('manual')
  const selectionGenerationRef = useRef(0)
  const interactionLockedRef = useRef(interactionLocked)
  interactionLockedRef.current = interactionLocked
  const [selection, setSelection] = useState<ScriptSelectionContext>()
  const [selectionConversationId, setSelectionConversationId] = useState<string>()
  const [selectionMessages, setSelectionMessages] = useState<SelectionConversationMessage[]>([])
  const [assistantOpen, setAssistantOpen] = useState(false)
  const [selectionBusy, setSelectionBusy] = useState(false)
  const savedContentRef = useRef(savedContent)
  const contentRef = useRef(content)
  const versionRef = useRef(expectedDocumentVersion)
  const updatedAtRef = useRef(expectedUpdatedAt)
  const ownerRef = useRef(document?.id)
  contentRef.current = content; savedContentRef.current = savedContent
  versionRef.current = expectedDocumentVersion; updatedAtRef.current = expectedUpdatedAt; ownerRef.current = document?.id
  const savingRef = useRef<Promise<{ version: number; updatedAt?: string }> | undefined>(undefined)
  const conversations = useRef(new Map<string, { selection: ScriptSelectionContext; messages: SelectionConversationMessage[] }>())
  if (selectionConversationId && selection) conversations.current.set(selectionConversationId, { selection, messages: selectionMessages })

  const [selectionPosition, setSelectionPosition] = useState<SelectionPopoverPosition>({ left: 0, side: 'left', top: 0 })
  const actions = useDocumentActions(document?.scriptId ?? '')

  useEffect(() => {
    conversations.current.clear()
    setContent(sourceContent)
    setSavedContent(sourceContent)
    setExpectedUpdatedAt(proposal?.updatedAt)
    setExpectedDocumentVersion(document?.version)
    setSaveState('idle')
    setSaveError('')
    saveChangeKindRef.current = 'manual'
    selectionGenerationRef.current += 1
    setSelection(undefined)
    setSelectionConversationId(undefined)
    setSelectionMessages((current) => current.length ? [] : current)
    setAssistantOpen(false)
  }, [document?.id, editTarget, proposal?.id])

  const persistDraft = async (savingContent: string, changeKind: 'manual' | 'selection' = 'manual') => {
    if (savingRef.current) await savingRef.current
    const version = versionRef.current
    if (!document || version === undefined) throw new Error('SCRIPT_DOCUMENT_NOT_READY')
    if (savingContent === savedContentRef.current) return { version, ...(updatedAtRef.current ? { updatedAt: updatedAtRef.current } : {}) }
    const documentId = document.id
    setSaveState('saving')
    const pending = (async () => {
      try {
        let nextVersion = version, nextUpdatedAt = updatedAtRef.current
        if (editTarget === 'proposal') {
          if (!proposalId || !nextUpdatedAt) throw new Error('SCRIPT_SELECTION_TARGET_NOT_READY')
          const result = await actions.saveProposalDraft.mutateAsync({ content: savingContent, documentId, expectedUpdatedAt: nextUpdatedAt, changeKind, proposalId })
          nextUpdatedAt = result.item.updatedAt
        } else {
          const result = await actions.save.mutateAsync({ changeKind, content: savingContent, documentId, expectedVersion: version })
          nextVersion = result.item.version
        }
        if (ownerRef.current === documentId) {
          versionRef.current = nextVersion; updatedAtRef.current = nextUpdatedAt; savedContentRef.current = savingContent
          setExpectedDocumentVersion(nextVersion); setExpectedUpdatedAt(nextUpdatedAt); setSavedContent(savingContent)
          saveChangeKindRef.current = 'manual'; setSaveState('saved')
        }
        return { version: nextVersion, ...(nextUpdatedAt ? { updatedAt: nextUpdatedAt } : {}) }
      } catch (error) { if (ownerRef.current === documentId) setSaveState('error'); throw error }
    })()
    savingRef.current = pending
    try { return await pending } finally { if (savingRef.current === pending) savingRef.current = undefined }
  }
  const persistDraftRef = useRef(persistDraft)
  persistDraftRef.current = persistDraft
  useEffect(() => {
    if (!editable || !document || content === savedContent || selectionBusy) return
    if (saveState === 'saving' || saveState === 'error') return
    setSaveState('waiting')
    const timer = window.setTimeout(() => { void persistDraftRef.current(content, saveChangeKindRef.current).catch(() => undefined) }, 700)
    return () => window.clearTimeout(timer)
  }, [content, document, editable, saveState, savedContent, selectionBusy])

  const draftBusy = editable && (
    content !== savedContent
    || saveState === 'saving'
    || saveState === 'waiting'
    || actions.assistSelection.isPending
  )
  useEffect(() => onDraftBusyChange?.(draftBusy), [draftBusy, onDraftBusyChange])
  useEffect(() => () => onDraftBusyChange?.(false), [onDraftBusyChange])

  /**
   * Forget the range without touching the caret. This runs on every collapsed
   * selection the editor reports, so anything that moved the caret here — it
   * used to be `setSelectionRange(0, 0)` — reset the caret to the top of the
   * section on every click, arrow key and keystroke.
   */
  const dropSelection = useCallback(() => {
    selectionGenerationRef.current += 1
    setSelection(undefined)
    setSelectionConversationId(undefined)
    setSelectionMessages((current) => current.length ? [] : current)
    setAssistantOpen(false)
  }, [])

  useEffect(() => {
    if (interactionLocked) dropSelection()
  }, [interactionLocked, dropSelection])

  // The same document moved to a newer version after this panel took its text:
  // the adopted result of a final step lands this way, as do syncs and other windows.
  useEffect(() => {
    if (!document || !adoptsIncomingVersion({ incomingVersion: document.version, heldVersion: versionRef.current, proposalVisible,
      dirty: contentRef.current !== savedContentRef.current, saving: Boolean(savingRef.current) })) return
    dropSelection()
    setContent(document.content)
    setSavedContent(document.content)
    setExpectedDocumentVersion(document.version)
    versionRef.current = document.version
    setSaveState('idle')
    setSaveError('')
  }, [document, proposalVisible, dropSelection])

  /** Closing the assistant hands focus back, still without moving the caret. */
  const closeAssistant = useCallback(() => {
    dropSelection()
    window.requestAnimationFrame(() => editorRef.current?.focus())
  }, [dropSelection])

  const openAssistant = useCallback((next: ScriptSelectionContext) => {
    if (interactionLockedRef.current) return
    setSelection(next)
    const dom = window.getSelection()
    const range = dom?.rangeCount && editorContainer.current?.contains(dom.anchorNode) ? dom.getRangeAt(0).getBoundingClientRect() : undefined
    const rect = range?.height ? range : editorContainer.current?.getBoundingClientRect()
    if (rect && (rect.top || rect.left)) {
      const left = Math.min(window.innerWidth - 24, Math.max(24, rect.left + rect.width / 2))
      const top = Math.min(window.innerHeight - 24, Math.max(24, rect.top))
      setSelectionPosition({
        left,
        side: resolveSelectionPopoverSide({
          desiredWidth: Math.min(720, window.innerWidth - 24),
          left,
          top,
          viewportHeight: window.innerHeight,
          viewportWidth: window.innerWidth,
        }),
        top,
      })
    }
    const previous = [...conversations.current.entries()].find(([, session]) => session.selection.documentStart === next.documentStart && session.selection.documentEnd === next.documentEnd && session.selection.text === next.text)
    setSelectionConversationId(previous?.[0] ?? `script_selection_${crypto.randomUUID()}`)
    setSelectionMessages(previous?.[1].messages ?? [])
    setAssistantOpen(true)
  }, [])

  /** Selection coordinates refer to the exact free document text. */
  const reportSelection = useCallback((next: ScriptSelectionContext | undefined) => {
    if (interactionLockedRef.current) return
    if (!next) {
      if (assistantOpen) return
      dropSelection()
      return
    }
    const current = selection
    if (current && current.sectionId === next.sectionId && current.start === next.start && current.end === next.end) return
    selectionGenerationRef.current += 1
    setSelection(next)
    setSelectionConversationId(undefined)
    setSelectionMessages((current) => current.length ? [] : current)
    setAssistantOpen(false)
  }, [assistantOpen, dropSelection, selection])

  if (!document) {
    return <aside className={cn(panelClassName, 'grid place-items-center p-8 text-center text-caption text-muted-foreground')} {...(loading ? { role: loading === 'failed' ? 'alert' : 'status' } : {})}>
      {loading === 'pending' ? m.ui_loading_manuscript() : loading === 'failed' ? m.ui_loading_failed() : m.script_workbench_document_none()}
    </aside>
  }

  /** 编辑器交回来的是整篇文档，不再逐小节切片。 */
  const updateDocument = (next: string) => {
    if (!editable || interactionLockedRef.current) return
    if (next === content) return
    dropSelection()
    setSaveState('idle')
    setContent(next)
  }
  const submitSelectionInstruction = async (instruction: string, mode: 'ask' | 'edit') => {
    if (interactionLockedRef.current) return
    const active = selection
    if (!active || !selectionConversationId || expectedDocumentVersion === undefined) return
    const generation = selectionGenerationRef.current
    const sourceSection = contentRef.current
    const sourceSelection = { start: active.documentStart, end: active.documentEnd }
    const userMessage: SelectionConversationMessage = { id: `selection_message_${crypto.randomUUID()}`, role: 'user', text: instruction }
    setSelectionBusy(true)
    try {
      const saved = await persistDraft(sourceSection)
      if (interactionLockedRef.current || selectionGenerationRef.current !== generation) return
      const target = editTarget === 'proposal'
        ? proposalId && saved.updatedAt ? { expectedUpdatedAt: saved.updatedAt, kind: 'proposal' as const, proposalId } : undefined
        : { kind: 'document' as const }
      if (!target) throw new Error('SCRIPT_SELECTION_TARGET_NOT_READY')
      setSelectionMessages(current => [...current, userMessage])
      const result = await actions.assistSelection.mutateAsync({ documentId: document.id, payload: {
        conversationId: selectionConversationId, expectedDocumentVersion: saved.version,
        history: selectionMessages.slice(-12).map(message => ({ role: message.role, text: message.text })),
        instruction, mode: editable ? mode : 'ask', sectionContent: sourceSection, scope: 'document', selection: sourceSelection, target,
      } })
      if (interactionLockedRef.current || selectionGenerationRef.current !== generation || contentRef.current !== sourceSection) return
      if (!editable || mode !== 'edit' || result.replacement === undefined) {
        setSelectionMessages(current => [...current, { id: `selection_message_${crypto.randomUUID()}`, role: 'assistant', text: result.reply }])
        return
      }
      const replaced = replaceTextSelection(sourceSection, sourceSelection, result.replacement)
      if (!replaced) throw new Error('SCRIPT_SELECTION_RANGE_INVALID')
      const updated = await persistDraft(replaced.text, 'selection')
      if (interactionLockedRef.current || selectionGenerationRef.current !== generation) return
      contentRef.current = replaced.text
      setContent(replaced.text)
      setSelection({ ...active, body: replaced.text, text: result.replacement, start: replaced.selection.start, end: replaced.selection.end,
        documentStart: replaced.selection.start, documentEnd: replaced.selection.end })
      setSelectionMessages(current => [...current, {
        id: `selection_message_${crypto.randomUUID()}`, role: 'assistant',
        text: result.reply || (uiMessages.ui_updated_the_selected_passage({}, { locale })),
        change: { before: sourceSection.slice(sourceSelection.start, sourceSelection.end), after: result.replacement!, fromVersion: saved.version, toVersion: updated.version },
      }])
    } catch (error) {
      if (selectionGenerationRef.current === generation) setSelectionMessages(current => current.filter(message => message.id !== userMessage.id))
      throw error
    } finally { setSelectionBusy(false) }
  }
  const fontSizeIndex = fontSizes.indexOf(fontSize as typeof fontSizes[number])
  const changeFontSize = (offset: -1 | 1) => {
    const nextIndex = Math.min(fontSizes.length - 1, Math.max(0, fontSizeIndex + offset))
    setFontSize(fontSizes[nextIndex] ?? 13)
  }
  const saveStatusText = interactionLocked
    ? uiMessages.ui_ai_is_writing_editing_resumes_when_it_finishes({}, { locale })
    : editable
    ? saveState === 'error' ? m.script_workbench_autosave_failed()
      : saveState === 'saving' || saveState === 'waiting' ? m.script_workbench_autosaving()
        : m.script_workbench_autosaved()
    : proposalVisible ? m.script_workbench_checkpoint_read_only_during_run()
      : document.finalizedVersion === document.version ? m.script_workbench_reopen_to_edit()
        : m.script_workbench_read_only_until_checkpoint()

  return <aside className={panelClassName}>
    <header className={headerClassName}>
      <strong className="min-w-0 truncate text-sm font-semibold">{scriptDocumentLabel(m, document, episodes)}</strong>
      <span className="flex-none rounded-full border border-border px-2 py-0.5 font-mono text-micro tabular-nums text-foreground-secondary">
        {proposalVisible ? proposal?.purpose ? m.script_revision_draft_pill() : m.script_workbench_checkpoint_draft() : m.script_workbench_version({ version: expectedDocumentVersion ?? document.version })}
      </span>
      {!proposalVisible && document.finalizedVersion === document.version && (!editable || revision)
        ? <span className="flex-none text-xs text-muted-foreground">{m.script_workbench_finalized()}</span>
        : null}
      <div className="ml-auto flex flex-none items-center gap-0.5">
        {!revision && editTarget === 'document' && document.finalizedVersion !== document.version ? <Button size="sm" variant="outline" disabled={draftBusy || !savedContent.trim() || content !== savedContent || actions.finalize.isPending} onClick={() => { setSaveError(''); actions.finalize.mutate(document.id, { onError: error => setSaveError(error instanceof Error ? error.message : String(error)) }) }}>{uiMessages.ui_adopt_draft({}, { locale })}</Button> : null}
        <div aria-label={m.script_workbench_font_size()} className="mr-1 flex items-center rounded-md border border-border" role="group">
          <Button aria-label={m.script_workbench_decrease_font_size()} disabled={fontSizeIndex <= 0} onClick={() => changeFontSize(-1)} size="icon-sm" title={m.script_workbench_decrease_font_size()} variant="ghost"><Minus aria-hidden="true" /></Button>
          <Button aria-label={m.script_workbench_reset_font_size()} className="min-w-8 px-1 font-mono text-micro tabular-nums" onClick={() => setFontSize(13)} size="sm" title={m.script_workbench_reset_font_size()} variant="ghost">{fontSize}</Button>
          <Button aria-label={m.script_workbench_increase_font_size()} disabled={fontSizeIndex >= fontSizes.length - 1} onClick={() => changeFontSize(1)} size="icon-sm" title={m.script_workbench_increase_font_size()} variant="ghost"><Plus aria-hidden="true" /></Button>
        </div>
        <Button aria-label={m.script_workbench_review_open()} onClick={onOpenReview} size="icon-sm" title={m.script_workbench_review_open()} variant="ghost"><History aria-hidden="true" /></Button>
        <Button aria-label={expanded ? m.script_workbench_collapse() : m.script_workbench_expand()} onClick={onToggleExpanded} size="icon-sm" variant="ghost">{expanded ? <Minimize2 aria-hidden="true" /> : <Maximize2 aria-hidden="true" />}</Button>
        <Button aria-label={m.script_workbench_close_document()} disabled={draftBusy} onClick={onClose} size="icon-sm" variant="ghost"><PanelRightClose aria-hidden="true" /></Button>
      </div>
    </header>

    {revision ? <DocumentRevisionBar document={document} currentVersion={expectedDocumentVersion ?? document.version} state={revision.state}
      dependents={revision.dependents} episodes={episodes} busy={draftBusy || interactionLocked || selectionBusy}
      onViewChanges={() => revision.onViewChanges(revision.state?.adoptedVersion ?? document.version)}
      onViewDraft={revision.onViewDraft} onViewUpstream={revision.onViewUpstream} episodeCount={revision.episodeCount} /> : null}
    {saveError ? <p role="alert" className="px-3 text-sm text-destructive">{saveError}</p> : null}
    <div className={documentPanelLayoutClassNames.body}>
        <div ref={editorContainer} className="relative flex min-h-0 min-w-0 flex-col overflow-hidden">
          {reading ? <div ref={liveScroll} data-testid="script-live-text" className="absolute inset-0 z-10 overflow-y-auto whitespace-pre-wrap break-words bg-background px-6 py-5 leading-7 text-foreground"
            style={{ fontSize }} onScroll={event => { const element = event.currentTarget; liveFollows.current = element.scrollHeight - element.scrollTop - element.clientHeight < 48 }}>
            {liveText}<span aria-hidden="true" className="ml-0.5 inline-block h-[1em] w-px translate-y-[0.15em] bg-foreground motion-safe:animate-pulse" />
          </div> : null}
          <ScriptEditor key={document.id} ref={editorRef} format="free" content={content} ariaLabel={scriptDocumentLabel(m, document, episodes)}
            labels={editorLabels(m)} fontSize={fontSize} readOnly={!editable || (selectionBusy && assistantOpen)} readOnlyHint={saveStatusText}
            assistantOpen={!interactionLocked && assistantOpen} onChange={updateDocument}
            {...(!interactionLocked ? { onSelectionChange: reportSelection, onRequestAssistant: openAssistant } : {})} selectionScope="document" />
        </div>
        <div className={documentPanelLayoutClassNames.footer}>
          <span className="flex-none text-xs text-muted-foreground">{m.script_workbench_character_count({ count: reading ? liveText.length : content.length })}</span>
          <span
            aria-live="polite"
            className={cn('min-w-0 truncate text-right text-xs', saveState === 'error' ? 'text-destructive' : 'text-muted-foreground')}
            title={saveStatusText}
          >
            {saveStatusText}
          </span>
        </div>
    </div>
    <Popover
      modal={false}
      onOpenChange={(open) => {
        if (open && !interactionLockedRef.current) setAssistantOpen(true)
        else closeAssistant()
      }}
      open={!interactionLocked && Boolean(selection && selectionConversationId && assistantOpen)}
    >
      <PopoverAnchor asChild>
        <span
          aria-hidden="true"
          className="pointer-events-none fixed z-40 size-px"
          style={{ left: selectionPosition.left, top: selectionPosition.top }}
        />
      </PopoverAnchor>
      <PopoverContent
        align="center"
        avoidCollisions
        className="overflow-hidden border border-border bg-background p-0 shadow-floating"
        collisionPadding={12}
        onCloseAutoFocus={(event) => event.preventDefault()}
        onInteractOutside={(event) => event.preventDefault()}
        side={selectionPosition.side}
        sideOffset={12}
        sticky="always"
        style={{
          height: 'min(800px, calc(100dvh - 24px), var(--radix-popover-content-available-height))',
          width: 'min(720px, calc(100vw - 24px), var(--radix-popover-content-available-width))',
        }}
      >
        <SelectionAssistantCard
          busy={selectionBusy || actions.assistSelection.isPending}
          readOnly={!editable}
          disabled={interactionLocked}
          messages={selectionMessages}
          onClose={closeAssistant}
          onSubmit={submitSelectionInstruction}
          selectedText={selection?.text ?? ''}
        />
      </PopoverContent>
    </Popover>
  </aside>
}
